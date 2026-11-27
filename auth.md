# Auth plan

Plan only. Pending tasks T14-T22 untouched. Implements the Token mode of T22.

Two lanes on one chat endpoint. Anonymous lane works like a test chat: pick a provider, send your own provider key, try it. Registered lane: register once with your provider key, get a gateway key, full caching plus your own usage numbers. This plan defines ports only; backends are implementation detail.

## 1. Architecture

```text
┌────────┐
│ Client │
└───┬────┘
    ↓
┌──────────────┐
│ lane pick    │  gateway key present: registered lane
│ preHandler   │  else provider key present: anonymous lane
│              │  else 401 with register hint
└───┬──────────┘
    ↓
┌──────────────────────┬──────────────────────┐
│ REGISTERED lane      │ ANONYMOUS lane       │
│ key bound to tenant  │ no gateway key       │
│ and one provider     │ provider key from    │
│ provider key from    │ request header       │
│ stored credential    │ cache BYPASS         │
│ full cache pipeline  │ global counters only │
└───┬──────────────────┴──────────┬───────────┘
    ↓                              ↓
┌─────────────────────────────────────────┐
│ validate, route by model, provider call │
│ reply with evidence headers             │
└─────────────────────────────────────────┘
```

Components:

| Part | File | Job |
|---|---|---|
| Config | `src/infrastructure/config.ts` | parse `GATEWAY_API_KEYS`, `CRED_ENC_KEY` |
| Ports | `src/auth/ApiKeyStore.ts`, `CredentialStore.ts` | key verify plus provider credential read and write |
| Guard | `src/auth/laneGuard.ts` | lane pick, attach `request.auth` or mark anonymous |
| Register | `src/api/routes/register.ts` | `POST /v1/register`, HTTP only |
| Usage | `src/api/routes/usage.ts` | `GET /v1/usage`, own numbers only |
| Wiring | `src/server.ts` | create stores, register guard and routes |

Config:

| Env | Default | Use |
|---|---|---|
| `GATEWAY_API_KEYS` | empty | dev seed, `tenant:provider:name:key` entries |
| `CRED_ENC_KEY` | empty | encrypts stored provider keys, required in production |
| `DATABASE_URL` | empty, existing | production store connection |

Storage (`db/migrations/002_api_keys.sql`):

```sql
CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL DEFAULT 'default',
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provider_credentials (
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  enc_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider)
);
```

Gateway keys: `lg_` plus 32B base64url. Only sha256 hex stored. Plaintext shown once at register. Provider keys stored encrypted, never returned.

Rules:

- Lane pick runs before validation, provider, cache. No lane means 401 with a register hint, no spend.
- Registered: serving provider must equal key provider, else 403. Full exact plus semantic cache. Tenant from the verified key. Header `x-tenant-id` always ignored.
- Anonymous: provider key header required, cache BYPASS, upstream uses the header key only, never server keys. Counts global counters only.
- No key material in logs, metrics, health, usage. `x-key-id` carries id and prefix only. `x-lane` header says `registered` or `anonymous`.
- Usage numbers are per tenant. A tenant sees only its own slice.

## 2. Endpoints

