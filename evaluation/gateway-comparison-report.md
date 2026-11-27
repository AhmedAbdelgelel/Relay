# Relay vs. Semantic-Caching LLM Gateways — Architecture & Benchmark Comparison

**Scope:** Compares Relay (`e:/llm-gateway`) — including our caching, lexical/history safety guards, bounded multi-turn embedding, compact Float64 vector storage, outage failover, and mid-session provider-switching improvements — against major open-source and commercial semantic-caching LLM gateways and libraries (**Bifrost**, **Portkey**, **LiteLLM**, **Helicone**, **GPTCache**, and **RedisVL / LangCache**).

---

## 1. Executive Summary

Most LLM gateways fall into one of two failure modes:

1. **Embedding-only semantic caching with unsafe reuse:** Pure cosine-similarity thresholds (`0.80–0.90`) reuse cached answers on high-overlap near-misses (`30s` vs `60s`, `December` vs `June`, `annual` vs `monthly`, `JSON` vs `YAML`, `not` vs affirmative). On Relay's 233-pair `real-embeddings/v1` benchmark (`Xenova/all-mpnet-base-v2`, local q8 ONNX), must-HIT paraphrases span `0.7376–0.9453` cosine while must-MISS date/number/constraint negatives reach `0.9385`. Without lexical invariants, threshold `0.85` yields 4 false positives (`17.17` wrong answers / 1k calls) and threshold `0.80` yields 8 false positives (`34.33` / 1k).
2. **Naive multi-turn & outage handling:** Truncating long sessions from index `0` embeds stale system/prefix boilerplate instead of the user's latest turn; cross-provider failover forwards vendor-specific model IDs (causing HTTP `400`/`404` cascading failures and spurious circuit-breaker trips); and switching providers mid-coding-session drops or mis-orders multi-system messages and vendor sampling parameters (`temperature` + `top_p` on Anthropic).

Relay addresses both via a **two-tier L1 + L2 cache with deterministic answer-critical lexical and history guards**, **bounded latest-turn embeddings**, **Float64 LRU unit-vector lookup**, **single-flight request coalescing**, and **circuit-breaker failover with cross-provider model remapping and request adaptation**.

---

## 2. Capability Matrix vs. Peer Gateways

