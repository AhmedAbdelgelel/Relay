// scripts/bench/live-sessions.ts — `npm run bench:live-sessions`
//
// Live benchmark across every responsive free model on Groq and OpenCode Zen
// running real Short, Mid, and Long coding sessions through Relay's Fastify
// HTTP pipeline (L1 exact cache, L2 ONNX semantic cache + lexical/history
// guards, single-flight coalescing, mid-session provider switching, and
// simulated outage failover with model remapping).
//
// Reads keys from env (.env loaded automatically if present; GROQ_API_KEY can
// be passed in memory). Writes sanitized results to:
//   - evaluation/live-free-models-sessions.json
//   - evaluation/live-free-models-sessions.md

import "dotenv/config";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { registerChatRoutes } from "../../src/api/routes/chat.js";
import { registerProviderRoutes } from "../../src/api/routes/providers.js";
import { CredentialCipher } from "../../src/auth/credentialCipher.js";
import { InMemoryApiKeyStore } from "../../src/auth/InMemoryApiKeyStore.js";
import { InMemoryCredentialStore } from "../../src/auth/InMemoryCredentialStore.js";
import { InMemoryCache } from "../../src/cache/InMemoryCache.js";
import { InMemoryVectorStore } from "../../src/cache/InMemoryVectorStore.js";
import type { ChatMessage, ChatRequest, ChatResponse } from "../../src/domain/types.js";
import { CachedEmbedding } from "../../src/embeddings/CachedEmbedding.js";
import { DEFAULT_LOCAL_MODEL, LocalEmbedding } from "../../src/embeddings/LocalEmbedding.js";
import type { GatewayConfig } from "../../src/infrastructure/config.js";
import { providerHttpError, redactSecrets } from "../../src/infrastructure/errors.js";
import { metrics } from "../../src/observability/metrics.js";
import { OpenAICompatibleProvider } from "../../src/providers/OpenAICompatibleProvider.js";
import type { ProviderAdapter, ProviderCapabilities, StreamChunk } from "../../src/providers/ProviderAdapter.js";
import { GROQ_FREE_MODELS, OPENCODE_ZEN_FREE_MODELS, routeProviderName } from "../../src/providers/factory.js";
import { DEFAULT_FALLBACK_POLICY, TargetBreaker } from "../../src/routing/fallback.js";

const KEY = "lg_live_sessions_bench_0001";
const KEY_FAILOVER = "lg_live_sessions_failover_0002";
const TENANT = "bench-live-sessions";
const GROQ_BASE_URL = process.env["GROQ_BASE_URL"] || "https://api.groq.com/openai/v1";
const ZEN_BASE_URL = process.env["OPENCODE_ZEN_BASE_URL"] || "https://opencode.ai/zen/v1";
const SEMANTIC_THRESHOLD = 0.90;

interface DiscoveredModel {
  provider: "groq" | "opencode";
  model: string;
  contextWindow: number;
}

interface HttpCallResult {
  status: number;
  latencyMs: number;
  cache: string | null;
  cacheLayer: string | null;
  cacheGuard: string | null;
  similarity: string | null;
  coalesced: boolean;
  provider: string | null;
  fallback: boolean;
  fallbackFrom: string | null;
  fallbackModel: string | null;
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
  error?: string;
}

interface ProbeSummary {
  provider: "groq" | "opencode";
  model: string;
  contextWindow: number;
  status: "ready" | "unavailable";
  probeLatencyMs: number;
  reason?: string;
}

interface ShortBench {
  coldMs: number;
  exactHitMs: number;
  exactHitCache: string | null;
  semanticProbeMs: number;
  semanticProbeCache: string | null;
  semanticSimilarity: number | null;
  guardMissCache: string | null;
  guardReason: string | null;
  coalescedCount: number;
  coalescedWallMs: number;
}

interface MidBench {
  turns: number;
  turnLatenciesMs: number[];
  exactHitMs: number;
  exactHitCache: string | null;
  sameHistorySemanticCache: string | null;
  sameHistorySemanticMs: number;
  diffHistoryCache: string | null;
  diffHistoryGuardReason: string | null;
  switchedToProvider: string | null;
  switchedToModel: string | null;
  switchStatus: number | null;
  switchLatencyMs: number | null;
}

interface LongBench {
  turns: number;
  payloadBytes: number;
  coldMissMs: number;
  exactHitP50Ms: number;
  exactHitP95Ms: number;
  speedupVsCold: number;
  boundedSemanticMs: number;
  boundedSemanticCache: string | null;
  failoverStatus: number | null;
  failoverFrom: string | null;
  failoverTo: string | null;
  failoverModel: string | null;
  failoverMs: number | null;
}

interface ModelSessionReport {
  provider: "groq" | "opencode";
  model: string;
  contextWindow: number;
  short?: ShortBench;
  mid?: MidBench;
  long?: LongBench;
  warnings: string[];
}

