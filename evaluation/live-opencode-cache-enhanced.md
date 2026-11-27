# Relay live cache/policy benchmark — enhanced

Generated: 2026-11-17T12:37:03.560Z

- Provider: **opencode** (https://opencode.ai/inference/go/openai/v1)
- Model: **deepseek-v4.1-flash** (the only generated model used by this run)
- Embeddings: local ONNX (no external embedding API)
- Exact cache: memory LRU and Redis; semantic store: in-memory vector store
- Reuse threshold: 0.95
- Result: **PASS** — 104/104 checks passed

## Environment

- node: v22.23.2
- platform: win32
- arch: x64
- cpu: Intel(R) Core(TM) i7-9700 CPU @ 3.00GHz
- cpu_count: 8
- total_mem_mb: 8134

## Performance

| Scenario | Measurement | n | p50 | p95 | p99 | Note |
|---|---|---:|---:|---:|---:|---|
| S1 exact cache | exact MISS (real provider) | 1 | 6055 | 6055 | 6055 | 1 call |
| S1 exact cache | exact HIT sequential | 100 | 15.4 | 16.3 | 16.7 | 0 wrong |
| S1 exact cache | exact HIT concurrent (50) | 300 | 41.3 | 65.5 | 72.3 | 0 wrong |
| S1 exact cache | temperature drift MISS/HIT | 2 | 1 | 4415.1 | 4415.1 | MISS/MISS/HIT |
| S2 semantic cache + policy | semantic seed MISS | 1 | 4636.1 | 4636.1 | 4636.1 | 1 call |
| S2 semantic cache + policy | semantic HIT first | 1 | 24.4 | 24.4 | 24.4 | sim 1.0000 |
| S2 semantic cache + policy | semantic HIT sequential | 100 | 15.5 | 16.5 | 16.6 | 0 wrong |
| S2 semantic cache + policy | semantic HIT concurrent (20) | 200 | 17.2 | 25.5 | 26.9 | 0 wrong |
| S2 semantic cache + policy | near-duplicate MISS | 1 | 4782.1 | 4782.1 | 4782.1 | sim null |
| S2 semantic cache + policy | policy drift MISSes | 4 | 3942.6 | 5901.4 | 5901.4 | 4 calls |
| S3 single-flight | single-flight burst | 25 | 4371.1 | 4372.5 | 4372.6 | wall 4375 ms |
| S3 single-flight | post-burst exact HIT | 1 | 2.8 | 2.8 | 2.8 | HIT |
| S5 exact cache layers (memory vs Redis) | memory exact HIT | 1000 | 38.7 | 52.5 | 58.3 | throughput 1261 rps |
| S5 exact cache layers (memory vs Redis) | Redis exact HIT | 1000 | 35.3 | 51.1 | 59.9 | throughput 1384 rps |
| S5 exact cache layers (memory vs Redis) | memory direct get | 5000 | 0 | 0 | 0 | in-process, no HTTP |
| S5 exact cache layers (memory vs Redis) | Redis direct get | 5000 | 0.1 | 0.2 | 0.2 | in-process, loopback Redis |
| S6 large-context exact cache | 8KB exact HIT | 50 | 30.1 | 73.2 | 88.1 | body 8386 B |
| S6 large-context exact cache | 64KB exact HIT | 50 | 19 | 24.8 | 25.2 | body 65720 B |
| S7 TTL expiry | exact seed / hit / expired / hit | 4 | 10.2 | 4344.6 | 4344.6 | MISS -> HIT -> MISS -> HIT |
| S7 TTL expiry | semantic seed / hit / expired / hit | 4 | 32.1 | 3739.8 | 3739.8 | MISS -> SEMANTIC_HIT -> MISS -> SEMANTIC_HIT |
| S8 cache-outage degradation | miss with dead cache | 1 | 5385.5 | 5385.5 | 5385.5 | 200 / MISS |
| S8 cache-outage degradation | repeat with dead cache | 1 | 4806.4 | 4806.4 | 4806.4 | 200 / MISS |
| S9/S10 stream + anonymous bypass | stream #1 (total / ttft) | 2 | 3526.4 | 3895.3 | 3895.3 | BYPASS |
| S9/S10 stream + anonymous bypass | stream #2 (total / ttft) | 2 | 4387 | 4761.3 | 4761.3 | BYPASS |
| S9/S10 stream + anonymous bypass | non-stream after streams | 1 | 4847.8 | 4847.8 | 4847.8 | MISS |
| S9/S10 stream + anonymous bypass | anonymous #1/#2 | 2 | 12760.2 | 24803 | 24803 | BYPASS/BYPASS |
| POLICY reuse + exact-key matrix | policy cases | 13 | 0 | 0 | 0 | 13 reasons asserted |
| POLICY reuse + exact-key matrix | key identity cases | 9 | 0 | 0 | 0 | hash/key equality |

All latency values are milliseconds unless the row says otherwise. MISS rows include the real DeepSeek Flash provider call.

## Checks

The API key is read from OPENCODE_API_KEY in the gitignored .env and is never written to this report.