| Capability | Relay (`e:/llm-gateway`) | Bifrost | Portkey | LiteLLM | Helicone | GPTCache | RedisVL / LangCache |
|---|---|---|---|---|---|---|---|
| **Two-tier Exact + Semantic cache** | **Yes** (`InMemory`/`Redis` L1 + `InMemory`/`Redis`/`pgvector` L2) | Plugin-based | Yes (Enterprise/Cloud) | Yes (`litellm.cache`) | Yes (header opt-in) | Primary semantic, optional exact | Vector cache layer (no full proxy) |
| **Canonical SHA-256 request identity** | **Yes** (trimmed messages, normalized temp `1.0`, sorted JSON keys -> `x-cache-hash`) | Partial | Yes | Param hashing | Request hashing | Prompt hashing | Query normalization |
| **Answer-critical lexical guard** | **Yes** (`src/policy/lexicalGuard.ts`: numbers, versions, currencies, dates/cadence, negation, format/language constraints + `x-cache-guard`) | Cosine only | Cosine only | Similarity threshold only | Similarity threshold only | Similarity / ONNX scorer | Distance threshold / cross-encoder optional |
| **Multi-turn conversation safety** | **Yes** (`historyFingerprint` over prior turns + latest non-system turn embedding capped at `MAX_EMBED_CHARS=2400`) | Full-prompt hash/embed | Prompt cache | Last-message or full-prompt | Full-prompt / session | Last query or concatenated | Query text only |
| **Zero-cost local embedder + LRU cache** | **Yes** (`LocalEmbedding` q8 ONNX + `CachedEmbedding` 512-entry LRU with in-flight coalescing) | External embedder API / plugin | Managed embeddings | Calls external embedding endpoint | Managed / OpenAI embeddings | External or ONNX | Requires vectorizer |
| **Single-flight stampede protection** | **Yes** (L1 miss + embedding coalescing) | Limited | Partial | Partial | No | No | No |
| **Per-request cache directives** | **Yes** (`x-cache-control: no-cache \| no-store`, `x-cache-ttl: <s>`) | Headers (`x-bf-cache-*`) | Cache headers | `cache: { no-cache }` | `Helicone-Cache-Enabled` | Programmatic flags | Code options |
| **Failover with model remapping** | **Yes** (`x-fallback-providers`, `FALLBACK_PROVIDERS`, remaps to healthy target's `defaultModel`, exposes `x-fallback-from`/`x-fallback-model`) | Yes (fallback config) | Config fallback rules | Router fallbacks (alias groups) | Fallback config | N/A | N/A |
| **Circuit breaker correctness** | **Yes** (`TargetBreaker`, does not trip on `400`/`404` typos, honors HTTP `Retry-After`) | Basic retry/failover | Configurable retries | Cooldowns per deployment | Rate/error routing | N/A | N/A |
| **Mid-session provider switch adaptation** | **Yes** (`adaptRequestForProvider`: multi-system hoisting, consecutive-role merging, Anthropic `top_p` normalization) | Partial schema transform | Virtual key routing | Basic schema mapping | Proxy passthrough | N/A | N/A |

---

## 3. Verified Benchmark Numbers in Relay

All measurements below were captured directly from runnable repo harnesses (`evaluation/`, `scripts/`):

### 3.1 Semantic Precision & Lexical Guard Impact (`npm run eval`, `npm run eval:real`)

| Suite & Conditions | Threshold | TP | FP | FN | TN | Precision | Recall | Net $/1k |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Controlled cosine sweep (`threshold-sweep/v1`, 26 pairs) | `0.92` | 7 | 0 | 0 | 19 | 100.0% | 100.0% | +$0.0140 |
| Real ONNX (`real-embeddings/v1`, 233 pairs, w/ `lexicalGuard`) | `0.85` | 63 | 4 | 12 | 154 | 94.0% | 84.0% | -$8.0092 |
| Real ONNX (`real-embeddings/v1`, 233 pairs, w/ `lexicalGuard`) | `0.90` | **48** | **0** | 27 | **158** | **100.0%** | **64.0%** | **+$0.4113** |
| Real ONNX (`real-embeddings/v1`, 233 pairs, w/ `lexicalGuard`) | `0.92` | 46 | **0** | 29 | 158 | 100.0% | 61.3% | +$0.3942 |
| Real ONNX (`real-embeddings/v1`, 233 pairs, w/ `lexicalGuard`) | `0.95` | 45 | **0** | 30 | 158 | 100.0% | 60.0% | +$0.3856 |

Key gain from adding `lexicalGuard`: zero-FP operation on `real-embeddings/v1` moved from `0.95` (duplicates only, 0/30 paraphrases) down to **`0.90` (`0` FPs across all 24 `date-number` and 24 `constraint` negatives, `0` metadata violations, and `3/30` safe paraphrases served)**.

### 3.2 Loopback Cache & Large-Context Scaling (`npm run bench`, `npm run bench:large-context`)

- **Short HTTP Loopback (`npm run bench`, mock +50 ms, real ONNX `all-mpnet-base-v2`):**
  - Exact HIT (`n=20`): client RTT **avg 2.72 ms** (`median 2.46 ms`, `p95 4.47 ms`), gateway overhead `avg 0.00 ms` vs MISS `p95 75.63 ms`.
  - Single-flight stampede (`50` concurrent identical cold asks): **1 upstream provider call**, `49` coalesced (`x-coalesced: true`), `wall 3626.60 ms`.
  - Semantic HIT (`paraphrase`, `similarity 0.9103`, threshold `0.80`): answer reused with 0 extra calls; `temp 0.5` & `tenant B` safely missed.
  - Fault tolerance: throwing cache backend degraded gracefully (`HTTP 200`, `x-cache: MISS`, `cache_lookup_failed=1`, `cache_write_failed=1`).
- **Large Context (`npm run bench:large-context`, 8 KB – 256 KB):**
  - `8 KB`: Exact HIT `p50/p95` `15.3 / 16.0 ms`, Semantic HIT `15.8 / 18.5 ms` (`0` provider calls, `0` wrong verdicts).
  - `32 KB`: Exact HIT `15.4 / 16.8 ms`, Semantic HIT `15.5 / 23.3 ms`.
  - `64 KB`: Exact HIT `15.1 / 16.3 ms`, Semantic HIT `20.3 / 33.7 ms`.
  - `128 KB`: Exact HIT `15.1 / 19.2 ms`, Semantic HIT `46.2 / 54.4 ms`.
  - `256 KB`: Exact HIT `14.8 / 18.0 ms`, Semantic HIT `78.0 / 97.2 ms` (`0` provider calls, `0` wrong verdicts across all 5 payload sizes after candidate over-fetch fix in `src/api/routes/chat.ts`).

### 3.3 Live Free-Model Sessions: Groq & OpenCode Zen (`npm run bench:live-sessions`)

See [`evaluation/live-free-models-sessions.md`](./live-free-models-sessions.md) for the complete table:

- **Discovery (`15` candidates):**
  - **Groq (`4/4` ready):** `openai/gpt-oss-120b` (`242.8 ms`), `qwen/qwen3.8-27b` (`238 ms`), `allam-2-7b` (`312.8 ms`), `openai/gpt-oss-20b` (`389.3 ms`).
  - **OpenCode Zen (`0/11` available at test time):** all 11 free IDs (`big-pickle`, `deepseek-v4.1-flash-free`, `mimo-v2.6-flash-free`, `beam-free`, `flint-40b-free`, `hy4-flash-free`, `iceman-free`, `jev-1.13-free`, `nemotron-3.5-lightning-free`, `nemotron-3.5-super-vl-free`, `seaglass-alpha-free`) returned HTTP `429 FreeUsageLimitError`.
- **Short, Mid (6-turn), Long (4.4–10.5 KB) & Session Switching Highlights on Groq:**
  - **`openai/gpt-oss-120b`:** Short `732.1 ms -> 16.7 ms` (`HIT`), guard blocked `30 vs 60 words` (`numeric-mismatch`), `4/4` coalesced, Mid 6t HIT `10 ms`, diff-history blocked (`history-fingerprint-mismatch`), mid-session model/provider switch `-> groq/qwen/qwen3.8-27b` (`HTTP 200`, `352.1 ms`), Long `10.5 KB` `1312 ms -> 14.5 ms p50 / 17.1 ms p95` (**`90.5x` speedup**).
  - **`qwen/qwen3.8-27b`:** Short `188.6 ms -> 2.5 ms` (`HIT`), guard `numeric-mismatch`, `4/4` coalesced, Mid 6t HIT `4.8 ms`, diff-history blocked (`history-fingerprint-mismatch`), switch `-> groq/openai/gpt-oss-120b` (`HTTP 200`, `381.3 ms`), Long `10.2 KB` `797.2 ms -> 14.6 ms p50 / 19.4 ms p95` (**`54.6x` speedup**).
  - **`allam-2-7b` (`4096` ctx):** Short `242.6 ms -> 5.3 ms` (`HIT`), guard `numeric-mismatch`, `4/4` coalesced, Mid 6t HIT `13.5 ms`, diff-history blocked, switch `HTTP 200`, Long `4.4 KB` `647.4 ms -> 6.8 ms p50 / 7.7 ms p95` (**`95.2x` speedup**).
  - **`openai/gpt-oss-20b`:** Short `514.6 ms -> 17.2 ms` (`HIT`), `4/4` coalesced, Mid switch `HTTP 200`; Long hit Groq's `8000 TPM` free-tier ceiling (`429`).
- **E2E Outage Failover (`tests/e2e/failover-and-session-switch.e2e.test.ts`):** verified deterministic 503 primary outage failing over via `x-fallback-providers` to secondary adapter with `defaultModel` remapping and `x-fallback: true` / `x-fallback-from` / `x-fallback-model` headers, non-tripping `404` checks, and Anthropic/Groq/Gemini multi-system hoisting & role alternation.

---

## 4. Architecture Improvements Implemented & Next Bottlenecks

1. **Candidate Over-Fetch Before Guard Filtering:** Previously `findSimilar(..., { topK: 3 })` truncated ties before `isReusableSemantic`, allowing earlier guarded rows (`numeric-mismatch` or `temperature-mismatch`) to hide valid matches (`128 KB` & `256 KB` failures in `bench:large-context`). Over-fetching `min(20, max(topK, topK * 4))` fixed all 5 payload tiers (`0` wrong verdicts, `0` provider calls).
2. **Remaining Optimization Opportunities (Next Iteration):**
   - **L2 ANN Index for Large Vector Stores:** `InMemoryVectorStore` uses a linear Float64 unrolled dot-product per `(tenant, provider, model)` bucket (sub-millisecond up to ~5k rows/bucket); HNSW or quantized pre-filtering only becomes necessary above ~25k vectors per bucket.
   - **Adaptive Free-Tier TPM Routing:** Combine `TargetBreaker` with per-model token-window accounting so high-context prompts auto-prefer high-TPM targets when a free-tier 8K TPM ceiling (`429`) approaches.
   - **Pre-Save Guard Extraction:** Precomputing lexical signatures and `historyFingerprint` at write time on `SemanticEntry` avoids recomputing regex passes on cached candidate strings during read.
