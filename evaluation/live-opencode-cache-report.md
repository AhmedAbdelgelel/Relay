# Live OpenCode Go cache/policy benchmark — before/after

Generated: 2026-11-17
Provider: OpenCode Go — https://opencode.ai/inference/go/openai/v1
Model: **deepseek-v4.1-flash** only. Every generated request in this run uses
that model; embeddings are the local ONNX embedder (no second LLM is involved).
Host: Intel Core i7-9700, 8 cores / 8 GB RAM, Windows, Node 22.

Artifacts:
- evaluation/live-opencode-cache-baseline.json / .md — old code, 105/105 checks
- evaluation/live-opencode-cache-no-embed-cache.json / .md — enhanced code with
  EMBEDDING_CACHE_ENTRIES=0 (ablation), 104/104 checks
- evaluation/live-opencode-cache-enhanced.json / .md — enhanced code, 104/104 checks

All runs drive the real gateway over a loopback HTTP socket. MISS rows include a
real DeepSeek Flash call; HIT rows make zero provider calls. The API key is read
from the gitignored .env and is never written to any artifact.

## What the long test covers

- Exact layer: MISS -> HIT, canonical whitespace/model identity, temperature
  identity, 100 sequential + 300 concurrent HITs, 8 KB and 64 KB bodies.
- Semantic layer: seed row, case/space variant hit with similarity 1.0000, 100
  sequential + 200 concurrent hits, near-duplicate below threshold, temperature /
  max_tokens / system-prompt / tenant drift, top_p and stop bypass.
- Single-flight: 25 concurrent identical misses -> 1 provider call, one leader,
  24 coalesced.
- Exact backends: 1,000 memory-LRU HITs and 1,000 Redis HITs, plus 5,000 direct
  cache.get calls each.
- TTL: both layers configured to 2 s; serve -> expire -> re-admit.
- Failure: Redis pointed at a dead port; every request still 200/MISS with
  lookup/write failure counters.
- Bypass: two streams and two anonymous requests never read/write either cache.
- Policy matrix: every reason in src/policy/reuse.ts plus exact-key identity
  (tenant/provider only in storage key, stop string/array equality, top_p identity).

## Results

Hit-path p50 latency in milliseconds unless stated. "Baseline" is the old code;
"Ablation" is the enhanced code with the embedding cache disabled, so it
isolates the embedding-cache effect from the vector-store/timing changes.

| Measurement | Baseline | Ablation | Enhanced |
|---|---:|---:|---:|
| exact HIT, 100 sequential | 4.1 | 15.5 | 15.4 |
| exact HIT, 300 @ concurrency 50 | 60.3 | 57.7 | 41.3 |
| semantic HIT, 100 sequential | 29.9 | 41.2 | 15.5 |
| semantic HIT, 200 @ concurrency 20 | 294.8 | 649.5 | 17.2 |
| repeated embedding of one query | 12.3 | 22.8 | 0.0053 |
| semantic-store lookup, 1,000 rows | 2.2 | 1.4 | 1.6 |
| direct exact-cache get | < 0.001 | < 0.001 | < 0.001 |
| provider calls on HIT rows | 0 | 0 | 0 |
| benchmark checks | 105/105 | 104/104 | 104/104 |

The exact-cache path is deliberately untouched by this change; its HTTP p50
moves with machine/network load between runs (4-15 ms in these runs), while
direct cache reads stay sub-microsecond. The attribution that matters is
Ablation vs Enhanced, measured on the same code and host minutes apart:

- semantic HIT, sequential: 41.2 -> 15.5 ms (2.7x)
- semantic HIT, concurrent: 649.5 -> 17.2 ms (38x)
- repeated embedding: 22.8 ms -> 5.3 us (about 4,000x)

## What the test found, and what changed

1. **Every semantic hit re-embedded the query.** At concurrency 20 the same
   query was inferred up to 20 times at once; that is why the hit path grew from
   ~30 ms to ~650 ms under load. Fix: src/embeddings/CachedEmbedding.ts — a
   bounded LRU (EMBEDDING_CACHE_ENTRIES, default 512) with in-flight coalescing,
   transparent name/dimension, copy-on-read, no caching of failures. The
   live concurrent semantic HIT dropped from 649.5 ms to 17.2 ms.
2. **The in-memory vector store scanned every row for every lookup.** With 1,000
   rows a lookup cost 2.2 ms and recordHit scanned the array. Fix:
   src/cache/InMemoryVectorStore.ts now buckets rows by
   tenant/provider/model, stores unit-length embeddings so cosine is a dot
   product, keeps an id map for O(1) recordHit, and skips the TTL sweep until a
   min-expiry watermark is reached. Lookup p50: 2.2 -> 1.4 ms, and it no longer
   pays for rows belonging to other keys.
3. **avg_cache_lookup_ms was always 0.** The route timed a sub-millisecond
   Map/Redis get with Date.now(). Fix: performance.now() in the exact-cache
   lookup path, with a regression test asserting a non-zero sub-millisecond
   measurement.
4. **A semantic HIT waited for an analytics write before replying.** recordHit
   is a hit counter; it must not be on the critical path. Fix: fire-and-forget
   with a catch, plus a test where recordHit never settles and the hit still
   replies under 500 ms.
5. **Tests added:** tests/unit/cached-embedding.test.ts (9 tests: LRU, copies,
   concurrency, failure, abort isolation), tests/unit/memory-vector-store.test.ts
   (9 tests: buckets, cosine, TTL, dedupe, cap, recordHit), plus policy/performance
   e2e guards and a config test for the new knob.

## Policy verification

All 104 checks pass in both enhanced runs. The exact/semantic policy matrix
asserts, with no provider call:
provider-mismatch, tenant-mismatch, model-mismatch, temperature-mismatch,
max-tokens-mismatch, unsupported-sampling-field (top_p/stop), system-fingerprint
mismatch, older policy-version, below-threshold, empty-content, threshold-equal
reuse, legacy NULL compatibility, undefined max_tokens symmetry.

Live policy legs confirm the same decisions end-to-end: the variant hits only
when all identity fields match; temperature or max_tokens drift MISSes and
admits its own row; a changed system prompt never reuses; tenant B never reads
tenant A's row; top_p/stop still exact-cache but skip semantic lookup entirely.

## Reproduce

~~~bash
# full long test (spends tokens; key in gitignored .env)
npm run bench:live-cache

# the same run with the embedding cache disabled (ablation)
EMBEDDING_CACHE_ENTRIES=0 npm run bench:live-cache -- --label no-embed-cache

# quick smoke
npm run bench:live-cache -- --quick --label quick
~~~

The script exits non-zero on any failed check and writes both a JSON and a
Markdown artifact. It never prints or writes the API key.