class FailingMockProvider implements ProviderAdapter {
  readonly name = "failing-mock";
  readonly configured = true;
  readonly defaultModel = "failing-mock-v1";
  readonly capabilities: ProviderCapabilities = {
    chat: true,
    streaming: false,
    tools: false,
    json: false,
    systemMessages: true,
    maxTokens: true,
  };
  async chat(_req: ChatRequest, _signal: AbortSignal): Promise<ChatResponse> {
    throw providerHttpError(this.name, 503, "simulated upstream 503 outage", "5");
  }
  async *chatStream(_req: ChatRequest, _signal: AbortSignal): AsyncIterable<StreamChunk> {
    throw providerHttpError(this.name, 503, "simulated upstream 503 outage", "5");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(2));
}

function round1(n: number): number {
  return Number(n.toFixed(1));
}

function sanitizeText(raw: string, secrets: string[]): string {
  return redactSecrets(raw, secrets);
}

function routedModelId(provider: "groq" | "opencode", model: string): string {
  if (provider === "groq" && routeProviderName(model) !== "groq") {
    return `groq/${model}`;
  }
  return model;
}

async function discoverModels(groqKey: string, opencodeKey: string, secrets: string[]): Promise<DiscoveredModel[]> {
  const discovered: DiscoveredModel[] = [];

  if (groqKey) {
    const groqKnown = new Map<string, number>([
      ["openai/gpt-oss-120b", 131072],
      ["openai/gpt-oss-20b", 131072],
      ["qwen/qwen3.8-27b", 131072],
      ["allam-2-7b", 4096],
    ]);
    try {
      const res = await fetch(`${GROQ_BASE_URL.replace(/\/$/, "")}/models`, {
        headers: { Authorization: `Bearer ${groqKey}` },
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{ id?: string; context_window?: number }>;
        };
        const rows = json.data ?? [];
        const allowed = new Set<string>(GROQ_FREE_MODELS);
        for (const r of rows) {
          const id = typeof r.id === "string" ? r.id : "";
          if (!id) continue;
          if (/whisper|guard|orpheus|tts|stt|compound/i.test(id)) continue;
          if (allowed.has(id) || groqKnown.has(id) || (typeof r.context_window === "number" && r.context_window >= 4096)) {
            discovered.push({
              provider: "groq",
              model: id,
              contextWindow: typeof r.context_window === "number" ? r.context_window : (groqKnown.get(id) ?? 32768),
            });
          }
        }
      }
    } catch (err) {
      console.warn("[discover] groq /models fetch failed:", sanitizeText((err as Error).message, secrets));
    }
    if (!discovered.some((d) => d.provider === "groq")) {
      for (const id of GROQ_FREE_MODELS) {
        discovered.push({ provider: "groq", model: id, contextWindow: groqKnown.get(id) ?? 32768 });
      }
    }
  }

  try {
    const headers: Record<string, string> = { "User-Agent": "relay-gateway/0.1" };
    if (opencodeKey) headers["Authorization"] = `Bearer ${opencodeKey}`;
    const res = await fetch(`${ZEN_BASE_URL.replace(/\/$/, "")}/models`, {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    const zenSet = new Set<string>(OPENCODE_ZEN_FREE_MODELS);
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      for (const r of json.data ?? []) {
        const id = typeof r.id === "string" ? r.id : "";
        if (!id) continue;
        if (zenSet.has(id) || id.endsWith("-free") || id === "big-pickle") {
          zenSet.add(id);
        }
      }
    }
    for (const id of zenSet) {
      discovered.push({ provider: "opencode", model: id, contextWindow: 65536 });
    }
  } catch (err) {
    console.warn("[discover] opencode zen /models fetch failed:", sanitizeText((err as Error).message, secrets));
    for (const id of OPENCODE_ZEN_FREE_MODELS) {
      discovered.push({ provider: "opencode", model: id, contextWindow: 65536 });
    }
  }

  const seen = new Set<string>();
  return discovered.filter((d) => {
    const k = `${d.provider}:${d.model}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function makeConfig(groqKey: string, opencodeKey: string, defaultProvider: GatewayConfig["provider"]): GatewayConfig {
  return {
    port: 0,
    provider: defaultProvider,
    upstreamTimeoutMs: 20000,
    geminiApiKey: "",
    geminiModel: "gemini-3.6-flash",
    geminiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    ollamaBaseUrl: "http://127.0.0.1:11434/v1",
    ollamaModel: "llama3.1:8b",
    openaiApiKey: "",
    openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-4o-mini",
    anthropicApiKey: "",
    anthropicBaseUrl: "https://api.anthropic.com",
    anthropicModel: "claude-sonnet-4-20250514",
    openRouterKey: "",
    openRouterBaseUrl: "https://openrouter.ai/api/v1",
    openRouterModel: "meta-llama/llama-3.3-70b-instruct:free",
    openCodeApiKey: opencodeKey || "public",
    openCodeBaseUrl: ZEN_BASE_URL,
    openCodeZenBaseUrl: ZEN_BASE_URL,
    openCodeModel: "big-pickle",
    groqApiKey: groqKey,
    groqBaseUrl: GROQ_BASE_URL,
    groqModel: "openai/gpt-oss-120b",
    fallbackProviders: [],
    redisUrl: "",
    cacheTtlSec: 3600,
    cacheEnabled: true,
    embeddingProvider: "local",
    embeddingModel: DEFAULT_LOCAL_MODEL,
    semanticEnabled: true,
    semanticThreshold: SEMANTIC_THRESHOLD,
    semanticTopK: 3,
    semanticTtlSec: 3600,
    semanticStore: "memory",
    semanticLexicalGuard: true,
    databaseUrl: "",
    gatewayApiKeys: [],
    credEncKey: "",
    savedUsdPer1kTokens: 0.002,
  };
}

async function callGateway(
  url: string,
  bearerKey: string,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
  secrets: string[] = [],
  retries = 1,
): Promise<HttpCallResult> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const t0 = performance.now();
    let res: Response;
    let rawText = "";
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearerKey}`,
          "content-type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(22000),
      });
      rawText = await res.text();
    } catch (err) {
      const latencyMs = performance.now() - t0;
      if (attempt < retries) {
        await sleep(1000);
        continue;
      }
      return {
        status: 504,
        latencyMs: round1(latencyMs),
        cache: null,
        cacheLayer: null,
        cacheGuard: null,
        similarity: null,
        coalesced: false,
        provider: null,
        fallback: false,
        fallbackFrom: null,
        fallbackModel: null,
        content: "",
        error: sanitizeText((err as Error)?.message || "request timeout", secrets),
      };
    }
    const latencyMs = performance.now() - t0;
    let parsed: {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
      usage?: { prompt_tokens: number; completion_tokens: number };
      error?: { message?: string };
    } = {};
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      // ignore non-json
    }

    if ((res.status === 429 || res.status === 503) && attempt < retries) {
      const retryHeader = res.headers.get("retry-after");
      const retrySec = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : 0;
      const waitMs = Math.min(5000, Math.max(1500, retrySec * 1000));
      await sleep(waitMs);
      continue;
    }

    const msg = parsed.choices?.[0]?.message;
    const content = (msg?.content || msg?.reasoning_content || "").trim();
    return {
      status: res.status,
      latencyMs: round1(latencyMs),
      cache: res.headers.get("x-cache"),
      cacheLayer: res.headers.get("x-cache-layer"),
      cacheGuard: res.headers.get("x-cache-guard"),
      similarity: res.headers.get("x-semantic-similarity"),
      coalesced: res.headers.get("x-coalesced") === "true",
      provider: res.headers.get("x-provider"),
      fallback: res.headers.get("x-fallback") === "true",
      fallbackFrom: res.headers.get("x-fallback-from"),
      fallbackModel: res.headers.get("x-fallback-model"),
      content,
      usage: parsed.usage,
      ...(res.status >= 400
        ? { error: sanitizeText(parsed.error?.message || rawText.slice(0, 220), secrets) }
        : {}),
    };
  }
  throw new Error("unreachable");
}

