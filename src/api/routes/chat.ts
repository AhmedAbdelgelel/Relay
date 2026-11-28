
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiKeyStore } from "../../auth/ApiKeyStore.js";
import type { CredentialStore } from "../../auth/CredentialStore.js";
import { createLaneGuard, laneProviderMismatch } from "../../auth/laneGuard.js";
import type { CachedChatResponse, CacheRepository } from "../../cache/CacheRepository.js";
import type { SemanticCacheStore } from "../../cache/SemanticCacheStore.js";
import { SingleFlight } from "../../cache/SingleFlight.js";
import { buildExactCacheKey } from "../../domain/normalize.js";
import { normalizeChatContent, StreamingResponseNormalizer } from "../../domain/responseNormalizer.js";
import type { ChatRequest, ChatResponse, TokenUsage } from "../../domain/types.js";
import { GatewayError } from "../../domain/types.js";
import { promptTextForEmbedding, type EmbeddingProvider } from "../../embeddings/EmbeddingProvider.js";
import type { GatewayConfig } from "../../infrastructure/config.js";
import { redactSecrets, toGatewayError } from "../../infrastructure/errors.js";
import { log } from "../../infrastructure/logger.js";
import { metrics } from "../../observability/metrics.js";
import { historyFingerprint, isReusableSemantic, systemFingerprint, POLICY_VERSION } from "../../policy/reuse.js";
import type { ProviderAdapter } from "../../providers/ProviderAdapter.js";
import { missingCapabilities } from "../../providers/capabilities.js";
import { providerForModel, providerRequiresKey, providerWithKey, routeProviderName } from "../../providers/factory.js";
import { buildChain, executeChain, shouldTripBreaker, TargetBreaker, backoffDelayMs, sleepAbortable, DEFAULT_FALLBACK_POLICY, type FallbackTarget } from "../../routing/fallback.js";

const StopSchema = z.union(
  [
    z.string().min(1).max(128),
    z.array(z.string().min(1).max(128)).min(1).max(4),
  ],
  { errorMap: () => ({ message: "stop must be a string or an array of 1-4 strings, each 1-128 characters" }) },
);

// Explicit supported request surface. Unknown fields are REJECTED (`.strict()`)
// instead of silently stripped: accepting `tools`/`n`/`presence_penalty`/... and
// then dropping them made the gateway execute a different request than the
// client asked for (and cache the wrong answer under the client's identity).
// Supported generation settings: model, messages, temperature, max_tokens,
// stream, top_p, stop.
const BodySchema = z
  .object({
    model: z.string().min(1, "model is required").max(256, "model must be at most 256 characters"),
    messages: z
      .array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string().min(1) }))
      .min(1, "messages must contain at least one message")
      .max(256, "messages may contain at most 256 messages"),
    temperature: z.number().min(0).max(2).default(1.0),
    max_tokens: z.number().int().positive().optional(),
    stream: z.boolean().default(false),
    top_p: z.number().min(0).max(1).optional(),
    stop: StopSchema.optional(),
  })
  .strict();

/** Turn Zod issues into one client-facing message; unknown keys are named. */
function validationMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      if (issue.code === "unrecognized_keys") {
        return issue.keys.map((key) => `${key}: unsupported field`).join("; ");
      }
      return `${issue.path.join(".")}: ${issue.message}`;
    })
    .join("; ");
}

export interface ChatRouteDeps {
  auth: {
    apiKeys: ApiKeyStore;
    credentials: CredentialStore;
  };
  semanticStore?: SemanticCacheStore;
  embedder?: EmbeddingProvider;
  providers?: Map<string, ProviderAdapter>;
  breaker?: TargetBreaker;
}

export function parseRetryAfter(message: string): string | undefined {
  const m = message.match(/retry\s*(?:in|after)?\s*:?\s*((?:\d+\.?\d*\s*h\s*)?(?:\d+\.?\d*\s*m(?!s)\s*)?(?:\d+\.?\d*\s*s)?)/i);
  if (m && m[1] && /[\dhms]/i.test(m[1]) && /\d/.test(m[1])) {
    const token = m[1].replace(/\s+/g, "");
    if (token) return token;
  }
  const delay = message.match(/retryDelay"?\s*:?\s*"?(\d+)\s*s/i);
  if (delay) return `${delay[1]}s`;
  return undefined;
}

