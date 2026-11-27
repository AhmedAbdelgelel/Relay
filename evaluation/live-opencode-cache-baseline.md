# Relay live cache/policy benchmark — baseline

Generated: 2026-11-17T12:23:28.541Z

- Provider: **opencode** (https://opencode.ai/inference/go/openai/v1)
- Model: **deepseek-v4.1-flash** (the only generated model used by this run)
- Embeddings: local ONNX (no external embedding API)
- Exact cache: memory LRU and Redis; semantic store: in-memory vector store
- Reuse threshold: 0.95
- Result: **PASS** — 105/105 checks passed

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
| S1 exact cache | exact MISS (real provider) | 1 | 3402.1 | 3402.1 | 3402.1 | 1 call |
| S1 exact cache | exact HIT sequential | 100 | 4.1 | 15.7 | 31.3 | 0 wrong |
| S1 exact cache | exact HIT concurrent (50) | 300 | 60.3 | 129.2 | 134.7 | 0 wrong |
| S1 exact cache | temperature drift MISS/HIT | 2 | 1.2 | 4296.2 | 4296.2 | MISS/MISS/HIT |
| S2 semantic cache + policy | semantic seed MISS | 1 | 3513.1 | 3513.1 | 3513.1 | 1 call |
| S2 semantic cache + policy | semantic HIT first | 1 | 16.6 | 16.6 | 16.6 | sim 1.0000 |
| S2 semantic cache + policy | semantic HIT sequential | 100 | 29.9 | 36.4 | 39.8 | 0 wrong |
| S2 semantic cache + policy | semantic HIT concurrent (20) | 200 | 294.8 | 347.4 | 348.8 | 0 wrong |
| S2 semantic cache + policy | near-duplicate MISS | 1 | 4465.6 | 4465.6 | 4465.6 | sim null |
| S2 semantic cache + policy | policy drift MISSes | 4 | 3330 | 5652 | 5652 | 4 calls |
| S3 single-flight | single-flight burst | 25 | 2399.1 | 2399.6 | 2399.6 | wall 2402.2 ms |
| S3 single-flight | post-burst exact HIT | 1 | 1.5 | 1.5 | 1.5 | HIT |
| S5 exact cache layers (memory vs Redis) | memory exact HIT | 1000 | 31.2 | 44.8 | 50.8 | throughput 1523 rps |
| S5 exact cache layers (memory vs Redis) | Redis exact HIT | 1000 | 29.9 | 41.3 | 46.9 | throughput 1589 rps |
| S5 exact cache layers (memory vs Redis) | memory direct get | 5000 | 0 | 0 | 0 | in-process, no HTTP |
| S5 exact cache layers (memory vs Redis) | Redis direct get | 5000 | 0.1 | 0.1 | 0.1 | in-process, loopback Redis |
| S6 large-context exact cache | 8KB exact HIT | 50 | 6.7 | 11.1 | 11.6 | body 8386 B |
| S6 large-context exact cache | 64KB exact HIT | 50 | 15 | 17.3 | 18 | body 65720 B |
| S7 TTL expiry | exact seed / hit / expired / hit | 4 | 9.4 | 3785.9 | 3785.9 | MISS -> HIT -> MISS -> HIT |
| S7 TTL expiry | semantic seed / hit / expired / hit | 4 | 35.2 | 4427.5 | 4427.5 | MISS -> SEMANTIC_HIT -> MISS -> SEMANTIC_HIT |
| S8 cache-outage degradation | miss with dead cache | 1 | 4824.9 | 4824.9 | 4824.9 | 200 / MISS |
| S8 cache-outage degradation | repeat with dead cache | 1 | 3829.2 | 3829.2 | 3829.2 | 200 / MISS |
| S9/S10 stream + anonymous bypass | stream #1 (total / ttft) | 2 | 5619.7 | 6129.4 | 6129.4 | BYPASS |
| S9/S10 stream + anonymous bypass | stream #2 (total / ttft) | 2 | 3979.1 | 4529.2 | 4529.2 | BYPASS |
| S9/S10 stream + anonymous bypass | non-stream after streams | 1 | 10102.6 | 10102.6 | 10102.6 | MISS |
| S9/S10 stream + anonymous bypass | anonymous #1/#2 | 2 | 9779.7 | 33618.8 | 33618.8 | BYPASS/BYPASS |
| POLICY reuse + exact-key matrix | policy cases | 13 | 0 | 0 | 0 | 13 reasons asserted |
| POLICY reuse + exact-key matrix | key identity cases | 9 | 0 | 0 | 0 | hash/key equality |

All latency values are milliseconds unless the row says otherwise. MISS rows include the real DeepSeek Flash provider call.

## Checks

| Check | Expected | Actual | Result |
|---|---|---|---|
| S1 first exact request returns 200 | 200 | 200 | PASS |
| S1 first exact request is MISS | MISS | MISS | PASS |
| S1 first exact request has content | > 0 | 158 | PASS |
| S1 first exact request uses opencode | opencode | opencode | PASS |
| S1 leading/trailing whitespace stays one exact identity | HIT | HIT | PASS |
| S1 temperature is part of exact identity | MISS/MISS/HIT | MISS/MISS/HIT | PASS |
| S1 exact hits avoid the provider | 3 | 3 | PASS |
| S1 no wrong verdicts | 0 | 0 | PASS |
| S2 semantic seed is MISS | MISS | MISS | PASS |
| S2 seed has content | > 0 | 97 | PASS |
| S2 case/space variant is SEMANTIC_HIT | SEMANTIC_HIT | SEMANTIC_HIT | PASS |
| S2 semantic similarity clears threshold | >= 0.95 | 1 | PASS |
| S2 semantic hit reuses seed content | A cache hit occurs when requested data i | A cache hit occurs when requested data i | PASS |
| S2 near-duplicate below threshold is MISS | MISS | MISS | PASS |
| S2 near-duplicate has no similarity header | null | null | PASS |
| S2 near-duplicate is exact-cached after admission | HIT | HIT | PASS |
| S2 temperature drift blocks semantic reuse | MISS | MISS | PASS |
| S2 temperature-drifted request exact-caches | HIT | HIT | PASS |
| S2 max_tokens drift blocks semantic reuse | MISS | MISS | PASS |
| S2 max_tokens-drifted request exact-caches | HIT | HIT | PASS |
| S2 system-prompt drift blocks semantic reuse | MISS | MISS | PASS |
| S2 system-prompt-drifted request exact-caches | HIT | HIT | PASS |
| S2 tenant isolation blocks semantic reuse | MISS | MISS | PASS |
| S2 tenant B exact-caches its own row | HIT | HIT | PASS |
| S2 top_p exact cache still works | MISS/HIT | MISS/HIT | PASS |
| S2 top_p skips semantic lookup | MISS/null | MISS/null | PASS |
| S2 stop exact cache still works | MISS/HIT | MISS/HIT | PASS |
| S2 stop skips semantic lookup | MISS/null | MISS/null | PASS |
| S2 policy misses call the provider only when unsafe | 10 | 10 | PASS |
| S2 no wrong semantic verdicts | 0 | 0 | PASS |
| S2 metrics count semantic hits | >= 301 | 301 | PASS |
| S2 metrics count semantic misses | >= 1 | 6 | PASS |
| S3 concurrent burst all 200 | 200 | 200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200,200 | PASS |
| S3 concurrent burst makes one provider call | 1 | 1 | PASS |
| S3 burst has one leader and N-1 coalesced | 24 | 24 | PASS |
| S3 repeat after burst is exact HIT | HIT | HIT | PASS |
| S3 metrics leaders | 1 | 1 | PASS |
| S3 metrics coalesced | 24 | 24 | PASS |
| S3 metrics provider_requests | 1 | 1 | PASS |
| S5 memory exact warm is MISS | MISS | MISS | PASS |
| S5 memory exact hits make no provider call | 1 | 1 | PASS |
| S5 Redis exact warm is MISS | MISS | MISS | PASS |
| S5 layer benchmark makes only the two warm calls | 2 | 2 | PASS |
| S5 memory hit verdicts | 0/0 | 0 wrong / 0 errors | PASS |
| S5 Redis hit verdicts | 0/0 | 0 wrong / 0 errors | PASS |
| S6 8KB warm is MISS | MISS | MISS | PASS |
| S6 8KB warm has content | > 0 | 150 | PASS |
| S6 8KB hits are HIT | 0 | 0 | PASS |
| S6 8KB hit p95 stays small | < 250 ms | 11.1 | PASS |
| S6 64KB warm is MISS | MISS | MISS | PASS |
| S6 64KB warm has content | > 0 | 13 | PASS |
| S6 64KB hits are HIT | 0 | 0 | PASS |
| S6 64KB hit p95 stays small | < 250 ms | 17.3 | PASS |
| S6 large contexts make one provider call per size | 2 | 2 | PASS |
| S7 exact TTL serves before expiry | MISS/HIT | MISS/HIT | PASS |
| S7 exact TTL expires | MISS | MISS | PASS |
| S7 exact TTL re-admits after expiry | HIT | HIT | PASS |
| S7 semantic TTL serves before expiry | MISS/SEMANTIC_HIT | MISS/SEMANTIC_HIT | PASS |
| S7 semantic TTL expires | MISS | MISS | PASS |
| S7 semantic TTL re-admits after expiry | SEMANTIC_HIT | SEMANTIC_HIT | PASS |
| S7 TTL scenario makes four provider calls | 4 | 4 | PASS |
| S8 cache outage still returns 200 | 200/200 | 200/200 | PASS |
| S8 cache outage degrades to MISS | MISS/MISS | MISS/MISS | PASS |
| S8 cache outage never corrupts the answer | > 0 | 202/195 | PASS |
| S8 cache outage calls the provider | 2 | 2 | PASS |
| S8 cache lookup failure is counted | >= 1 | 2 | PASS |
| S8 cache write failure is counted | >= 1 | 2 | PASS |
| S9 stream returns 200 | 200/200 | 200/200 | PASS |
| S9 stream is BYPASS | BYPASS/BYPASS | BYPASS/BYPASS | PASS |
| S9 stream terminates with [DONE] | true/true | true/true | PASS |
| S9 stream yields content | > 0 | 189/186 | PASS |
| S9 stream does not admit to exact cache | MISS | MISS | PASS |
| S10 anonymous lane is BYPASS | BYPASS/BYPASS | BYPASS/BYPASS | PASS |
| S10 anonymous lane is labelled | anonymous/anonymous | anonymous/anonymous | PASS |
| S10 anonymous lane does not populate exact cache | 0 | 0 | PASS |
| S10 anonymous returns 200 | 200/200 | 200/200 | PASS |
| S10 anonymous returns real provider content | > 0 | 198/162 | PASS |
| S10 anonymous does real provider work | > 500 ms | 33618.8/9779.7 | PASS |
| S9/S10 metrics count five provider requests | 5 | 5 | PASS |
| POLICY valid row reuses | ok | ok | PASS |
| POLICY provider mismatch | provider-mismatch | provider-mismatch | PASS |
| POLICY tenant mismatch | tenant-mismatch | tenant-mismatch | PASS |
| POLICY model mismatch | model-mismatch | model-mismatch | PASS |
| POLICY temperature mismatch | temperature-mismatch | temperature-mismatch | PASS |
| POLICY max_tokens mismatch | max-tokens-mismatch | max-tokens-mismatch | PASS |
| POLICY top_p skips semantic | unsupported-sampling-field | unsupported-sampling-field | PASS |
| POLICY stop skips semantic | unsupported-sampling-field | unsupported-sampling-field | PASS |
| POLICY system fingerprint mismatch | system-fingerprint-mismatch | system-fingerprint-mismatch | PASS |
| POLICY older policy version | policy-version-mismatch | policy-version-mismatch | PASS |
| POLICY below threshold | below-threshold | below-threshold | PASS |
| POLICY empty content | empty-content | empty-content | PASS |
| POLICY similarity at threshold | ok | ok | PASS |
| POLICY legacy NULL fingerprint is accepted (documented compatibility) | ok | ok | PASS |
| POLICY legacy NULL policy version is accepted (documented compatibility) | ok | ok | PASS |
| POLICY undefined max_tokens is symmetric | ok | ok | PASS |
| KEY exact hash trims message whitespace | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | PASS |
| KEY exact storage key trims message whitespace | llm:exact:v2:live-a-b8s57b:opencode:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | llm:exact:v2:live-a-b8s57b:opencode:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | PASS |
| KEY temperature changes identity | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | 6e63d13d856020e7e5b9ee36a4977ed5a78648a722526a8c4f5d5ff9d9443ea0 | PASS |
| KEY max_tokens changes identity | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | 80d6dbe8a3fa0eaf8e70c47cdba78753fda3bec693599a5b693b195011bc41a6 | PASS |
| KEY top_p changes identity | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | 4648f1e436e9fea7ea028e53cb98c89a4052799982c499f684b4f079c33cbdfb | PASS |
| KEY stop string and one-element array are equal | dd4e37dace002a16564c3f881d7604b7efdf4abcf15a1e3702a69f6e4180bb70 | dd4e37dace002a16564c3f881d7604b7efdf4abcf15a1e3702a69f6e4180bb70 | PASS |
| KEY tenant is in the storage key only | llm:exact:v2:live-a-b8s57b:opencode:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | llm:exact:v2:live-b-b8s57b:opencode:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 hash same=true | PASS |
| KEY provider is in the storage key only | llm:exact:v2:live-a-b8s57b:opencode:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | llm:exact:v2:live-a-b8s57b:openai:11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 hash same=true | PASS |
| KEY object key order is canonical | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | 11ced62ae254174413923c04eae41d2beb169b1d1a6bae38906391952ebac093 | PASS |
| POLICY matrix makes no provider call | 0 | 0 | PASS |

## Microbenchmarks

The API key is read from OPENCODE_API_KEY in the gitignored .env and is never written to this report.