function buildContextSnippet(targetBytes: number, tag: string): string {
  const unit =
    `// module ${tag}: inspect router backoff and cache key canonicalization invariants.\n` +
    `export function step_${tag}(attempt: number, baseMs = 250): number { return Math.min(8000, baseMs * (2 ** attempt)); }\n`;
  let out = "";
  while (Buffer.byteLength(out, "utf8") < targetBytes) {
    out += unit;
  }
  return out;
}

async function main(): Promise<void> {
  const groqKey = process.env["GROQ_API_KEY"]?.trim() ?? "";
  const opencodeKey = process.env["OPENCODE_API_KEY"]?.trim() ?? "";
  const secrets = [groqKey, opencodeKey].filter((s) => s.length >= 8);

  if (!groqKey && !opencodeKey) {
    console.warn("[live-sessions] neither GROQ_API_KEY nor OPENCODE_API_KEY is set; probing Zen free endpoints only.");
  }

  console.log("[live-sessions] warming local ONNX embedder (CachedEmbedding + LocalEmbedding)...");
  const tWarm = performance.now();
  const embedder = new CachedEmbedding(new LocalEmbedding(), { maxEntries: 512 });
  await embedder.embed("warmup local onnx embedding", AbortSignal.timeout(30000));
  console.log(`[live-sessions] ONNX embedder warm in ${Math.round(performance.now() - tWarm)} ms`);

  const discovered = await discoverModels(groqKey, opencodeKey, secrets);
  console.log(`[live-sessions] discovered ${discovered.length} candidate free models:`);
  for (const m of discovered) {
    console.log(`  - ${m.provider}: ${m.model} (ctx=${m.contextWindow})`);
  }

  const cache = new InMemoryCache();
  const semanticStore = new InMemoryVectorStore({ maxEntries: 2000 });
  const defaultProv: "groq" | "opencode" = groqKey ? "groq" : "opencode";
  const cfg = makeConfig(groqKey, opencodeKey, defaultProv);

  const providers = new Map<string, ProviderAdapter>();
  if (groqKey) {
    providers.set(
      "groq",
      new OpenAICompatibleProvider({
        name: "groq",
        baseURL: GROQ_BASE_URL,
        apiKey: groqKey,
        defaultModel: "openai/gpt-oss-120b",
        stripModelPrefix: "groq/",
      }),
    );
  }
  providers.set(
    "opencode",
    new OpenAICompatibleProvider({
      name: "opencode",
      baseURL: ZEN_BASE_URL,
      apiKey: opencodeKey || "public",
      defaultModel: "big-pickle",
      extraHeaders: {
        "User-Agent": "relay-gateway/0.1",
        "x-opencode-session": "relay-live-sessions",
      },
    }),
  );

  const breaker = new TargetBreaker({ ...DEFAULT_FALLBACK_POLICY, maxRetries: 1, breakerFailures: 20 });
  const apiKeys = new InMemoryApiKeyStore([
    { tenant: TENANT, provider: defaultProv, name: "bench", key: KEY },
    { tenant: TENANT, provider: "mock", name: "bench-fo", key: KEY_FAILOVER },
  ]);
  const credentials = new InMemoryCredentialStore(new CredentialCipher("live-sessions-bench-secret"));
  if (groqKey) {
    await credentials.save(TENANT, "groq", groqKey, GROQ_BASE_URL);
  }
  await credentials.save(TENANT, "opencode", opencodeKey || "public", ZEN_BASE_URL);
  await credentials.save(TENANT, "failing-mock", "failing-mock-key");

  const app: FastifyInstance = Fastify({ logger: false, bodyLimit: 512 * 1024 });
  registerChatRoutes(app, providers.get(defaultProv)!, cfg, cache, {
    semanticStore,
    embedder,
    providers,
    auth: { apiKeys, credentials },
    breaker,
  });
  registerProviderRoutes(app, cfg, providers, breaker);

  // Separate minimal loopback app for deterministic outage -> live free provider failover
  const failingMock = new FailingMockProvider();
  const failoverProviders = new Map<string, ProviderAdapter>(providers);
  failoverProviders.set("failing-mock", failingMock);
  const failoverBreaker = new TargetBreaker({ ...DEFAULT_FALLBACK_POLICY, maxRetries: 0, baseDelayMs: 10, breakerFailures: 2 });
  const appFailover: FastifyInstance = Fastify({ logger: false, bodyLimit: 512 * 1024 });
  registerChatRoutes(appFailover, failingMock, makeConfig(groqKey, opencodeKey, "mock"), new InMemoryCache(), {
    providers: failoverProviders,
    auth: { apiKeys, credentials },
    breaker: failoverBreaker,
  });

  await Promise.all([
    app.listen({ port: 0, host: "127.0.0.1" }),
    appFailover.listen({ port: 0, host: "127.0.0.1" }),
  ]);
  const chatUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1/chat/completions`;
  const failoverUrl = `http://127.0.0.1:${(appFailover.server.address() as AddressInfo).port}/v1/chat/completions`;

  const emit = console.log.bind(console);
  console.log = () => {};

  const probes: ProbeSummary[] = [];
  const readyModels: DiscoveredModel[] = [];
  const runId = Date.now().toString(36);

  try {
    emit("\n[live-sessions] probing candidate models...");
    for (const candidate of discovered) {
      breaker.recordSuccess(candidate.provider);
      const reqModel = routedModelId(candidate.provider, candidate.model);
      const res = await callGateway(
        chatUrl,
        KEY,
        {
          model: reqModel,
          messages: [{ role: "user", content: `Reply with the single token OK-${candidate.model}.` }],
          temperature: 0,
          max_tokens: 24,
          stream: false,
        },
        { "x-cache-control": "no-store" },
        secrets,
        0,
      );
      if (res.status === 200) {
        probes.push({
          provider: candidate.provider,
          model: candidate.model,
          contextWindow: candidate.contextWindow,
          status: "ready",
          probeLatencyMs: res.latencyMs,
        });
        readyModels.push(candidate);
        emit(`  READY       ${candidate.provider.padEnd(8)} ${candidate.model.padEnd(28)} ${res.latencyMs}ms`);
      } else {
        probes.push({
          provider: candidate.provider,
          model: candidate.model,
          contextWindow: candidate.contextWindow,
          status: "unavailable",
          probeLatencyMs: res.latencyMs,
          reason: `HTTP ${res.status}: ${res.error ?? "error"}`,
        });
        emit(`  UNAVAILABLE ${candidate.provider.padEnd(8)} ${candidate.model.padEnd(28)} HTTP ${res.status} (${res.error ?? "error"})`);
      }
      await sleep(250);
    }

    const firstGroq = readyModels.find((m) => m.provider === "groq");
    const firstZen = readyModels.find((m) => m.provider === "opencode");

    const reports: ModelSessionReport[] = [];
    for (const target of readyModels) {
      emit(`\n[live-sessions] running Short/Mid/Long sessions for ${target.provider}/${target.model}...`);
      const warnings: string[] = [];
      const report: ModelSessionReport = {
        provider: target.provider,
        model: target.model,
        contextWindow: target.contextWindow,
        warnings,
      };
      const tag = `${runId}_${target.provider}_${target.model}`.replace(/[^a-zA-Z0-9_-]/g, "_");
      const reqModel = routedModelId(target.provider, target.model);
      const isReasoning = /gpt-oss|qwen3/i.test(target.model);
      const shortMaxTokens = isReasoning ? 512 : 96;
      const midMaxTokens = isReasoning ? 512 : 140;
      const longMaxTokens = isReasoning ? 512 : 120;

      // ── 1. SHORT SESSION ───────────────────────────────────────────────────
      breaker.recordSuccess(target.provider);
      const shortSeedPrompt = `[tag:${tag}:s1] Explain circuit breakers in distributed systems in at most 30 words.`;
      const sCold = await callGateway(
        chatUrl,
        KEY,
        {
          model: reqModel,
          messages: [
            { role: "system", content: "You are a concise backend engineer." },
            { role: "user", content: shortSeedPrompt },
          ],
          temperature: 0,
          max_tokens: shortMaxTokens,
          stream: false,
        },
        {},
        secrets,
      );
      if (sCold.status !== 200) {
        warnings.push(`short-cold status=${sCold.status}: ${sCold.error ?? ""}`);
      } else {
        await sleep(200);
        const sExact = await callGateway(
          chatUrl,
          KEY,
          {
            model: reqModel,
            messages: [
              { role: "system", content: "You are a concise backend engineer." },
              { role: "user", content: shortSeedPrompt },
            ],
            temperature: 0,
            max_tokens: shortMaxTokens,
            stream: false,
          },
          {},
          secrets,
        );
        const sPara = await callGateway(
          chatUrl,
          KEY,
          {
            model: reqModel,
            messages: [
              { role: "system", content: "You are a concise backend engineer." },
              { role: "user", content: `[tag:${tag}:s1] In at most 30 words, explain circuit breakers in distributed systems.` },
            ],
            temperature: 0,
            max_tokens: shortMaxTokens,
            stream: false,
          },
          {},
          secrets,
        );
        const sGuard = await callGateway(
          chatUrl,
          KEY,
          {
            model: reqModel,
            messages: [
              { role: "system", content: "You are a concise backend engineer." },
              { role: "user", content: `[tag:${tag}:s1] Explain circuit breakers in distributed systems in at most 60 words.` },
            ],
            temperature: 0,
            max_tokens: shortMaxTokens,
            stream: false,
          },
          {},
          secrets,
        );
        const flightPrompt = `[tag:${tag}:sf] Name 2 HTTP status codes that trigger retries cleanly.`;
        const tFlight = performance.now();
        const flightResults = await Promise.all(
          Array.from({ length: 5 }, () =>
            callGateway(
              chatUrl,
              KEY,
              {
                model: reqModel,
                messages: [{ role: "user", content: flightPrompt }],
                temperature: 0,
                max_tokens: shortMaxTokens,
                stream: false,
              },
              {},
              secrets,
            ),
          ),
        );
        const coalescedWallMs = round1(performance.now() - tFlight);
        const coalescedCount = flightResults.filter((r) => r.coalesced).length;
        if (sGuard.cache !== "MISS") warnings.push(`short-guard unexpected cache=${sGuard.cache}`);

        report.short = {
          coldMs: sCold.latencyMs,
          exactHitMs: sExact.latencyMs,
          exactHitCache: sExact.cache,
          semanticProbeMs: sPara.latencyMs,
          semanticProbeCache: sPara.cache,
          semanticSimilarity: sPara.similarity ? Number(sPara.similarity) : null,
          guardMissCache: sGuard.cache,
          guardReason: sGuard.cacheGuard,
          coalescedCount,
          coalescedWallMs,
        };
      }
      emit(`    [short] ${target.provider}/${target.model} done`);
      await sleep(300);

      // ── 2. MID SESSION (6-turn coding workflow + provider switch) ──────────
      breaker.recordSuccess(target.provider);
      const midMsgs: ChatMessage[] = [
        { role: "system", content: `Code review session ${tag}. Answer concisely in 1-3 sentences.` },
      ];
      const midQuestions = [
        "Step 1: Why does exponential backoff need jitter in client retries?",
        "Step 2: Write a 3-line TypeScript helper clamping delay under 8000 ms.",
        "Step 3: How should HTTP Retry-After override client backoff?",
        "Step 4: Which 4xx HTTP errors should NOT open a circuit breaker?",
        "Step 5: Summarize the safe retry policy we just built in one sentence.",
        "Step 6: Give one unit test assertion for 404 vs 503 breaker behavior.",
      ];
      const turnLatenciesMs: number[] = [];
      let midOk = true;
      for (let i = 0; i < midQuestions.length; i++) {
        midMsgs.push({ role: "user", content: midQuestions[i]! });
        const r = await callGateway(
          chatUrl,
          KEY,
          { model: reqModel, messages: [...midMsgs], temperature: 0.2, max_tokens: midMaxTokens, stream: false },
          {},
          secrets,
        );
        turnLatenciesMs.push(r.latencyMs);
        if (r.status !== 200) {
          midOk = false;
          warnings.push(`mid turn ${i + 1} status=${r.status}: ${r.error ?? ""}`);
          break;
        }
        midMsgs.push({ role: "assistant", content: r.content || "Acknowledged." });
        await sleep(250);
      }
      if (midOk) {
        const lastMsgs = midMsgs.slice(0, -1);
        const mExact = await callGateway(
          chatUrl,
          KEY,
          { model: reqModel, messages: lastMsgs, temperature: 0.2, max_tokens: midMaxTokens, stream: false },
          {},
          secrets,
          0,
        );
        const sameHistParaMsgs: ChatMessage[] = [
          ...lastMsgs.slice(0, -1),
          { role: "user", content: "Step 6: Give 1 unit test assertion comparing 404 and 503 circuit breaker behavior." },
        ];
        const mSameHistPara = await callGateway(
          chatUrl,
          KEY,
          { model: reqModel, messages: sameHistParaMsgs, temperature: 0.2, max_tokens: midMaxTokens, stream: false },
          {},
          secrets,
          0,
        );
        const diffHistMsgs: ChatMessage[] = [
          { role: "system", content: `Code review session ${tag}. Answer concisely in 1-3 sentences.` },
          { role: "user", content: "Different context: we are tuning Postgres vacuum thresholds." },
          { role: "assistant", content: "Understood, discussing autovacuum cost limits." },
          { role: "user", content: midQuestions[5]! },
        ];
        const mDiffHist = await callGateway(
          chatUrl,
          KEY,
          { model: reqModel, messages: diffHistMsgs, temperature: 0.2, max_tokens: midMaxTokens, stream: false },
          {},
          secrets,
          0,
        );
        if (mDiffHist.cache !== "MISS") warnings.push(`mid diff-history unexpected cache=${mDiffHist.cache}`);

        const crossProviderPeer = target.provider === "groq" ? firstZen : firstGroq;
        const peer =
          crossProviderPeer ??
          readyModels.find((m) => m.model !== target.model) ??
          null;
        let switchRes: HttpCallResult | null = null;
        if (peer) {
          const peerModel = routedModelId(peer.provider, peer.model);
          const switchMsgs: ChatMessage[] = [
            ...midMsgs,
            { role: "system", content: "Keep compatibility across providers." },
            { role: "user", content: "Confirm you see the retry + breaker rules from Step 1-6 in one short sentence." },
          ];
          switchRes = await callGateway(
            chatUrl,
            KEY,
            { model: peerModel, messages: switchMsgs, temperature: 0.2, max_tokens: midMaxTokens, stream: false },
            {},
            secrets,
            0,
          );
          if (switchRes.status !== 200) {
            warnings.push(`mid switch -> ${peer.provider}/${peer.model} status=${switchRes.status}: ${switchRes.error ?? ""}`);
          }
        }

        report.mid = {
          turns: midQuestions.length,
          turnLatenciesMs,
          exactHitMs: mExact.latencyMs,
          exactHitCache: mExact.cache,
          sameHistorySemanticCache: mSameHistPara.cache,
          sameHistorySemanticMs: mSameHistPara.latencyMs,
          diffHistoryCache: mDiffHist.cache,
          diffHistoryGuardReason: mDiffHist.cacheGuard,
          switchedToProvider: peer?.provider ?? null,
          switchedToModel: peer?.model ?? null,
          switchStatus: switchRes?.status ?? null,
          switchLatencyMs: switchRes?.latencyMs ?? null,
        };
      }
      emit(`    [mid]  ${target.provider}/${target.model} done`);
      await sleep(500);

      // ── 3. LONG SESSION (8 turns / ~7-8KB, scaled to 6t / ~3KB for 4K ctx) ──
      breaker.recordSuccess(target.provider);
      const compact = target.contextWindow <= 8192;
      const totalTurns = compact ? 6 : 8;
      const chunkBytes = compact ? 420 : 850;
      const longMsgs: ChatMessage[] = [
        { role: "system", content: `Long architecture audit ${tag}. Reply concisely in <=40 words.` },
      ];
      for (let t = 1; t <= totalTurns; t++) {
        const block = buildContextSnippet(chunkBytes, `${tag}_t${t}`);
        longMsgs.push({
          role: "user",
          content: `${block}\nQuestion ${t} for audit ${tag}: What does step_${tag}_t${t} clamp backoff to?`,
        });
        if (t < totalTurns) {
          longMsgs.push({
            role: "assistant",
            content: `Recorded turn ${t}: step clamps at 8000 ms using exponential factor 2**attempt.`,
          });
        }
      }
      const longPayload = {
        model: reqModel,
        messages: longMsgs,
        temperature: 0,
        max_tokens: longMaxTokens,
        stream: false,
      };
      const payloadBytes = Buffer.byteLength(JSON.stringify(longPayload), "utf8");
      emit(`    [long-cold] ${target.provider}/${target.model} (${(payloadBytes / 1024).toFixed(1)}KB)...`);
      const lCold = await callGateway(chatUrl, KEY, longPayload, {}, secrets, 0);
      const longColdMs = lCold.latencyMs;
      let longOk = lCold.status === 200;
      if (!longOk) {
        warnings.push(`long-cold status=${lCold.status}: ${lCold.error ?? ""}`);
      }

      if (longOk) {
        const hitLatencies: number[] = [];
        for (let i = 0; i < 10; i++) {
          const h = await callGateway(chatUrl, KEY, longPayload, {}, secrets, 0);
          if (h.cache === "HIT") {
            hitLatencies.push(h.latencyMs);
          } else if (i === 0) {
            warnings.push(`long exact replay missed (status=${h.status}, cache=${h.cache}, contentLen=${lCold.content.length})`);
            break;
          }
        }
        emit(`    [long-hit]  ${target.provider}/${target.model} hits=${hitLatencies.length}/10`);
        const p50 = percentile(hitLatencies, 50);
        const p95 = percentile(hitLatencies, 95);
        const speedup = p50 > 0 ? round1(longColdMs / p50) : 0;

        const lastLongUser = longMsgs[longMsgs.length - 1]!.content;
        const semMsgs: ChatMessage[] = [
          ...longMsgs.slice(0, -1),
          { role: "user", content: lastLongUser.replace("What does step_", "Which millisecond cap does step_") },
        ];
        emit(`    [long-sem]  ${target.provider}/${target.model}...`);
        const lSem = await callGateway(
          chatUrl,
          KEY,
          { model: reqModel, messages: semMsgs, temperature: 0, max_tokens: longMaxTokens, stream: false },
          {},
          secrets,
          0,
        );

        emit(`    [long-fo]   ${target.provider}/${target.model}...`);
        failoverBreaker.recordSuccess("failing-mock");
        failoverBreaker.recordSuccess(target.provider);
        const fo = await callGateway(
          failoverUrl,
          KEY_FAILOVER,
          {
            model: "failing-mock-v1",
            messages: [{ role: "user", content: `[tag:${tag}:fo] Reply with failover OK in 3 words.` }],
            temperature: 0,
            max_tokens: 48,
            stream: false,
          },
          {
            "x-fallback-providers": target.provider,
            "x-cache-control": "no-store",
          },
          secrets,
          0,
        );

        report.long = {
          turns: totalTurns,
          payloadBytes,
          coldMissMs: longColdMs,
          exactHitP50Ms: p50,
          exactHitP95Ms: p95,
          speedupVsCold: speedup,
          boundedSemanticMs: lSem.latencyMs,
          boundedSemanticCache: lSem.cache,
          failoverStatus: fo.status,
          failoverFrom: fo.fallbackFrom,
          failoverTo: fo.provider,
          failoverModel: fo.fallbackModel,
          failoverMs: fo.latencyMs,
        };
      }

      reports.push(report);
      emit(
        `  DONE ${target.provider}/${target.model}: short=${report.short?.coldMs ?? "-"}ms->${report.short?.exactHitMs ?? "-"}ms ` +
          `mid=${report.mid?.turns ?? 0}t(hit=${report.mid?.exactHitMs ?? "-"}ms,switch=${report.mid?.switchStatus ?? "-"}) ` +
          `long=${report.long ? `${Math.round(report.long.payloadBytes / 1024)}KB cold=${report.long.coldMissMs}ms exactP50=${report.long.exactHitP50Ms}ms (${report.long.speedupVsCold}x)` : "-"}`,
      );
      await sleep(350);
    }

    const snap = metrics.snapshot();
    const output = {
      generatedAt: new Date().toISOString(),
      threshold: SEMANTIC_THRESHOLD,
      lexicalGuard: true,
      discoveredCount: discovered.length,
      readyCount: readyModels.length,
      probes,
      reports,
      gatewayMetrics: {
        requestsTotal: snap.requests_total,
        exactHits: snap.exact_hits,
        semanticHits: snap.semantic_hits,
        semanticGuardRejects: snap.semantic_guard_rejects,
        semanticGuardReasons: snap.semantic_guard_reasons,
        coalescedRequests: snap.singleflight_coalesced,
        fallbackCount: snap.fallback_count,
        providerRequests: snap.provider_requests,
        embedCacheHits: embedder.hits,
        embedCacheMisses: embedder.misses,
      },
    };

    const jsonPath = resolve("evaluation", "live-free-models-sessions.json");
    const mdPath = resolve("evaluation", "live-free-models-sessions.md");
    writeFileSync(jsonPath, sanitizeText(JSON.stringify(output, null, 2), secrets) + "\n", "utf8");

    const lines: string[] = [
      "# Live Free-Model Sessions Benchmark (Groq & OpenCode Zen)",
      "",
      `Generated: ${output.generatedAt}  `,
      `Relay pipeline: L1 Exact + L2 Semantic (\`threshold=${SEMANTIC_THRESHOLD}\`, \`lexicalGuard=true\`, \`MAX_EMBED_CHARS=2400\`) + Single-Flight + TargetBreaker Auto-Failover + Session Message Adaptation.`,
      "",
      "## 1. Model Discovery & Probe Status",
      "",
      "| Provider | Model | Context Window | Status | Probe Latency | Notes |",
      "|---|---|---:|---|---:|---|",
      ...probes.map(
        (p) =>
          `| ${p.provider} | \`${p.model}\` | ${p.contextWindow} | ${p.status} | ${p.probeLatencyMs} ms | ${p.reason ?? "OK"} |`,
      ),
      "",
      "## 2. Short, Mid, and Long Session Results",
      "",
      "| Provider / Model | Short Cold → Exact HIT | Short Guard (`30` vs `60` words) | Single-Flight Coalesced | Mid (6t) Exact HIT | Mid Diff-History Guard | Mid Provider Switch | Long Payload | Long Cold → Exact p50/p95 (Speedup) | Bounded Sem Lookup | Failover (`failing-mock`) |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      ...reports.map((r) => {
        const s = r.short
          ? `${r.short.coldMs}ms → ${r.short.exactHitMs}ms (${r.short.exactHitCache ?? "-"})`
          : "—";
        const sg = r.short ? `${r.short.guardMissCache ?? "-"} (${r.short.guardReason ?? "miss"})` : "—";
        const sf = r.short ? `${r.short.coalescedCount}/4 (${r.short.coalescedWallMs}ms)` : "—";
        const m = r.mid ? `${r.mid.exactHitMs}ms (${r.mid.exactHitCache ?? "-"})` : "—";
        const mdg = r.mid ? `${r.mid.diffHistoryCache ?? "-"} (${r.mid.diffHistoryGuardReason ?? "miss"})` : "—";
        const msw =
          r.mid && r.mid.switchedToProvider
            ? `-> ${r.mid.switchedToProvider}/${r.mid.switchedToModel} HTTP ${r.mid.switchStatus} (${r.mid.switchLatencyMs}ms)`
            : "—";
        const lSize = r.long ? `${r.long.turns}t / ${(r.long.payloadBytes / 1024).toFixed(1)} KB` : "—";
        const lHit = r.long
          ? `${r.long.coldMissMs}ms → ${r.long.exactHitP50Ms}/${r.long.exactHitP95Ms}ms (${r.long.speedupVsCold}x)`
          : "—";
        const lSem = r.long ? `${r.long.boundedSemanticMs}ms (${r.long.boundedSemanticCache ?? "-"})` : "—";
        const fo = r.long
          ? `HTTP ${r.long.failoverStatus} -> ${r.long.failoverTo}/${r.long.failoverModel ?? "-"} (${r.long.failoverMs}ms)`
          : "—";
        return `| ${r.provider}/\`${r.model}\` | ${s} | ${sg} | ${sf} | ${m} | ${mdg} | ${msw} | ${lSize} | ${lHit} | ${lSem} | ${fo} |`;
      }),
      "",
      "## 3. Gateway Aggregate Counters",
      "",
      `- Total requests processed: ${snap.requests_total}`,
      `- L1 exact hits: ${snap.exact_hits}`,
      `- L2 semantic hits: ${snap.semantic_hits}`,
      `- Semantic guard rejections: ${snap.semantic_guard_rejects} (${JSON.stringify(snap.semantic_guard_reasons)})`,
      `- Single-flight coalesced joins: ${snap.singleflight_coalesced}`,
      `- Auto-failovers executed: ${snap.fallback_count}`,
      `- ONNX embedding cache: ${embedder.hits} hits / ${embedder.misses} misses`,
      "",
      ...(reports.some((r) => r.warnings.length > 0)
        ? [
            "## 4. Warnings / Rate-Limit Observations",
            "",
            ...reports.flatMap((r) =>
              r.warnings.map((w) => `- \`${r.provider}/${r.model}\`: ${w}`),
            ),
            "",
          ]
        : []),
    ];

    writeFileSync(mdPath, sanitizeText(lines.join("\n"), secrets) + "\n", "utf8");
    emit(`\n[live-sessions] wrote ${jsonPath} and ${mdPath}`);
  } finally {
    console.log = emit;
    await Promise.all([app.close(), appFailover.close()]);
  }
}

main().catch((err) => {
  console.error("[live-sessions] fatal:", err);
  process.exit(1);
});