function parseCacheControlHeader(raw: string | string[] | undefined): { skipRead: boolean; skipWrite: boolean } {
  const val = (Array.isArray(raw) ? raw[0] : raw ?? "").toLowerCase();
  if (!val) return { skipRead: false, skipWrite: false };
  const tokens = val.split(",").map((s) => s.trim());
  const skipWrite = tokens.includes("no-store");
  const skipRead = skipWrite || tokens.includes("no-cache");
  return { skipRead, skipWrite };
}

function parseCacheTtlHeader(raw: string | string[] | undefined): number | undefined {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return undefined;
  const n = Number(val.trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(86400, Math.max(1, Math.floor(n)));
}

function parseFallbackProvidersHeader(raw: string | string[] | undefined): string[] {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return [];
  return val
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== "");
}

export function registerChatRoutes(app: FastifyInstance, provider: ProviderAdapter, cfg: GatewayConfig, cache: CacheRepository | undefined, deps: ChatRouteDeps): void {
  const flight = new SingleFlight<ChatResponse>();
  const breaker = deps.breaker ?? new TargetBreaker();
  const laneGuard = createLaneGuard(app, deps.auth.apiKeys);

  // Fastify-level failures (malformed JSON, unsupported media type, ...) must
  // use the same error vocabulary as every other rejection: the OpenAI-style
  // `{error:{code,message,request_id}}` envelope plus the echoed request id.
  app.setErrorHandler((error, request, reply) => {
    if (reply.sent) return;
    const requestId = (request.headers["x-request-id"] as string) || randomUUID();
    const rawStatus = Number((error as { statusCode?: unknown }).statusCode);
    const status = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
    const code =
      status === 400
        ? "invalid_request"
        : status === 401
          ? "unauthorized"
          : status === 403
            ? "forbidden"
            : status === 404
              ? "not_found"
              : status === 413
                ? "payload_too_large"
                : status === 415
                  ? "unsupported_media_type"
                  : status === 429
                    ? "rate_limited"
                    : "internal_error";
    const message =
      status >= 500 ? "internal server error" : error instanceof Error ? error.message : String(error);
    log({ request_id: requestId, status, error_code: code });
    reply.header("x-request-id", requestId).status(status).send({ error: { code, message, request_id: requestId } });
  });

  app.get("/metrics", async () => metrics.snapshot());

  app.post("/v1/chat/completions", { preHandler: laneGuard }, async (request, reply) => {
    const start = Date.now();
    const requestId = (request.headers["x-request-id"] as string) || randomUUID();
    reply.header("x-request-id", requestId);

    const auth = request.auth!;

    const parsed = BodySchema.safeParse(request.body);
    if (!parsed.success) {
      const msg = validationMessage(parsed.error);
      log({ request_id: requestId, provider: provider.name, status: 400, error_code: "invalid_request" });
      return reply.status(400).send({ error: { code: "invalid_request", message: msg, request_id: requestId } });
    }
    const req: ChatRequest = {
      model: parsed.data.model,
      messages: parsed.data.messages,
      temperature: parsed.data.temperature,
      max_tokens: parsed.data.max_tokens,
      stream: parsed.data.stream,
    };
    if (parsed.data.top_p !== undefined) req.top_p = parsed.data.top_p;
    if (parsed.data.stop !== undefined) req.stop = parsed.data.stop;
    reply.header("x-lane", auth.lane);
    if (auth.lane === "registered") reply.header("x-key-id", auth.keyId);
    const registered = auth.lane === "registered";
    const tenant = registered ? auth.tenant : "";
    const active: ProviderAdapter = deps.providers ? providerForModel(req.model, deps.providers, provider) : provider;

    // Per-tenant provider connections (BYO key + URL, POST /v1/connections):
    // resolve the credential for the routed provider BEFORE the key-binding
    // check, so a connected provider is usable even when the operator never
    // configured it from env. Without a providers map the gateway is
    // single-provider: prefix routing does not apply and the base adapter's
    // name is the only possible target.
    const routedName = deps.providers ? routeProviderName(req.model) : null;
    const credentialName = routedName ?? active.name;
    let tenantKey: string | null = null;
    let tenantBaseUrl: string | null = null;
    if (registered) {
      const cred = await deps.auth.credentials.get(auth.tenant, credentialName);
      if (cred.status === "ok") {
        tenantKey = cred.providerKey;
        tenantBaseUrl = cred.baseUrl;
      } else if (cred.status === "unavailable") {
        log({ request_id: requestId, provider: credentialName, credential: "unavailable", error: cred.reason });
      }
    }
    // Known secret material that must never be echoed in client-facing error
    // messages: operator env keys, the tenant credential used for this request,
    // and the anonymous try-out key. (Logs never carry provider message bodies.)
    const errorSecrets = [
      cfg.geminiApiKey,
      cfg.openaiApiKey,
      cfg.anthropicApiKey,
      cfg.openRouterKey,
      cfg.openCodeApiKey ?? "",
      cfg.groqApiKey ?? "",
      tenantKey ?? "",
      auth.lane === "anonymous" ? auth.providerKey : "",
    ].filter((s) => typeof s === "string" && s.length >= 8);

    let serving: ProviderAdapter;
    if (registered) {
      serving = tenantKey !== null ? providerWithKey(credentialName, tenantKey, cfg, tenantBaseUrl) : active;
    } else if (cfg.allowTryoutServerKey && auth.providerKey === "tryout" && active.configured) {
      serving = active;
    } else {
      serving = providerWithKey(routedName ?? active.name, auth.providerKey, cfg);
    }

    // A routed upstream that needs a key but has none (tenant not connected,
    // env unset): fail with an actionable 401 instead of a mystery 403/502.
    // This precedes the binding check because connecting a key is the fix for
    // both errors — the 403 below only applies when a key does exist (env).
    if (providerRequiresKey(serving.name) && !serving.configured) {
      metrics.inc("auth_rejects_total");
      const message = registered
        ? `provider '${serving.name}' has no key for this tenant: connect your own key (POST /v1/connections with your gateway key) or have the gateway operator set its env key`
        : `provider '${serving.name}' has no key: send x-provider-key with your upstream key (anonymous try-out lane)`;
      log({ request_id: requestId, provider: serving.name, status: 401, error_code: "provider_key_missing" });
      return reply.status(401).send({ error: { code: "provider_key_missing", message, request_id: requestId } });
    }

    const mismatch = laneProviderMismatch(auth, serving.name, tenantKey !== null);
    if (mismatch) {
      metrics.inc("auth_rejects_total");
      log({ request_id: requestId, provider: serving.name, status: mismatch.status, error_code: mismatch.code });
      return reply.status(mismatch.status).send({ error: { code: mismatch.code, message: mismatch.message, request_id: requestId } });
    }

    const missing = missingCapabilities(req, serving.capabilities);
    if (missing.length > 0) {
      const msg = `provider '${serving.name}' does not support: ${missing.join(", ")}`;
      log({ request_id: requestId, provider: serving.name, status: 400, error_code: "unsupported_capability" });
      return reply.status(400).send({ error: { code: "unsupported_capability", message: msg, request_id: requestId } });
    }

    // The exact cache is TENANT-SCOPED: `tenant` is the authenticated tenant
    // ("" for the anonymous lane, which never caches). Never derive it from a
    // client header.
    const { key: cacheKey, hash: cacheHash } = buildExactCacheKey(serving.name, req, tenant);

    reply.header("x-cache-hash", cacheHash);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.upstreamTimeoutMs);
    reply.raw.on("close", () => {
      if (!reply.raw.writableEnded) ctrl.abort();
    });
    let hijacked = false;

    const cacheControl = parseCacheControlHeader(request.headers["x-cache-control"]);
    const ttlOverride = parseCacheTtlHeader(request.headers["x-cache-ttl"]);
    const effectiveCacheTtl = ttlOverride ?? cfg.cacheTtlSec;
    const effectiveSemanticTtl = ttlOverride ?? cfg.semanticTtlSec;
    const explicitFallbacks = parseFallbackProvidersHeader(request.headers["x-fallback-providers"]);
    const configuredFallbacks = explicitFallbacks.length > 0 ? explicitFallbacks : (cfg.fallbackProviders ?? []);

    try {
      // Provider-specific model ids must not fail over implicitly to an
      // unrelated vendor. However, when explicit fallback providers are
      // configured (FALLBACK_PROVIDERS or x-fallback-providers), we append
      // those healthy targets with automatic model remapping to each target's
      // valid default model so an upstream outage never stalls a session.
      const chain: FallbackTarget[] =
        registered && routedName === null ? buildChain(serving, deps.providers) : buildChain(serving);
      if (registered && deps.providers && configuredFallbacks.length > 0) {
        for (const fbName of configuredFallbacks) {
          if (fbName === serving.name || chain.some((t) => t.name === fbName)) continue;
          const fbAdapter = deps.providers.get(fbName);
          if (!fbAdapter) continue;
          chain.push({
            name: fbName,
            adapter: fbAdapter,
            fallbackModel: fbAdapter.defaultModel,
          });
        }
      }
      const primary = chain[0]!.adapter;

      if (!req.stream) {
        metrics.inc("requests_total");
        if (registered) metrics.observeTenantRequest(tenant);
        const useCache = registered && cfg.cacheEnabled && cache !== undefined && !cacheControl.skipWrite;
        const canReadCache = registered && cfg.cacheEnabled && cache !== undefined && !cacheControl.skipRead;
        if (registered && cacheControl.skipRead) {
          metrics.inc("exact_cache_bypasses");
        }
        if (canReadCache) {
          for (const lt of chain) {
            if (!breaker.canUse(lt.name)) continue;
            const lookupKey = lt.adapter === primary ? cacheKey : buildExactCacheKey(lt.adapter.name, req, tenant).key;
            const t0 = performance.now();
            try {
              const raw = await cache!.get(lookupKey);
              metrics.observeCacheLookup(performance.now() - t0);
              if (raw === null) continue;
              try {
                const cached = JSON.parse(raw) as CachedChatResponse;
                if (typeof cached.content !== "string" || typeof cached.model !== "string" || cached.content.trim() === "") throw new Error("bad shape");
                const latency = Date.now() - start;
                metrics.inc("exact_hits");
                metrics.observeTenantExactHit(tenant);
                metrics.observeTenantLatency(tenant, latency);
                if (cached.usage) {
                  metrics.observeTokens(cached.usage.prompt_tokens, cached.usage.completion_tokens);
                  metrics.observeSaved(cached.usage.prompt_tokens, cached.usage.completion_tokens, cfg.savedUsdPer1kTokens);
                }
                const servingName = lt.adapter.name;
                reply.header("x-provider", servingName);
                reply.header("x-latency-ms", String(latency));
                reply.header("x-cache", "HIT");
                reply.header("x-cache-layer", "l1-exact");
                if (lt.adapter !== primary) {
                  reply.header("x-fallback", "true");
                  reply.header("x-fallback-from", primary.name);
                  if (cached.model !== req.model) reply.header("x-fallback-model", cached.model);
                }
                reply.header("x-coalesced", "false");
                log({ request_id: requestId, provider: servingName, status: 200, latency_ms: latency, stream: false, cache: "hit" });
                return reply.send({
                  id: `cached-${Date.now()}`,
                  model: cached.model,
                  choices: [
                    {
                      message: {
                        role: "assistant",
                        content: cached.content,
                        ...(cached.reasoning ? { reasoning_content: cached.reasoning } : {}),
                      },
                      finish_reason: "stop",
                    },
                  ],
                  usage: cached.usage,
                });
              } catch {
                await cache!.del(lookupKey).catch(() => undefined);
                log({ request_id: requestId, provider: lt.adapter.name, cache: "malformed-evict" });
                continue;
              }
            } catch (err) {
              metrics.observeCacheLookup(performance.now() - t0);
              metrics.inc("cache_lookup_failed");
              log({ request_id: requestId, provider: lt.adapter.name, cache: "lookup-failed-miss", error: (err as Error)?.message ?? String(err) });
              break;
            }
          }
          metrics.inc("exact_misses");
        }
        // Semantic reuse policy for newly supported generation settings:
        // SemanticEntry/the vector store record temperature/max_tokens/system
        // fingerprint but NOT top_p/stop. Reusing a row for a request that sets
        // those could return output sampled under different settings, so such
        // requests skip BOTH semantic lookup and admission (no embedding cost,
        // no store writes). Exact caching still covers them — its canonical
        // identity includes top_p/stop. See src/policy/reuse.ts (same guard).
        const semanticEligible = req.top_p === undefined && req.stop === undefined;
        const useSemanticWrite =
          registered && cfg.semanticEnabled && deps.semanticStore !== undefined && deps.embedder !== undefined && semanticEligible && !cacheControl.skipWrite;
        const canReadSemantic = useSemanticWrite && !cacheControl.skipRead;

        let queryEmbedding: number[] | undefined;
        let queryText = "";
        let semanticGuardReason: string | null = null;
        if (canReadSemantic) {
          try {
            queryText = promptTextForEmbedding(req);
            queryEmbedding = await deps.embedder!.embed(queryText, ctrl.signal);
            // Over-fetch candidates slightly so lexical/temperature/history guards
            // failing on the first few vector neighbors do not shadow a valid match.
            const candidateLimit = Math.min(20, Math.max(cfg.semanticTopK, cfg.semanticTopK * 4));
            const candidates = await deps.semanticStore!.findSimilar(
              queryEmbedding,
              { tenant, provider: serving.name, model: req.model },
              { threshold: cfg.semanticThreshold, topK: candidateLimit },
            );
            for (const hit of candidates) {
              const decision = isReusableSemantic(req, hit, {
                provider: serving.name,
                threshold: cfg.semanticThreshold,
                tenant,
                lexicalGuard: cfg.semanticLexicalGuard !== false,
              });
              if (!decision.reusable) {
                if (semanticGuardReason === null) semanticGuardReason = decision.reason;
                metrics.observeSemanticGuardReject(decision.reason);
                continue;
              }
              const latency = Date.now() - start;
              metrics.inc("semantic_hits");
              metrics.observeTenantSemanticHit(tenant);
              metrics.observeTenantLatency(tenant, latency);
              metrics.observeSemanticScore(hit.similarity);
              if (hit.usage) {
                metrics.observeTokens(hit.usage.prompt_tokens, hit.usage.completion_tokens);
                metrics.observeSaved(hit.usage.prompt_tokens, hit.usage.completion_tokens, cfg.savedUsdPer1kTokens);
              }
              // Analytics only: never put a vector-store write on the reply path.
              // A failed hit-count write must not turn a safe semantic HIT into a miss.
              void deps.semanticStore!.recordHit(hit.id).catch(() => undefined);
              reply.header("x-provider", serving.name);
              reply.header("x-latency-ms", String(latency));
              reply.header("x-cache", "SEMANTIC_HIT");
              reply.header("x-cache-layer", "l2-semantic");
              reply.header("x-semantic-similarity", hit.similarity.toFixed(4));
              reply.header("x-coalesced", "false");
              log({ request_id: requestId, provider: serving.name, status: 200, latency_ms: latency, stream: false, cache: "semantic-hit", similarity: hit.similarity });
              return reply.send({
                id: `semcached-${Date.now()}`,
                model: req.model,
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: hit.content,
                      ...(hit.reasoning ? { reasoning_content: hit.reasoning } : {}),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: hit.usage,
              });
            }
            metrics.inc("semantic_misses");
          } catch (err) {
            metrics.inc("semantic_errors");
            log({ request_id: requestId, provider: serving.name, cache: "semantic-failed-miss", error: (err as Error)?.message ?? String(err) });
            queryEmbedding = undefined;
          }
        }
        const flightKey = registered
          ? cacheKey
          : `${cacheKey}#anon#${createHash("sha256").update(auth.providerKey).digest("hex").slice(0, 16)}`;
        const wasCoalesced = flight.has(flightKey);
        let servingName = serving.name;
        let didFallback = false;
        let fallbackModel: string | undefined;
        const shared = flight.run(flightKey, async () => {
          metrics.inc("provider_requests");
          const pt0 = Date.now();
          const upstream = new AbortController();
          const upstreamTimer = setTimeout(() => upstream.abort(), cfg.upstreamTimeoutMs);
          try {
            const chained = await executeChain(chain, {
              breaker,
              signal: upstream.signal,
              onFallback: () => metrics.inc("fallback_count"),
              onBreakerOpen: () => metrics.inc("breaker_open"),
              onBreakerClose: () => metrics.inc("breaker_open", -1),
              call: (t, signal, isFallback) => {
                const targetModel =
                  isFallback && t.adapter.name !== primary.name
                    ? (t.fallbackModel ?? t.adapter.defaultModel ?? req.model)
                    : req.model;
                const callReq = targetModel === req.model ? req : { ...req, model: targetModel };
                return t.adapter.chat(callReq, signal ?? upstream.signal);
              },
            });
            const serving = chained.serving.adapter;
            servingName = serving.name;
            didFallback = chained.fallback;
            if (didFallback) {
              fallbackModel = chained.result.model || chained.serving.fallbackModel || serving.defaultModel;
            }
            const raw = chained.result;
            metrics.observeProviderLatency(Date.now() - pt0);
            // Content is markdown-normalized for stable display/caching; the
            // reasoning trace is process evidence, so it is preserved verbatim
            // (trimmed only) and the UI can show how the answer was reached.
            const out: ChatResponse = {
              ...raw,
              content: normalizeChatContent(raw.content),
              ...(typeof raw.reasoning === "string" && raw.reasoning.trim() !== ""
                ? { reasoning: raw.reasoning.trim() }
                : {}),
            };
            const writeKey = chained.fallback ? buildExactCacheKey(serving.name, req, tenant).key : cacheKey;
            if (useCache && out.content.trim() !== "") {
              const payload: CachedChatResponse = {
                content: out.content,
                model: out.model,
                ...(out.reasoning ? { reasoning: out.reasoning } : {}),
                usage: out.usage,
                cachedAt: new Date().toISOString(),
              };
              await cache!.set(writeKey, JSON.stringify(payload), effectiveCacheTtl).catch((err: unknown) => {
                metrics.inc("cache_write_failed");
                log({ request_id: requestId, provider: serving.name, cache: "write-failed", error: (err as Error)?.message ?? String(err) });
              });
            }
            if (useSemanticWrite && typeof out.content === "string" && out.content.trim() !== "") {
              try {
                let embedding = queryEmbedding;
                if (!embedding) {
                  const text = queryText || promptTextForEmbedding(req);
                  embedding = await deps.embedder!.embed(text, upstream.signal);
                }
                await deps.semanticStore!.save({
                  tenant,
                  provider: servingName,
                  model: req.model,
                  promptHash: cacheHash,
                  promptText: queryText || promptTextForEmbedding(req),
                  temperature: req.temperature ?? 1.0,
                  maxTokens: req.max_tokens ?? undefined,
                  embedding,
                  content: out.content,
                  ...(out.reasoning ? { reasoning: out.reasoning } : {}),
                  usage: out.usage,
                  ttlSeconds: effectiveSemanticTtl,
                  systemFingerprint: systemFingerprint(req),
                  historyFingerprint: historyFingerprint(req),
                  policyVersion: POLICY_VERSION,
                });
              } catch (err) {
                metrics.inc("semantic_errors");
                log({ request_id: requestId, provider: servingName, cache: "semantic-save-failed", error: (err as Error)?.message ?? String(err) });
              }
            }
            return out;
          } catch (err) {
            metrics.inc("provider_errors");
            throw err;
          } finally {
            clearTimeout(upstreamTimer);
          }
        });
        if (wasCoalesced) {
          metrics.inc("singleflight_coalesced");
          if (registered) metrics.observeTenantCoalesced(tenant);
        } else metrics.inc("singleflight_leaders");
        const out = await awaitShared(shared, ctrl.signal);
        const latency = Date.now() - start;
        reply.header("x-provider", servingName);
        reply.header("x-latency-ms", String(latency));
        reply.header("x-cache", registered ? (useCache ? "MISS" : "DISABLED") : "BYPASS");
        reply.header("x-cache-layer", "none");
        if (semanticGuardReason) reply.header("x-cache-guard", semanticGuardReason);
        reply.header("x-coalesced", wasCoalesced ? "true" : "false");
        if (didFallback) {
          reply.header("x-fallback", "true");
          reply.header("x-fallback-from", primary.name);
          if (fallbackModel) reply.header("x-fallback-model", fallbackModel);
        }
        if (out.usage) metrics.observeTokens(out.usage.prompt_tokens, out.usage.completion_tokens);
        if (registered) metrics.observeTenantLatency(tenant, latency);
        log({ request_id: requestId, provider: servingName, status: 200, latency_ms: latency, stream: false, cache: !registered ? "bypass" : useCache ? "miss" : "disabled", coalesced: wasCoalesced });
        return reply.send({
          id: out.id,
          model: out.model,
          choices: [
            {
              message: {
                role: "assistant",
                content: out.content,
                ...(out.reasoning ? { reasoning_content: out.reasoning } : {}),
              },
              finish_reason: "stop",
            },
          ],
          usage: out.usage,
        });
      }

      metrics.inc("requests_total");
      if (registered) metrics.observeTenantRequest(tenant);
      // Streams bypass the cache but still reach a provider (or a breaker):
      // count them in provider_requests like the non-stream flight does, so
      // /metrics does not silently under-count streaming traffic.
      metrics.inc("provider_requests");
      hijacked = true;
      reply.hijack();
      const streamId = `chatcmpl-${Date.now()}`;
      const baseHeaders: Record<string, string> = {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        // Hijacked responses bypass Fastify's reply headers, so the CORS hook
        // in playground.ts does not reach them. Without these a browser using a
        // custom (cross-origin) Gateway URL cannot read a streamed reply at all.
        "access-control-allow-origin": "*",
        "access-control-expose-headers":
          "x-request-id, x-provider, x-cache, x-cache-layer, x-cache-guard, x-cache-hash, x-latency-ms, x-coalesced, x-semantic-similarity, x-lane, x-key-id, x-fallback, x-fallback-from, x-fallback-model",
        "x-request-id": requestId,
        "x-provider": serving.name,
        "x-cache": "BYPASS",
        "x-cache-layer": "none",
        "x-cache-hash": cacheHash, // D3: the key this stream bypassed
        "x-lane": auth.lane, // T26: reply evidence survives the hijack
      };
      if (registered) baseHeaders["x-key-id"] = auth.keyId;
      const alive = (): boolean => !reply.raw.destroyed && !reply.raw.writableEnded;
      const safeWrite = (frame: string): void => {
        try {
          if (alive()) reply.raw.write(frame);
        } catch { /* client went away mid-stream */ }
      };
      const writeHead = (): number => {
        const ttft = Date.now() - start;
        try {
          if (alive()) reply.raw.writeHead(200, { ...baseHeaders, "x-latency-ms": String(ttft) });
        } catch { /* socket died between the check and the write */ }
        return ttft;
      };

      let headWritten = false;
      let ttftMs = 0;
      let usage: TokenUsage | undefined;
      const normalizer = new StreamingResponseNormalizer();
      let servingName = serving.name;
      let streamError: unknown;
      let attempted = false;
      let movedOn = false;
      for (const t of chain) {
        if (!breaker.canUse(t.name)) continue;
        attempted = true;
        const isFallbackTarget = t.adapter !== primary;
        const targetModel =
          isFallbackTarget && t.adapter.name !== primary.name
            ? (t.fallbackModel ?? t.adapter.defaultModel ?? req.model)
            : req.model;
        const streamReq = targetModel === req.model ? req : { ...req, model: targetModel };
        if (isFallbackTarget && !headWritten && !movedOn) {
          movedOn = true;
          servingName = t.adapter.name;
          baseHeaders["x-provider"] = t.adapter.name;
          baseHeaders["x-fallback"] = "true";
          baseHeaders["x-fallback-from"] = primary.name;
          if (targetModel !== req.model) baseHeaders["x-fallback-model"] = targetModel;
          metrics.inc("fallback_count");
        }
        let targetServed = false;
        for (let attempt = 0; ; attempt++) {
          try {
            for await (const chunk of t.adapter.chatStream(streamReq, ctrl.signal)) {
              if (ctrl.signal.aborted) break;
              if (!headWritten) {
                ttftMs = writeHead();
                headWritten = true;
              }
              if (chunk.usage) usage = chunk.usage;
              // Reasoning streams raw and ahead of (or interleaved with) the
              // answer, so the client can show the process as it happens. It is
              // never markdown-normalized — only the answer content is.
              if (chunk.reasoningDelta) {
                safeWrite(
                  `data: ${JSON.stringify({ id: streamId, model: streamReq.model, choices: [{ delta: { reasoning_content: chunk.reasoningDelta } }] })}\n\n`,
                );
              }
              if (chunk.delta) {
                const clean = normalizer.push(chunk.delta);
                if (clean) {
                  safeWrite(`data: ${JSON.stringify({ id: streamId, model: streamReq.model, choices: [{ delta: { content: clean } }] })}\n\n`);
                }
              }
            }
            if (breaker.recordSuccess(t.name)) metrics.inc("breaker_open", -1);
            streamError = undefined;
            targetServed = true;
            break;
          } catch (err) {
            if (headWritten) {
              if (breaker.recordFailure(t.name)) metrics.inc("breaker_open");
              throw err;
            }
            if (ctrl.signal.aborted) throw err;
            const gw = err instanceof GatewayError ? err : toGatewayError(t.adapter.name, err);
            if (!gw.retryable || attempt >= DEFAULT_FALLBACK_POLICY.maxRetries) {
              if (shouldTripBreaker(gw) && breaker.recordFailure(t.name)) metrics.inc("breaker_open");
              streamError = err;
              break;
            }
            const retryWait =
              gw.retryAfterMs !== undefined
                ? Math.min(5000, Math.max(50, gw.retryAfterMs))
                : backoffDelayMs(attempt, DEFAULT_FALLBACK_POLICY.baseDelayMs);
            await sleepAbortable(retryWait, ctrl.signal);
          }
        }
        if (targetServed) break;
      }
      if (!headWritten) {
        if (streamError !== undefined || !attempted) {
          throw streamError ?? new GatewayError(502, "provider_error", "all targets unavailable (breakers open).", false);
        }
        ttftMs = writeHead();
        headWritten = true;
      }
      const tail = normalizer.flush();
      if (tail) {
        safeWrite(`data: ${JSON.stringify({ id: streamId, model: req.model, choices: [{ delta: { content: tail } }] })}\n\n`);
      }
      if (usage) {
        metrics.observeTokens(usage.prompt_tokens, usage.completion_tokens);
        safeWrite(`data: ${JSON.stringify({ id: streamId, model: req.model, choices: [], usage })}\n\n`);
      }
      safeWrite("data: [DONE]\n\n");
      try {
        if (headWritten && !reply.raw.writableEnded) reply.raw.end();
      } catch { /* already closed */ }
      log({
        request_id: requestId,
        provider: servingName,
        status: 200,
        latency_ms: Date.now() - start,
        ttft_ms: ttftMs,
        stream: true,
        cache: "bypass",
        usage: usage ? "reported" : "absent",
      });
      if (registered) metrics.observeTenantLatency(tenant, Date.now() - start);
      return;
    } catch (err) {
      const gw = err instanceof GatewayError ? err : toGatewayError(serving.name, err);
      const safeMessage = redactSecrets(gw.message, errorSecrets);
      if (gw.status === 504) metrics.inc("provider_timeouts");
      if (req.stream) metrics.inc("provider_errors");
      log({ request_id: requestId, provider: serving.name, status: gw.status, latency_ms: Date.now() - start, stream: req.stream, error_code: gw.code });
      if (reply.raw.headersSent) {
        try { reply.raw.end(); } catch { /* already closed */ }
        return reply;
      }
      if (hijacked) {
        const retryAfter = gw.status === 429 ? parseRetryAfter(gw.message) : undefined;
        const body = JSON.stringify({ error: { code: gw.code, message: safeMessage, request_id: requestId, ...(retryAfter ? { retry_after: retryAfter } : {}) } });
        try {
          if (!reply.raw.destroyed) {
            const errHeaders: Record<string, string> = {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(Buffer.byteLength(body)),
              "access-control-allow-origin": "*",
              "access-control-expose-headers":
                "x-request-id, x-provider, x-cache, x-cache-layer, x-cache-guard, x-cache-hash, x-latency-ms, x-coalesced, x-semantic-similarity, x-lane, x-key-id, x-fallback, x-fallback-from, x-fallback-model",
              "x-request-id": requestId,
              "x-provider": serving.name,
              "x-cache": "BYPASS",
              "x-cache-layer": "none",
              "x-cache-hash": cacheHash,
              "x-lane": auth.lane, // T26: pre-first-token failures still carry lane evidence
            };
            if (registered) errHeaders["x-key-id"] = auth.keyId;
            reply.raw.writeHead(gw.status, errHeaders);
            reply.raw.end(body);
          }
        } catch { /* socket already gone */ }
        return reply;
      }
      const retryAfter = gw.status === 429 ? parseRetryAfter(gw.message) : undefined;
      return reply.status(gw.status).send({ error: { code: gw.code, message: safeMessage, request_id: requestId, ...(retryAfter ? { retry_after: retryAfter } : {}) } });
    } finally {
      clearTimeout(timer);
    }
  });

  app.get("/health", async () => {
    const storeStats = deps.semanticStore?.stats?.();
    const providerNames = deps.providers ? deps.providers.keys() : [provider.name];
    return {
      ok: true,
      provider: provider.name,
      cache: cache?.name ?? "none",
      semantic: deps.semanticStore?.name ?? "none",
      embedder: deps.embedder?.name ?? "none",
      breakers: breaker.snapshot(providerNames),
      ...(storeStats ? { semanticStoreEntries: storeStats.entries, semanticStoreBuckets: storeStats.buckets } : {}),
      config: {
        cacheEnabled: cfg.cacheEnabled,
        cacheTtlSec: cfg.cacheTtlSec,
        semanticEnabled: cfg.semanticEnabled,
        semanticThreshold: cfg.semanticThreshold,
        semanticTopK: cfg.semanticTopK,
        semanticTtlSec: cfg.semanticTtlSec,
        semanticLexicalGuard: cfg.semanticLexicalGuard !== false,
        embeddingCacheEntries: cfg.embeddingCacheEntries ?? 512,
        upstreamTimeoutMs: cfg.upstreamTimeoutMs,
        allowPrivateProviderUrls: cfg.allowPrivateProviderUrls === true,
        fallbackProviders: cfg.fallbackProviders ?? [],
      },
    };
  });
}

function awaitShared<T>(shared: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      new GatewayError(504, "gateway_timeout", "request aborted.", true),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(new GatewayError(504, "gateway_timeout", "request aborted.", true));
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

