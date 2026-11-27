# Relay live cache/policy benchmark — no-embed-cache

Generated: 2026-11-17T12:41:27.962Z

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
| S1 exact cache | exact MISS (real provider) | 1 | 3967.6 | 3967.6 | 3967.6 | 1 call |
| S1 exact cache | exact HIT sequential | 100 | 15.5 | 16.7 | 17.2 | 0 wrong |
| S1 exact cache | exact HIT concurrent (50) | 300 | 57.7 | 85.1 | 93.4 | 0 wrong |
| S1 exact cache | temperature drift MISS/HIT | 2 | 5.4 | 2601.5 | 2601.5 | MISS/MISS/HIT |
| S2 semantic cache + policy | semantic seed MISS | 1 | 2654 | 2654 | 2654 | 1 call |
| S2 semantic cache + policy | semantic HIT first | 1 | 22.8 | 22.8 | 22.8 | sim 1.0000 |
| S2 semantic cache + policy | semantic HIT sequential | 100 | 41.2 | 58.1 | 91.1 | 0 wrong |
| S2 semantic cache + policy | semantic HIT concurrent (20) | 200 | 649.5 | 804.3 | 807.2 | 0 wrong |
| S2 semantic cache + policy | near-duplicate MISS | 1 | 3747.6 | 3747.6 | 3747.6 | sim null |
| S2 semantic cache + policy | policy drift MISSes | 4 | 3125.1 | 4311.4 | 4311.4 | 4 calls |
| S3 single-flight | single-flight burst | 25 | 4038.4 | 4039.2 | 4039.3 | wall 4041.5 ms |
| S3 single-flight | post-burst exact HIT | 1 | 4.5 | 4.5 | 4.5 | HIT |
| S5 exact cache layers (memory vs Redis) | memory exact HIT | 1000 | 37 | 52.3 | 56.9 | throughput 1297 rps |
| S5 exact cache layers (memory vs Redis) | Redis exact HIT | 1000 | 32.1 | 44.4 | 51 | throughput 1480 rps |
| S5 exact cache layers (memory vs Redis) | memory direct get | 5000 | 0 | 0 | 0 | in-process, no HTTP |
| S5 exact cache layers (memory vs Redis) | Redis direct get | 5000 | 0.1 | 0.1 | 0.2 | in-process, loopback Redis |
| S6 large-context exact cache | 8KB exact HIT | 50 | 10.3 | 15.1 | 16 | body 8386 B |
| S6 large-context exact cache | 64KB exact HIT | 50 | 18.5 | 23 | 23.6 | body 65720 B |
| S7 TTL expiry | exact seed / hit / expired / hit | 4 | 14.9 | 5016.1 | 5016.1 | MISS -> HIT -> MISS -> HIT |
| S7 TTL expiry | semantic seed / hit / expired / hit | 4 | 31.6 | 4001.2 | 4001.2 | MISS -> SEMANTIC_HIT -> MISS -> SEMANTIC_HIT |
| S8 cache-outage degradation | miss with dead cache | 1 | 5517.6 | 5517.6 | 5517.6 | 200 / MISS |
| S8 cache-outage degradation | repeat with dead cache | 1 | 5334.9 | 5334.9 | 5334.9 | 200 / MISS |
| S9/S10 stream + anonymous bypass | stream #1 (total / ttft) | 2 | 8476 | 8809.1 | 8809.1 | BYPASS |
| S9/S10 stream + anonymous bypass | stream #2 (total / ttft) | 2 | 3653.3 | 3963.2 | 3963.2 | BYPASS |
| S9/S10 stream + anonymous bypass | non-stream after streams | 1 | 7986 | 7986 | 7986 | MISS |
| S9/S10 stream + anonymous bypass | anonymous #1/#2 | 2 | 16948.5 | 36837.7 | 36837.7 | BYPASS/BYPASS |
| POLICY reuse + exact-key matrix | policy cases | 13 | 0 | 0 | 0 | 13 reasons asserted |
| POLICY reuse + exact-key matrix | key identity cases | 9 | 0 | 0 | 0 | hash/key equality |

All latency values are milliseconds unless the row says otherwise. MISS rows include the real DeepSeek Flash provider call.

## Checks

The API key is read from OPENCODE_API_KEY in the gitignored .env and is never written to this report.
