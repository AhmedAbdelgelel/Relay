# Live Free-Model Sessions Benchmark (Groq & OpenCode Zen)

Generated: 2026-11-27T20:38:49.927Z  
Relay pipeline: L1 Exact + L2 Semantic (`threshold=0.9`, `lexicalGuard=true`, `MAX_EMBED_CHARS=2400`) + Single-Flight + TargetBreaker Auto-Failover + Session Message Adaptation.

## 1. Model Discovery & Probe Status

| Provider | Model | Context Window | Status | Probe Latency | Notes |
|---|---|---:|---|---:|---|
| groq | `openai/gpt-oss-120b` | 131072 | ready | 242.8 ms | OK |
| groq | `qwen/qwen3.8-27b` | 131072 | ready | 238 ms | OK |
| groq | `allam-2-7b` | 4096 | ready | 312.8 ms | OK |
| groq | `openai/gpt-oss-20b` | 131072 | ready | 389.3 ms | OK |
| opencode | `big-pickle` | 65536 | unavailable | 11148.2 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `deepseek-v4.1-flash-free` | 65536 | unavailable | 10855.7 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `mimo-v2.6-flash-free` | 65536 | unavailable | 11060.1 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `beam-free` | 65536 | unavailable | 11023.4 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `flint-40b-free` | 65536 | unavailable | 11074.5 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `hy4-flash-free` | 65536 | unavailable | 11146 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `iceman-free` | 65536 | unavailable | 10786.3 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `jev-1.13-free` | 65536 | unavailable | 10684.8 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `nemotron-3.5-lightning-free` | 65536 | unavailable | 10705.1 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `nemotron-3.5-super-vl-free` | 65536 | unavailable | 10710.9 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |
| opencode | `seaglass-alpha-free` | 65536 | unavailable | 10766.4 ms | HTTP 429: opencode rate limited. {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"}} |

## 2. Short, Mid, and Long Session Results

| Provider / Model | Short Cold → Exact HIT | Short Guard (`30` vs `60` words) | Single-Flight Coalesced | Mid (6t) Exact HIT | Mid Diff-History Guard | Mid Provider Switch | Long Payload | Long Cold → Exact p50/p95 (Speedup) | Bounded Sem Lookup | Failover (`failing-mock`) |
|---|---|---|---|---|---|---|---|---|---|---|
| groq/`openai/gpt-oss-120b` | 732.1ms → 16.7ms (HIT) | MISS (numeric-mismatch) | 4/4 (833.3ms) | 10ms (HIT) | MISS (history-fingerprint-mismatch) | -> groq/qwen/qwen3.8-27b HTTP 200 (352.1ms) | 8t / 10.5 KB | 1312ms → 14.5/17.1ms (90.5x) | 10877.7ms (-) | HTTP 500 -> null/- (3.4ms) |
| groq/`qwen/qwen3.8-27b` | 188.6ms → 2.5ms (HIT) | MISS (numeric-mismatch) | 4/4 (853.5ms) | 4.8ms (HIT) | MISS (history-fingerprint-mismatch) | -> groq/openai/gpt-oss-120b HTTP 200 (381.3ms) | 8t / 10.2 KB | 797.2ms → 14.6/19.4ms (54.6x) | 10924.4ms (-) | HTTP 500 -> null/- (16.4ms) |
| groq/`allam-2-7b` | 242.6ms → 5.3ms (HIT) | MISS (numeric-mismatch) | 4/4 (276.3ms) | 13.5ms (HIT) | MISS (history-fingerprint-mismatch) | -> groq/openai/gpt-oss-120b HTTP 200 (485ms) | 6t / 4.4 KB | 647.4ms → 6.8/7.7ms (95.2x) | 11348.7ms (-) | HTTP 500 -> null/- (6.1ms) |
| groq/`openai/gpt-oss-20b` | 514.6ms → 17.2ms (HIT) | MISS (miss) | 4/4 (467ms) | 915.3ms (MISS) | MISS (miss) | -> groq/openai/gpt-oss-120b HTTP 200 (552ms) | — | — | — | — |

## 3. Gateway Aggregate Counters

- Total requests processed: 128
- L1 exact hits: 37
- L2 semantic hits: 1
- Semantic guard rejections: 11 ({"numeric-mismatch":5,"history-fingerprint-mismatch":3,"max-tokens-mismatch":2,"system-fingerprint-mismatch":1})
- Single-flight coalesced joins: 16
- Auto-failovers executed: 0
- ONNX embedding cache: 30 hits / 35 misses

## 4. Warnings / Rate-Limit Observations

- `groq/openai/gpt-oss-20b`: long-cold status=429: groq rate limited. {"error":{"message":"Rate limit reached for model `openai/gpt-oss-20b` in organization `org_01m8cmgcy1e0mvjw9gwjv4f7x1` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 4280, Requested 3866. Please try again in 1.095s. Need more tokens? Upgrade to Dev Tier today at https://conso