Chat headers: registered `Authorization: Bearer KEY` (alias `x-api-key`). Anonymous `x-provider-key: UPSTREAM_KEY`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/v1/chat/completions` | gateway key or provider key | model picks provider; anonymous bypasses cache |
| POST | `/v1/register` | open | body `name, provider, provider_key`; 201 returns gateway `key` once |
| GET | `/v1/usage` | gateway key | own tenant numbers only: requests, hits, misses, hit rate, avoided calls, avg latency |
| GET | `/health` | public | unchanged |
| GET | `/metrics` | public | global snapshot plus `auth_rejects_total` |

## 3. Tasks

## T1 - Migration and seed config

Status: completed

### What

Add `002_api_keys.sql` (section 1, both tables). Extend `loadConfig` with `GATEWAY_API_KEYS` seed and `CRED_ENC_KEY`. Missing enc key in production fails boot. Bad seed entry fails boot.

### Why

Keys and provider credentials need a home, dev needs a zero-setup path, and stored provider keys must never sit in plaintext.

### Endpoints

None. Internal only. No HTTP change.

Files: `src/infrastructure/config.ts`, `db/migrations/002_api_keys.sql`.

## T2 - Key and credential ports

Status: pending

### What

Define `ApiKeyStore` (`verify`, `create`, `list`, `revoke`, `rotate`) and `CredentialStore` (`save`, `get`, `remove`, encrypt on write, decrypt on read). Contract tests pin the semantics. Backend choice stays implementation detail.

### Why

HTTP and guard code depend on ports, not SQL. The plan locks behavior; the implementer picks storage.

### Endpoints

None. Internal only. No HTTP change.

Files: `src/auth/ApiKeyStore.ts`, `src/auth/CredentialStore.ts` plus contract tests.

## T3 - Lane guard

Status: pending

### What

New `laneGuard`: gateway key present goes registered (verify, attach `request.auth` with tenant and provider). Else provider key present goes anonymous (attach header key, no tenant). Else 401 with register hint. Error map: 401 missing everything or bad gateway key, 403 revoked or expired or provider mismatch, 503 store down.

### Why

One guard keeps lane logic and error vocabulary single and guarantees the pick runs before validation, provider, and cache.

### Endpoints

None new. Defines the lane contract the chat route reuses:

| Check | Result |
|---|---|
| no key of either kind | 401 `{ error: { code: "unauthorized", message: "register or send x-provider-key" } }` |
| bad gateway key | 401 `{ error: { code: "unauthorized" } }` |
| revoked, expired, provider mismatch | 403 `{ error: { code: "forbidden" } }` |
| store down | 503 `{ error: { code: "auth_unavailable" } }` |

Files: `src/auth/laneGuard.ts`.

## T4 - Chat with two lanes

Status: pending

### What

Register `laneGuard` on chat. Registered lane: resolve upstream key from stored credential, run the full cache pipeline, record per-tenant usage. Anonymous lane: resolve upstream key from the header only, bypass caches with `x-cache: BYPASS`. Reply carries `x-lane` plus `x-key-id` on the registered lane.

### Why

This opens the endpoint for try-out traffic without leaking server keys or cache entries, while registered users get the full savings pipeline and attributed numbers.

### Endpoints

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| POST | `/v1/chat/completions` | gateway key or `x-provider-key` | unchanged OpenAI subset body; model picks provider | 200 OpenAI shape plus `x-lane`, plus `x-key-id` and cache headers on registered | 401 no key or bad key; 403 revoked, expired, provider mismatch; then existing 400, 429, 502, 504 |

Files: `src/api/routes/chat.ts`, `src/server.ts`.

## T5 - Register and own usage

Status: pending

### What

`POST /v1/register` validates provider, stores the encrypted provider key, issues a gateway key, returns it once. `GET /v1/usage` returns the caller tenant slice only: requests, exact hits, semantic hits, misses, hit rate, avoided calls, avg latency. `metrics` gains `auth_rejects_total`.

### Why

Registration turns try-out users into settled users with one call. Own usage numbers let each user evaluate the model with caching, without seeing other tenants.

### Endpoints

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| POST | `/v1/register` | open | body `{ name, provider, provider_key }` | 201 `{ tenant_id, provider, key (once), key_prefix }` | 400 validation or unknown provider; 503 store down |
| GET | `/v1/usage` | gateway key | none | 200 `{ tenant_id, requests, exact_hits, semantic_hits, misses, hit_rate, provider_calls_avoided, avg_provider_ms }` | 401 bad key; 403 revoked or expired |

Files: `src/api/routes/register.ts`, `src/api/routes/usage.ts`, `src/observability/metrics.ts`, `src/server.ts`.
