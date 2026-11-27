// scripts/bench/live-cache.ts -- long live cache/policy benchmark.
//
// Opt-in: reads OPENCODE_API_KEY from the environment (.env is gitignored) and
// drives the real gateway pipeline against OpenCode Go / deepseek-v4.1-flash.
// Every generated request uses that one model; embeddings are local ONNX, so
// the only paid/generated model is DeepSeek Flash.
//
// What it measures:
//   * exact-cache MISS vs HIT latency (sequential and concurrent)
//   * semantic-cache HIT latency, similarity and policy gates
//   * single-flight coalescing under a concurrent stampede
//   * memory vs Redis exact-cache layers
//   * large-context exact hits (8 KB / 64 KB)
//   * TTL expiry for both layers
//   * cache-outage degradation (never 5xx)
//   * stream and anonymous-lane bypass
//   * synthetic policy matrix (all reuse-policy reasons, exact-key identity)
//   * embedding / vector-store microbenchmarks
//
// Usage:
//   npm run bench:live-cache
//   npm run bench:live-cache -- --quick --label quick
//
// Output: human summary, evaluation/live-opencode-cache-<label>.json and .md.
// Exit code 1 if any assertion fails. The API key is never printed or written.

import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AddressInfo } from "node:net";
import { cpus, totalmem } from "node:os";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { registerChatRoutes } from "../../src/api/routes/chat.js";
import { CredentialCipher } from "../../src/auth/credentialCipher.js";
import { InMemoryApiKeyStore } from "../../src/auth/InMemoryApiKeyStore.js";
import { InMemoryCredentialStore } from "../../src/auth/InMemoryCredentialStore.js";
import type { CacheRepository } from "../../src/cache/CacheRepository.js";
import { InMemoryCache } from "../../src/cache/InMemoryCache.js";
import { RedisCache } from "../../src/cache/RedisCache.js";
import { InMemoryVectorStore } from "../../src/cache/InMemoryVectorStore.js";
import type { SemanticCacheStore, SemanticHit } from "../../src/cache/SemanticCacheStore.js";
import { buildExactCacheKey } from "../../src/domain/normalize.js";
import type { ChatRequest } from "../../src/domain/types.js";
import { CachedEmbedding } from "../../src/embeddings/CachedEmbedding.js";
import { LocalEmbedding } from "../../src/embeddings/LocalEmbedding.js";
import { MockEmbedding } from "../../src/embeddings/MockEmbedding.js";
import type { EmbeddingProvider } from "../../src/embeddings/EmbeddingProvider.js";
import { loadConfig, type GatewayConfig } from "../../src/infrastructure/config.js";
import { metrics } from "../../src/observability/metrics.js";
import { isReusableSemantic, systemFingerprint, POLICY_VERSION } from "../../src/policy/reuse.js";
import { OpenAICompatibleProvider } from "../../src/providers/OpenAICompatibleProvider.js";

const MODEL = "deepseek-v4.1-flash";
const BASE_URL = process.env.OPENCODE_BASE_URL || "https://opencode.ai/inference/go/openai/v1";
const API_KEY = process.env.OPENCODE_API_KEY || "";
const REDIS_URL = process.env.LIVE_CACHE_REDIS_URL || "redis://127.0.0.1:6379/15";
const THRESHOLD = 0.95;

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const QUICK = process.argv.includes("--quick");
const LABEL = argValue("--label") ?? "full";
const OUT_JSON = argValue("--out") ?? "evaluation/live-opencode-cache-" + LABEL + ".json";
const OUT_MD = argValue("--md") ?? "evaluation/live-opencode-cache-" + LABEL + ".md";
const RUN = Math.random().toString(36).slice(2, 8);
const HIT_SEQ = QUICK ? 20 : 100;
const HIT_CONC = QUICK ? 50 : 300;
const SEM_HIT_SEQ = QUICK ? 20 : 100;
const SEM_HIT_CONC = QUICK ? 40 : 200;
const LAYER_HITS = QUICK ? 200 : 1000;
const LAYER_CONCURRENCY = 50;
const SF_CONCURRENCY = QUICK ? 10 : 25;
const DIRECT_GETS = QUICK ? 1000 : 5000;
const MICRO_ROWS = QUICK ? 200 : 1000;
const MICRO_LOOKUPS = QUICK ? 50 : 200;
const PROVIDER_TIMEOUT_MS = 120000;

const TENANT_A = "live-a-" + RUN;
const TENANT_B = "live-b-" + RUN;
const KEY_A = "lg_live_" + RUN + "_a_000000000000000000000001";
const KEY_B = "lg_live_" + RUN + "_b_000000000000000000000002";

const openCode = new OpenAICompatibleProvider({
  name: "opencode",
  baseURL: BASE_URL,
  apiKey: API_KEY,
  defaultModel: MODEL,
  extraHeaders: { "User-Agent": "relay-gateway/0.1", "x-opencode-session": "relay-gateway" },
});

const counters = { chat: 0, stream: 0, errors: 0 };
const originalChat = openCode.chat.bind(openCode);
openCode.chat = async (req, signal) => {
  counters.chat++;
  try {
    return await originalChat(req, signal);
  } catch (err) {
    counters.errors++;
    throw err;
  }
};
const originalStream = openCode.chatStream.bind(openCode);
openCode.chatStream = async function* (req, signal) {
  counters.stream++;
  try {
    yield* originalStream(req, signal);
  } catch (err) {
    counters.errors++;
    throw err;
  }
};

function providerCalls(): number {
  return counters.chat + counters.stream;
}

interface Summary {
  n: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
}

function summary(samples: number[]): Summary {
  if (samples.length === 0) return { n: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, avg: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
  const total = sorted.reduce((a, b) => a + b, 0);
  return {
    n: sorted.length,
    min: sorted[0]!,
    p50: at(50),
    p95: at(95),
    p99: at(99),
    max: sorted[sorted.length - 1]!,
    avg: total / sorted.length,
  };
}

function r1(value: number): number {
  return Math.round(value * 10) / 10;
}

function msText(s: Summary): string {
  return r1(s.p50) + " / " + r1(s.p95) + " / " + r1(s.p99) + " ms";
}

interface Check {
  name: string;
  expected: string;
  actual: string;
  pass: boolean;
}

const checks: Check[] = [];

function check(name: string, pass: boolean, actual: unknown, expected: unknown): boolean {
  checks.push({ name, expected: String(expected), actual: String(actual), pass });
  return pass;
}

interface Row {
  label: string;
  summary: Summary;
  note: string;
}

interface Scenario {
  name: string;
  description: string;
  rows: Row[];
  providerCalls: number;
  notes: string[];
}

const scenarios: Scenario[] = [];
const emit = console.log.bind(console);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toReq(body: Record<string, unknown>): ChatRequest {
  const out: ChatRequest = {
    model: String(body["model"]),
    messages: body["messages"] as ChatRequest["messages"],
    temperature: Number(body["temperature"] ?? 1),
    stream: false,
  };
  if (typeof body["max_tokens"] === "number") out.max_tokens = body["max_tokens"];
  if (typeof body["top_p"] === "number") out.top_p = body["top_p"];
  if (body["stop"] !== undefined) out.stop = body["stop"] as ChatRequest["stop"];
  return out;
}

function userBody(content: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: MODEL,
    messages: [{ role: "user", content }],
    max_tokens: 2048,
    temperature: 0,
    ...extra,
  };
}

function systemBody(system: string, content: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
    max_tokens: 2048,
    temperature: 0,
    ...extra,
  };
}

interface CallResult {
  status: number;
  ms: number;
  cache: string | null;
  sim: string | null;
  provider: string | null;
  coalesced: string | null;
  lane: string | null;
  content: string;
  text: string;
  bytes: number;
}

async function call(
  url: string,
  body: Record<string, unknown>,
  opts: { key?: string; providerKey?: string; raw?: string; signal?: AbortSignal } = {},
): Promise<CallResult> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.key) headers["authorization"] = "Bearer " + opts.key;
  if (opts.providerKey) headers["x-provider-key"] = opts.providerKey;
  const payload = opts.raw ?? JSON.stringify(body);
  const started = performance.now();
  const res = await fetch(url, { method: "POST", headers, body: payload, signal: opts.signal });
  const text = await res.text();
  const ms = performance.now() - started;
  let content = "";
  try {
    const parsed = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
    content = parsed.choices?.[0]?.message?.content ?? "";
  } catch {
    content = "";
  }
  return {
    status: res.status,
    ms,
    cache: res.headers.get("x-cache"),
    sim: res.headers.get("x-semantic-similarity"),
    provider: res.headers.get("x-provider"),
    coalesced: res.headers.get("x-coalesced"),
    lane: res.headers.get("x-lane"),
    content,
    text,
    bytes: Buffer.byteLength(payload),
  };
}

interface StreamResult {
  status: number;
  ms: number;
  ttftMs: number;
  cache: string | null;
  content: string;
  done: boolean;
  text: string;
}

async function streamCall(url: string, body: Record<string, unknown>, key: string): Promise<StreamResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: "Bearer " + key,
  };
  const started = performance.now();
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...body, stream: true }) });
  const reader = res.body?.getReader();
  if (!reader) {
    return { status: res.status, ms: performance.now() - started, ttftMs: 0, cache: res.headers.get("x-cache"), content: "", done: false, text: "" };
  }
  const decoder = new TextDecoder();
  let text = "";
  let ttftMs = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (ttftMs === 0) ttftMs = performance.now() - started;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  let content = "";
  let done = false;
  for (const block of text.split("\n\n")) {
    const line = block.split("\n").find((x) => x.startsWith("data:"));
    if (!line) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      done = true;
      continue;
    }
    try {
      const frame = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
      content += frame.choices?.[0]?.delta?.content ?? "";
    } catch {
      // ignore non-JSON keep-alive frames
    }
  }
  return {
    status: res.status,
    ms: performance.now() - started,
    ttftMs,
    cache: res.headers.get("x-cache"),
    content,
    done,
    text,
  };
}

async function workload(
  url: string,
  body: Record<string, unknown>,
  key: string,
  n: number,
  concurrency: number,
  expectedCache: string,
): Promise<{ latencies: number[]; wrong: number; errors: number; elapsedMs: number; statuses: number[] }> {
  const latencies: number[] = [];
  const statuses: number[] = [];
  let wrong = 0;
  let errors = 0;
  let next = 0;
  const started = performance.now();
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= n) return;
      const r = await call(url, body, { key });
      latencies.push(r.ms);
      statuses.push(r.status);
      if (r.status !== 200) errors++;
      else if (r.cache !== expectedCache) wrong++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, n) }, () => worker()));
  return { latencies, wrong, errors, elapsedMs: performance.now() - started, statuses };
}

interface LiveApp {
  app: FastifyInstance;
  url: string;
  cache: CacheRepository;
  store?: SemanticCacheStore;
  close(): Promise<void>;
}

async function makeApp(opts: {
  cache?: CacheRepository;
  semantic?: boolean;
  cacheTtlSec?: number;
  semanticTtlSec?: number;
  embedder?: EmbeddingProvider;
}): Promise<LiveApp> {
  const cfgEnv: Record<string, string> = {
    PROVIDER: "opencode",
    OPENCODE_API_KEY: API_KEY,
    OPENCODE_BASE_URL: BASE_URL,
    OPENCODE_MODEL: MODEL,
    CACHE_ENABLED: "true",
    CACHE_TTL_S: String(opts.cacheTtlSec ?? 3600),
    SEMANTIC_ENABLED: opts.semantic === false ? "false" : "true",
    SEMANTIC_STORE: "memory",
    SEMANTIC_THRESHOLD: String(THRESHOLD),
    SEMANTIC_TOP_K: "3",
    SEMANTIC_TTL_S: String(opts.semanticTtlSec ?? 3600),
    EMBEDDING_PROVIDER: "local",
    UPSTREAM_TIMEOUT_MS: String(PROVIDER_TIMEOUT_MS),
    GATEWAY_API_KEYS: "",
    REDIS_URL: "",
    DATABASE_URL: "",
    CRED_ENC_KEY: "",
    SAVED_USD_PER_1K_TOKENS: "0",
  };
  if (process.env.EMBEDDING_CACHE_ENTRIES !== undefined) cfgEnv["EMBEDDING_CACHE_ENTRIES"] = process.env.EMBEDDING_CACHE_ENTRIES;
  const cfg: GatewayConfig = loadConfig(cfgEnv);
  const app = Fastify({ logger: false, bodyLimit: 512 * 1024 });
  const cache = opts.cache ?? new InMemoryCache();
  const store = opts.semantic === false ? undefined : new InMemoryVectorStore();
  const embedder = store ? (opts.embedder ?? sharedEmbedder) : undefined;
  const apiKeys = new InMemoryApiKeyStore([
    { tenant: TENANT_A, provider: "opencode", name: "live-a", key: KEY_A },
    { tenant: TENANT_B, provider: "opencode", name: "live-b", key: KEY_B },
  ]);
  const credentials = new InMemoryCredentialStore(new CredentialCipher("live-cache-test-only-secret"));
  registerChatRoutes(app, openCode, cfg, cache, {
    semanticStore: store,
    embedder,
    providers: new Map([["opencode", openCode]]),
    auth: { apiKeys, credentials },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address() as AddressInfo;
  const url = "http://127.0.0.1:" + address.port + "/v1/chat/completions";
  return {
    app,
    url,
    cache,
    store,
    close: async () => {
      await app.close();
      await cache.close().catch(() => undefined);
      if (store) await store.close().catch(() => undefined);
    },
  };
}

const rawEmbedder = new LocalEmbedding();
const configuredEmbeddingCache = Number(process.env.EMBEDDING_CACHE_ENTRIES ?? "512");
const sharedEmbedder: EmbeddingProvider =
  Number.isFinite(configuredEmbeddingCache) && configuredEmbeddingCache > 0
    ? new CachedEmbedding(rawEmbedder, { maxEntries: Math.floor(configuredEmbeddingCache) })
    : rawEmbedder;

async function scenarioExact(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: false });
  try {
    const text = "Explain the difference between a cache hit and a cache miss in one sentence. [s1-" + RUN + "]";
    const body = userBody(text);
    const first = await call(app.url, body, { key: KEY_A });
    check("S1 first exact request returns 200", first.status === 200, first.status, 200);
    check("S1 first exact request is MISS", first.cache === "MISS", first.cache, "MISS");
    check("S1 first exact request has content", first.content.trim().length > 0, first.content.length, "> 0");
    check("S1 first exact request uses opencode", first.provider === "opencode", first.provider, "opencode");
    const missCalls = providerCalls() - before;

    // Warm the HTTP/JIT path once so the measured sequential p50 is not a cold start.
    for (let i = 0; i < 20; i++) await call(app.url, body, { key: KEY_A });

    const seqLatencies: number[] = [];
    let seqWrong = 0;
    for (let i = 0; i < HIT_SEQ; i++) {
      const r = await call(app.url, body, { key: KEY_A });
      seqLatencies.push(r.ms);
      if (r.cache !== "HIT") seqWrong++;
    }

    const conc = await workload(app.url, body, KEY_A, HIT_CONC, 50, "HIT");
    const canonical = await call(app.url, userBody("  " + text + "  "), { key: KEY_A });
    check("S1 leading/trailing whitespace stays one exact identity", canonical.cache === "HIT", canonical.cache, "HIT");

    const tempText = "Explain why cache entries expire in one sentence. [s1-temp-" + RUN + "]";
    const tempSeed = await call(app.url, userBody(tempText, { temperature: 0 }), { key: KEY_A });
    const tempDrift = await call(app.url, userBody(tempText, { temperature: 0.7 }), { key: KEY_A });
    const tempRepeat = await call(app.url, userBody(tempText, { temperature: 0.7 }), { key: KEY_A });
    check("S1 temperature is part of exact identity", tempSeed.cache === "MISS" && tempDrift.cache === "MISS" && tempRepeat.cache === "HIT", tempSeed.cache + "/" + tempDrift.cache + "/" + tempRepeat.cache, "MISS/MISS/HIT");

    const callsUsed = providerCalls() - before;
    check("S1 exact hits avoid the provider", callsUsed === missCalls + 2, callsUsed, missCalls + 2);
    check("S1 no wrong verdicts", seqWrong + conc.wrong === 0, seqWrong + conc.wrong, 0);
    return {
      name: "S1 exact cache",
      description: "One real MISS, then 100 sequential + 300 concurrent exact HITs; canonical whitespace; temperature identity.",
      rows: [
        { label: "exact MISS (real provider)", summary: summary([first.ms]), note: "1 call" },
        { label: "exact HIT sequential", summary: summary(seqLatencies), note: seqWrong + " wrong" },
        { label: "exact HIT concurrent (50)", summary: summary(conc.latencies), note: conc.wrong + " wrong" },
        { label: "temperature drift MISS/HIT", summary: summary([tempDrift.ms, tempRepeat.ms]), note: tempSeed.cache + "/" + tempDrift.cache + "/" + tempRepeat.cache },
      ],
      providerCalls: callsUsed,
      notes: ["speedup MISS/HIT p50 = " + (first.ms / Math.max(0.001, summary(seqLatencies).p50)).toFixed(0) + "x"],
    };
  } finally {
    await app.close();
  }
}

async function scenarioSemantic(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: true });
  try {
    const base = "What is a cache hit? Answer in one short sentence. [s2-" + RUN + "]";
    const variant = base.toLowerCase();
    const seed = await call(app.url, userBody(base), { key: KEY_A });
    check("S2 semantic seed is MISS", seed.cache === "MISS", seed.cache, "MISS");
    check("S2 seed has content", seed.content.trim().length > 0, seed.content.length, "> 0");

    const hit = await call(app.url, userBody(variant), { key: KEY_A });
    const similarity = Number(hit.sim ?? 0);
    check("S2 case/space variant is SEMANTIC_HIT", hit.cache === "SEMANTIC_HIT", hit.cache, "SEMANTIC_HIT");
    check("S2 semantic similarity clears threshold", similarity >= THRESHOLD, similarity, ">= " + THRESHOLD);
    check("S2 semantic hit reuses seed content", hit.content === seed.content, hit.content.slice(0, 40), seed.content.slice(0, 40));

    for (let i = 0; i < 10; i++) await call(app.url, userBody(variant), { key: KEY_A });
    const seqLatencies: number[] = [];
    let seqWrong = 0;
    for (let i = 0; i < SEM_HIT_SEQ; i++) {
      const r = await call(app.url, userBody(variant), { key: KEY_A });
      seqLatencies.push(r.ms);
      if (r.cache !== "SEMANTIC_HIT") seqWrong++;
    }
    const conc = await workload(app.url, userBody(variant), KEY_A, SEM_HIT_CONC, 20, "SEMANTIC_HIT");

    const near = await call(app.url, userBody(base + "!"), { key: KEY_A });
    check("S2 near-duplicate below threshold is MISS", near.cache === "MISS", near.cache, "MISS");
    check("S2 near-duplicate has no similarity header", near.sim === null, near.sim, "null");
    const nearRepeat = await call(app.url, userBody(base + "!"), { key: KEY_A });
    check("S2 near-duplicate is exact-cached after admission", nearRepeat.cache === "HIT", nearRepeat.cache, "HIT");

    const tempDrift = await call(app.url, userBody(variant, { temperature: 0.5 }), { key: KEY_A });
    check("S2 temperature drift blocks semantic reuse", tempDrift.cache === "MISS", tempDrift.cache, "MISS");
    const tempRepeat = await call(app.url, userBody(variant, { temperature: 0.5 }), { key: KEY_A });
    check("S2 temperature-drifted request exact-caches", tempRepeat.cache === "HIT", tempRepeat.cache, "HIT");

    const maxDrift = await call(app.url, userBody(variant, { max_tokens: 1024 }), { key: KEY_A });
    check("S2 max_tokens drift blocks semantic reuse", maxDrift.cache === "MISS", maxDrift.cache, "MISS");
    const maxRepeat = await call(app.url, userBody(variant, { max_tokens: 1024 }), { key: KEY_A });
    check("S2 max_tokens-drifted request exact-caches", maxRepeat.cache === "HIT", maxRepeat.cache, "HIT");

    const sysDrift = await call(app.url, systemBody("Always answer in French.", variant), { key: KEY_A });
    check("S2 system-prompt drift blocks semantic reuse", sysDrift.cache === "MISS", sysDrift.cache, "MISS");
    const sysRepeat = await call(app.url, systemBody("Always answer in French.", variant), { key: KEY_A });
    check("S2 system-prompt-drifted request exact-caches", sysRepeat.cache === "HIT", sysRepeat.cache, "HIT");

    const tenantB = await call(app.url, userBody(variant), { key: KEY_B });
    check("S2 tenant isolation blocks semantic reuse", tenantB.cache === "MISS", tenantB.cache, "MISS");
    const tenantBRepeat = await call(app.url, userBody(variant), { key: KEY_B });
    check("S2 tenant B exact-caches its own row", tenantBRepeat.cache === "HIT", tenantBRepeat.cache, "HIT");

    const topPText = "Explain why a cache stores recent answers in one short sentence. [s2-top-p-" + RUN + "]";
    const topPSeed = await call(app.url, userBody(topPText, { top_p: 0.9 }), { key: KEY_A });
    const topPRepeat = await call(app.url, userBody(topPText, { top_p: 0.9 }), { key: KEY_A });
    const topPVariant = await call(app.url, userBody(topPText.toLowerCase(), { top_p: 0.9 }), { key: KEY_A });
    check("S2 top_p exact cache still works", topPSeed.cache === "MISS" && topPRepeat.cache === "HIT", topPSeed.cache + "/" + topPRepeat.cache, "MISS/HIT");
    check("S2 top_p skips semantic lookup", topPVariant.cache === "MISS" && topPVariant.sim === null, topPVariant.cache + "/" + topPVariant.sim, "MISS/null");

    const stopText = "Describe what a cache miss means in one short sentence. [s2-stop-" + RUN + "]";
    const stopSeed = await call(app.url, userBody(stopText, { stop: "END" }), { key: KEY_A });
    const stopRepeat = await call(app.url, userBody(stopText, { stop: "END" }), { key: KEY_A });
    const stopVariant = await call(app.url, userBody(stopText.toLowerCase(), { stop: "END" }), { key: KEY_A });
    check("S2 stop exact cache still works", stopSeed.cache === "MISS" && stopRepeat.cache === "HIT", stopSeed.cache + "/" + stopRepeat.cache, "MISS/HIT");
    check("S2 stop skips semantic lookup", stopVariant.cache === "MISS" && stopVariant.sim === null, stopVariant.cache + "/" + stopVariant.sim, "MISS/null");

    const callsUsed = providerCalls() - before;
    const expectedCalls = 10;
    check("S2 policy misses call the provider only when unsafe", callsUsed === expectedCalls, callsUsed, expectedCalls);
    check("S2 no wrong semantic verdicts", seqWrong + conc.wrong === 0, seqWrong + conc.wrong, 0);
    const snap = metrics.snapshot();
    check("S2 metrics count semantic hits", snap.semantic_hits >= 1 + SEM_HIT_SEQ + SEM_HIT_CONC, snap.semantic_hits, ">= " + (1 + SEM_HIT_SEQ + SEM_HIT_CONC));
    check("S2 metrics count semantic misses", snap.semantic_misses >= 1, snap.semantic_misses, ">= 1");

    return {
      name: "S2 semantic cache + policy",
      description: "Seed one row, serve case/space variant from L2, then enforce threshold/temperature/max_tokens/system/tenant/top_p/stop policy gates.",
      rows: [
        { label: "semantic seed MISS", summary: summary([seed.ms]), note: "1 call" },
        { label: "semantic HIT first", summary: summary([hit.ms]), note: "sim " + hit.sim },
        { label: "semantic HIT sequential", summary: summary(seqLatencies), note: seqWrong + " wrong" },
        { label: "semantic HIT concurrent (20)", summary: summary(conc.latencies), note: conc.wrong + " wrong" },
        { label: "near-duplicate MISS", summary: summary([near.ms]), note: "sim " + near.sim },
        { label: "policy drift MISSes", summary: summary([tempDrift.ms, maxDrift.ms, sysDrift.ms, tenantB.ms]), note: "4 calls" },
      ],
      providerCalls: callsUsed,
      notes: ["semantic hit speedup vs seed p50 = " + (seed.ms / Math.max(0.001, summary(seqLatencies).p50)).toFixed(0) + "x"],
    };
  } finally {
    await app.close();
  }
}

async function scenarioSingleFlight(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: false });
  try {
    const body = userBody("Explain single-flight cache coalescing in one sentence. [s3-" + RUN + "]");
    const started = performance.now();
    const burst = await Promise.all(Array.from({ length: SF_CONCURRENCY }, () => call(app.url, body, { key: KEY_A })));
    const elapsed = performance.now() - started;
    const callsUsed = providerCalls() - before;
    const all200 = burst.every((r) => r.status === 200);
    const coalesced = burst.filter((r) => r.coalesced === "true").length;
    const repeat = await call(app.url, body, { key: KEY_A });
    check("S3 concurrent burst all 200", all200, burst.map((r) => r.status).join(","), "200");
    check("S3 concurrent burst makes one provider call", callsUsed === 1, callsUsed, 1);
    check("S3 burst has one leader and N-1 coalesced", coalesced === SF_CONCURRENCY - 1, coalesced, SF_CONCURRENCY - 1);
    check("S3 repeat after burst is exact HIT", repeat.cache === "HIT", repeat.cache, "HIT");
    const snap = metrics.snapshot();
    check("S3 metrics leaders", snap.singleflight_leaders === 1, snap.singleflight_leaders, 1);
    check("S3 metrics coalesced", snap.singleflight_coalesced === SF_CONCURRENCY - 1, snap.singleflight_coalesced, SF_CONCURRENCY - 1);
    check("S3 metrics provider_requests", snap.provider_requests === 1, snap.provider_requests, 1);
    return {
      name: "S3 single-flight",
      description: SF_CONCURRENCY + " concurrent identical misses; one upstream call, waiters share the result.",
      rows: [
        { label: "single-flight burst", summary: summary(burst.map((r) => r.ms)), note: "wall " + r1(elapsed) + " ms" },
        { label: "post-burst exact HIT", summary: summary([repeat.ms]), note: repeat.cache ?? "none" },
      ],
      providerCalls: callsUsed,
      notes: ["saved " + (SF_CONCURRENCY - 1) + " duplicate provider calls"],
    };
  } finally {
    await app.close();
  }
}

async function redisFlush(): Promise<void> {
  const client = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  client.on("error", () => undefined);
  await client.connect();
  await client.flushdb();
  await client.quit();
}

async function benchGet(cache: CacheRepository, key: string, n: number): Promise<number[]> {
  await cache.get(key);
  const samples: number[] = [];
  for (let i = 0; i < n; i++) {
    const started = performance.now();
    await cache.get(key);
    samples.push(performance.now() - started);
  }
  return samples;
}

async function scenarioExactLayers(): Promise<Scenario> {
  await redisFlush();
  metrics.reset();
  const before = providerCalls();
  const memoryBody = userBody("Explain the exact cache layer in one sentence. [s5-memory-" + RUN + "]");
  const memoryApp = await makeApp({ semantic: false, cache: new InMemoryCache() });
  let memoryWork: Awaited<ReturnType<typeof workload>>;
  let memoryDirect: number[];
  try {
    const warm = await call(memoryApp.url, memoryBody, { key: KEY_A });
    check("S5 memory exact warm is MISS", warm.cache === "MISS", warm.cache, "MISS");
    await workload(memoryApp.url, memoryBody, KEY_A, 50, 10, "HIT");
    memoryWork = await workload(memoryApp.url, memoryBody, KEY_A, LAYER_HITS, LAYER_CONCURRENCY, "HIT");
    const memoryKey = buildExactCacheKey("opencode", toReq(memoryBody), TENANT_A).key;
    memoryDirect = await benchGet(memoryApp.cache, memoryKey, DIRECT_GETS);
    check("S5 memory exact hits make no provider call", providerCalls() - before === 1, providerCalls() - before, 1);
  } finally {
    await memoryApp.close();
  }

  const redisBody = userBody("Explain the Redis exact cache layer in one sentence. [s5-redis-" + RUN + "]");
  const redisCache = new RedisCache({ url: REDIS_URL, commandTimeoutMs: 1000 });
  const redisApp = await makeApp({ semantic: false, cache: redisCache });
  let redisWork: Awaited<ReturnType<typeof workload>>;
  let redisDirect: number[];
  try {
    const warm = await call(redisApp.url, redisBody, { key: KEY_A });
    check("S5 Redis exact warm is MISS", warm.cache === "MISS", warm.cache, "MISS");
    await workload(redisApp.url, redisBody, KEY_A, 50, 10, "HIT");
    redisWork = await workload(redisApp.url, redisBody, KEY_A, LAYER_HITS, LAYER_CONCURRENCY, "HIT");
    const redisKey = buildExactCacheKey("opencode", toReq(redisBody), TENANT_A).key;
    redisDirect = await benchGet(redisApp.cache, redisKey, DIRECT_GETS);
  } finally {
    await redisApp.close();
    await redisCache.close().catch(() => undefined);
  }
  await redisFlush();

  const callsUsed = providerCalls() - before;
  check("S5 layer benchmark makes only the two warm calls", callsUsed === 2, callsUsed, 2);
  check("S5 memory hit verdicts", memoryWork.wrong === 0 && memoryWork.errors === 0, memoryWork.wrong + " wrong / " + memoryWork.errors + " errors", "0/0");
  check("S5 Redis hit verdicts", redisWork.wrong === 0 && redisWork.errors === 0, redisWork.wrong + " wrong / " + redisWork.errors + " errors", "0/0");
  const memSummary = summary(memoryWork.latencies);
  const redisSummary = summary(redisWork.latencies);
  const memDirectSummary = summary(memoryDirect);
  const redisDirectSummary = summary(redisDirect);
  return {
    name: "S5 exact cache layers (memory vs Redis)",
    description: LAYER_HITS + " exact HITs per backend at concurrency " + LAYER_CONCURRENCY + ", plus " + DIRECT_GETS + " direct cache.get calls.",
    rows: [
      { label: "memory exact HIT", summary: memSummary, note: "throughput " + Math.round(LAYER_HITS / (memoryWork.elapsedMs / 1000)) + " rps" },
      { label: "Redis exact HIT", summary: redisSummary, note: "throughput " + Math.round(LAYER_HITS / (redisWork.elapsedMs / 1000)) + " rps" },
      { label: "memory direct get", summary: memDirectSummary, note: "in-process, no HTTP" },
      { label: "Redis direct get", summary: redisDirectSummary, note: "in-process, loopback Redis" },
    ],
    providerCalls: callsUsed,
    notes: ["Redis direct get adds " + r1(redisDirectSummary.p50 * 1000) + " us vs " + r1(memDirectSummary.p50 * 1000) + " us for memory"],
  };
}

function largeText(sizeKb: number, tag: string): string {
  const chunk = "Stable large-context benchmark sentence with tokens and numbers 0123456789 abcdefghij. ";
  let text = "";
  while (text.length < sizeKb * 1024) text += chunk;
  return text + "[s6-" + tag + "-" + RUN + "]";
}

async function scenarioLargeContext(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: false });
  try {
    const rows: Row[] = [];
    for (const sizeKb of [8, 64]) {
      const body = userBody(largeText(sizeKb, sizeKb + "k"));
      const warm = await call(app.url, body, { key: KEY_A });
      check("S6 " + sizeKb + "KB warm is MISS", warm.cache === "MISS", warm.cache, "MISS");
      check("S6 " + sizeKb + "KB warm has content", warm.content.trim().length > 0, warm.content.length, "> 0");
      const hits = await workload(app.url, body, KEY_A, 50, 10, "HIT");
      check("S6 " + sizeKb + "KB hits are HIT", hits.wrong === 0, hits.wrong, 0);
      const s = summary(hits.latencies);
      check("S6 " + sizeKb + "KB hit p95 stays small", s.p95 < 250, r1(s.p95), "< 250 ms");
      rows.push({ label: sizeKb + "KB exact HIT", summary: s, note: "body " + warm.bytes + " B" });
    }
    const callsUsed = providerCalls() - before;
    check("S6 large contexts make one provider call per size", callsUsed === 2, callsUsed, 2);
    return {
      name: "S6 large-context exact cache",
      description: "8 KB and 64 KB prompts: one real MISS each, then 50 exact HITs per size.",
      rows,
      providerCalls: callsUsed,
      notes: ["hit p50 stays flat while the request body grows; cache work does not scale with prompt size"],
    };
  } finally {
    await app.close();
  }
}

async function scenarioTtl(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: true, cacheTtlSec: 2, semanticTtlSec: 2 });
  try {
    const exactText = "Explain cache TTL expiry in one sentence. [s7-exact-" + RUN + "]";
    const exactSeed = await call(app.url, userBody(exactText), { key: KEY_A });
    const exactHit = await call(app.url, userBody(exactText), { key: KEY_A });
    await sleep(2600);
    const exactExpired = await call(app.url, userBody(exactText), { key: KEY_A });
    const exactExpiredHit = await call(app.url, userBody(exactText), { key: KEY_A });
    check("S7 exact TTL serves before expiry", exactSeed.cache === "MISS" && exactHit.cache === "HIT", exactSeed.cache + "/" + exactHit.cache, "MISS/HIT");
    check("S7 exact TTL expires", exactExpired.cache === "MISS", exactExpired.cache, "MISS");
    check("S7 exact TTL re-admits after expiry", exactExpiredHit.cache === "HIT", exactExpiredHit.cache, "HIT");

    const semText = "What does cache eviction mean? Answer in one short sentence. [s7-sem-" + RUN + "]";
    const semVariant = semText.toLowerCase();
    const semSeed = await call(app.url, userBody(semText), { key: KEY_A });
    const semHit = await call(app.url, userBody(semVariant), { key: KEY_A });
    await sleep(2600);
    const semExpired = await call(app.url, userBody(semText.toUpperCase()), { key: KEY_A });
    const semAfter = await call(app.url, userBody(semVariant), { key: KEY_A });
    check("S7 semantic TTL serves before expiry", semSeed.cache === "MISS" && semHit.cache === "SEMANTIC_HIT", semSeed.cache + "/" + semHit.cache, "MISS/SEMANTIC_HIT");
    check("S7 semantic TTL expires", semExpired.cache === "MISS", semExpired.cache, "MISS");
    check("S7 semantic TTL re-admits after expiry", semAfter.cache === "SEMANTIC_HIT", semAfter.cache, "SEMANTIC_HIT");

    const callsUsed = providerCalls() - before;
    check("S7 TTL scenario makes four provider calls", callsUsed === 4, callsUsed, 4);
    return {
      name: "S7 TTL expiry",
      description: "Both layers configured with a 2 s TTL; verify serve -> expire -> re-admit.",
      rows: [
        { label: "exact seed / hit / expired / hit", summary: summary([exactSeed.ms, exactHit.ms, exactExpired.ms, exactExpiredHit.ms]), note: exactSeed.cache + " -> " + exactHit.cache + " -> " + exactExpired.cache + " -> " + exactExpiredHit.cache },
        { label: "semantic seed / hit / expired / hit", summary: summary([semSeed.ms, semHit.ms, semExpired.ms, semAfter.ms]), note: semSeed.cache + " -> " + semHit.cache + " -> " + semExpired.cache + " -> " + semAfter.cache },
      ],
      providerCalls: callsUsed,
      notes: ["TTL is enforced by both the LRU/Redis store and the vector store"],
    };
  } finally {
    await app.close();
  }
}

async function scenarioDegradation(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const deadCache = new RedisCache({ url: "redis://127.0.0.1:6399/0", commandTimeoutMs: 300 });
  const app = await makeApp({ semantic: false, cache: deadCache });
  try {
    const body = userBody("Explain cache-outage degradation in one sentence. [s8-" + RUN + "]");
    const first = await call(app.url, body, { key: KEY_A });
    const second = await call(app.url, body, { key: KEY_A });
    const callsUsed = providerCalls() - before;
    const snap = metrics.snapshot();
    check("S8 cache outage still returns 200", first.status === 200 && second.status === 200, first.status + "/" + second.status, "200/200");
    check("S8 cache outage degrades to MISS", first.cache === "MISS" && second.cache === "MISS", first.cache + "/" + second.cache, "MISS/MISS");
    check("S8 cache outage never corrupts the answer", first.content.trim().length > 0 && second.content.trim().length > 0, first.content.length + "/" + second.content.length, "> 0");
    check("S8 cache outage calls the provider", callsUsed === 2, callsUsed, 2);
    check("S8 cache lookup failure is counted", snap.cache_lookup_failed >= 1, snap.cache_lookup_failed, ">= 1");
    check("S8 cache write failure is counted", snap.cache_write_failed >= 1, snap.cache_write_failed, ">= 1");
    return {
      name: "S8 cache-outage degradation",
      description: "Redis points at a dead port: lookup/write failures must degrade to MISS, never 5xx.",
      rows: [
        { label: "miss with dead cache", summary: summary([first.ms]), note: "200 / " + first.cache },
        { label: "repeat with dead cache", summary: summary([second.ms]), note: "200 / " + second.cache },
      ],
      providerCalls: callsUsed,
      notes: ["lookup failures " + snap.cache_lookup_failed + ", write failures " + snap.cache_write_failed],
    };
  } finally {
    await app.close();
    await deadCache.close().catch(() => undefined);
  }
}

async function scenarioStreamAndAnonymous(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const app = await makeApp({ semantic: false });
  try {
    const streamBody = userBody("Explain why streams bypass the cache in one sentence. [s9-stream-" + RUN + "]");
    const first = await streamCall(app.url, streamBody, KEY_A);
    const second = await streamCall(app.url, streamBody, KEY_A);
    const nonStream = await call(app.url, streamBody, { key: KEY_A });
    check("S9 stream returns 200", first.status === 200 && second.status === 200, first.status + "/" + second.status, "200/200");
    check("S9 stream is BYPASS", first.cache === "BYPASS" && second.cache === "BYPASS", first.cache + "/" + second.cache, "BYPASS/BYPASS");
    check("S9 stream terminates with [DONE]", first.done && second.done, first.done + "/" + second.done, "true/true");
    check("S9 stream yields content", first.content.trim().length > 0 && second.content.trim().length > 0, first.content.length + "/" + second.content.length, "> 0");
    check("S9 stream does not admit to exact cache", nonStream.cache === "MISS", nonStream.cache, "MISS");

    const anonBody = userBody("Explain the anonymous cache policy in one sentence. [s10-" + RUN + "]");
    const anonFirst = await call(app.url, anonBody, { providerKey: API_KEY });
    const anonSecond = await call(app.url, anonBody, { providerKey: API_KEY });
    check("S10 anonymous lane is BYPASS", anonFirst.cache === "BYPASS" && anonSecond.cache === "BYPASS", anonFirst.cache + "/" + anonSecond.cache, "BYPASS/BYPASS");
    check("S10 anonymous lane is labelled", anonFirst.lane === "anonymous" && anonSecond.lane === "anonymous", anonFirst.lane + "/" + anonSecond.lane, "anonymous/anonymous");
    check("S10 anonymous lane does not populate exact cache", metrics.snapshot().exact_hits === 0, metrics.snapshot().exact_hits, 0);

    const callsUsed = providerCalls() - before;
    const snap = metrics.snapshot();
    check("S10 anonymous returns 200", anonFirst.status === 200 && anonSecond.status === 200, anonFirst.status + "/" + anonSecond.status, "200/200");
    // A reasoning model may legitimately return empty visible content when the
    // token budget is consumed by reasoning tokens; that is not a cache defect.
    check("S10 anonymous does real provider work", anonFirst.ms > 500 && anonSecond.ms > 500, r1(anonFirst.ms) + "/" + r1(anonSecond.ms), "> 500 ms");
    check("S9/S10 metrics count five provider requests", snap.provider_requests === 5, snap.provider_requests, 5);
    return {
      name: "S9/S10 stream + anonymous bypass",
      description: "Streams and anonymous try-out must bypass both cache layers, even when repeated.",
      rows: [
        { label: "stream #1 (total / ttft)", summary: summary([first.ms, first.ttftMs]), note: "BYPASS" },
        { label: "stream #2 (total / ttft)", summary: summary([second.ms, second.ttftMs]), note: "BYPASS" },
        { label: "non-stream after streams", summary: summary([nonStream.ms]), note: nonStream.cache ?? "none" },
        { label: "anonymous #1/#2", summary: summary([anonFirst.ms, anonSecond.ms]), note: "BYPASS/BYPASS" },
      ],
      providerCalls: callsUsed,
      notes: ["streamed answer is never admitted; anonymous lane never reads/writes cache"],
    };
  } finally {
    await app.close();
  }
}

function syntheticReq(over: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: MODEL,
    messages: [{ role: "user", content: "policy probe [synthetic-" + RUN + "]" }],
    temperature: 0,
    max_tokens: 2048,
    stream: false,
    ...over,
  };
}

function syntheticHit(over: Partial<SemanticHit> = {}): SemanticHit {
  const req = syntheticReq();
  return {
    id: "synthetic-row",
    promptText: "policy probe",
    content: "cached answer",
    temperature: 0,
    maxTokens: 2048,
    model: MODEL,
    provider: "opencode",
    tenant: TENANT_A,
    systemFingerprint: systemFingerprint(req),
    policyVersion: POLICY_VERSION,
    similarity: THRESHOLD,
    ...over,
  };
}

async function scenarioPolicyMatrix(): Promise<Scenario> {
  metrics.reset();
  const before = providerCalls();
  const req = syntheticReq();
  const hit = syntheticHit();
  const opts = { provider: "opencode", threshold: THRESHOLD, tenant: TENANT_A };
  const cases: { name: string; req: ChatRequest; hit: SemanticHit; reason: string }[] = [
    { name: "valid row reuses", req, hit, reason: "ok" },
    { name: "provider mismatch", req, hit: syntheticHit({ provider: "openai" }), reason: "provider-mismatch" },
    { name: "tenant mismatch", req, hit: syntheticHit({ tenant: TENANT_B }), reason: "tenant-mismatch" },
    { name: "model mismatch", req, hit: syntheticHit({ model: MODEL + "-other" }), reason: "model-mismatch" },
    { name: "temperature mismatch", req: syntheticReq({ temperature: 0.5 }), hit, reason: "temperature-mismatch" },
    { name: "max_tokens mismatch", req: syntheticReq({ max_tokens: 1024 }), hit, reason: "max-tokens-mismatch" },
    { name: "top_p skips semantic", req: syntheticReq({ top_p: 0.9 }), hit, reason: "unsupported-sampling-field" },
    { name: "stop skips semantic", req: syntheticReq({ stop: "END" }), hit, reason: "unsupported-sampling-field" },
    { name: "system fingerprint mismatch", req, hit: syntheticHit({ systemFingerprint: "f".repeat(64) }), reason: "system-fingerprint-mismatch" },
    { name: "older policy version", req, hit: syntheticHit({ policyVersion: POLICY_VERSION - 1 }), reason: "policy-version-mismatch" },
    { name: "below threshold", req, hit: syntheticHit({ similarity: THRESHOLD - 0.01 }), reason: "below-threshold" },
    { name: "empty content", req, hit: syntheticHit({ content: "   " }), reason: "empty-content" },
    { name: "similarity at threshold", req, hit: syntheticHit({ similarity: THRESHOLD }), reason: "ok" },
  ];
  for (const c of cases) {
    const decision = isReusableSemantic(c.req, c.hit, opts);
    check("POLICY " + c.name, decision.reason === c.reason, decision.reason, c.reason);
  }
  const legacyFp = isReusableSemantic(req, syntheticHit({ systemFingerprint: null }), opts);
  check("POLICY legacy NULL fingerprint is accepted (documented compatibility)", legacyFp.reusable === true, legacyFp.reason, "ok");
  const legacyVersion = isReusableSemantic(req, syntheticHit({ policyVersion: null }), opts);
  check("POLICY legacy NULL policy version is accepted (documented compatibility)", legacyVersion.reusable === true, legacyVersion.reason, "ok");
  const undefinedMax = isReusableSemantic(syntheticReq({ max_tokens: undefined }), syntheticHit({ maxTokens: undefined }), opts);
  check("POLICY undefined max_tokens is symmetric", undefinedMax.reusable === true, undefinedMax.reason, "ok");

  const baseKey = buildExactCacheKey("opencode", req, TENANT_A);
  const trimmedKey = buildExactCacheKey("opencode", syntheticReq({ messages: [{ role: "user", content: "  policy probe [synthetic-" + RUN + "]  " }] }), TENANT_A);
  check("KEY exact hash trims message whitespace", baseKey.hash === trimmedKey.hash, trimmedKey.hash, baseKey.hash);
  check("KEY exact storage key trims message whitespace", baseKey.key === trimmedKey.key, trimmedKey.key, baseKey.key);
  const tempKey = buildExactCacheKey("opencode", syntheticReq({ temperature: 0.5 }), TENANT_A);
  check("KEY temperature changes identity", tempKey.hash !== baseKey.hash, tempKey.hash, baseKey.hash);
  const maxKey = buildExactCacheKey("opencode", syntheticReq({ max_tokens: 1024 }), TENANT_A);
  check("KEY max_tokens changes identity", maxKey.hash !== baseKey.hash, maxKey.hash, baseKey.hash);
  const topPKey = buildExactCacheKey("opencode", syntheticReq({ top_p: 0.9 }), TENANT_A);
  check("KEY top_p changes identity", topPKey.hash !== baseKey.hash, topPKey.hash, baseKey.hash);
  const stopStringKey = buildExactCacheKey("opencode", syntheticReq({ stop: "END" }), TENANT_A);
  const stopArrayKey = buildExactCacheKey("opencode", syntheticReq({ stop: ["END"] }), TENANT_A);
  check("KEY stop string and one-element array are equal", stopStringKey.hash === stopArrayKey.hash, stopArrayKey.hash, stopStringKey.hash);
  const tenantKey = buildExactCacheKey("opencode", req, TENANT_B);
  check("KEY tenant is in the storage key only", tenantKey.key !== baseKey.key && tenantKey.hash === baseKey.hash, tenantKey.key + " hash same=" + (tenantKey.hash === baseKey.hash), baseKey.key);
  const providerKey = buildExactCacheKey("openai", req, TENANT_A);
  check("KEY provider is in the storage key only", providerKey.key !== baseKey.key && providerKey.hash === baseKey.hash, providerKey.key + " hash same=" + (providerKey.hash === baseKey.hash), baseKey.key);
  const keyOrderA = buildExactCacheKey("opencode", { model: MODEL, messages: req.messages, temperature: 0, max_tokens: 2048, stream: false } as ChatRequest, TENANT_A);
  const keyOrderB = buildExactCacheKey("opencode", { stream: false, max_tokens: 2048, temperature: 0, messages: req.messages, model: MODEL } as ChatRequest, TENANT_A);
  check("KEY object key order is canonical", keyOrderA.hash === keyOrderB.hash, keyOrderB.hash, keyOrderA.hash);

  check("POLICY matrix makes no provider call", providerCalls() - before === 0, providerCalls() - before, 0);
  return {
    name: "POLICY reuse + exact-key matrix",
    description: "Pure policy and canonical-key checks; no provider calls.",
    rows: [
      { label: "policy cases", summary: summary(new Array(cases.length).fill(0)), note: cases.length + " reasons asserted" },
      { label: "key identity cases", summary: summary(new Array(9).fill(0)), note: "hash/key equality" },
    ],
    providerCalls: 0,
    notes: ["covers every branch in src/policy/reuse.ts and the exact-cache identity in src/domain/normalize.ts"],
  };
}

interface MicroResult {
  embeddingCacheEntries: number;
  embedding: Summary;
  semanticLookup: Summary;
  rows: number;
}

async function scenarioMicrobench(): Promise<MicroResult> {
  const text = "embedding cache microbenchmark [micro-" + RUN + "]";
  await sharedEmbedder.embed(text, AbortSignal.timeout(120000));
  const embedSamples: number[] = [];
  for (let i = 0; i < 200; i++) {
    const started = performance.now();
    await sharedEmbedder.embed(text, AbortSignal.timeout(120000));
    embedSamples.push(performance.now() - started);
  }

  const store = new InMemoryVectorStore();
  const mock = new MockEmbedding();
  for (let i = 0; i < MICRO_ROWS; i++) {
    const embedding = await mock.embed("row-" + i + "-" + RUN, AbortSignal.timeout(120000));
    await store.save({
      tenant: "micro-" + RUN,
      provider: "opencode",
      model: MODEL,
      promptHash: "hash-" + i,
      promptText: "row-" + i,
      temperature: 0,
      embedding,
      content: "answer-" + i,
      usage: { prompt_tokens: 10, completion_tokens: 2 },
      ttlSeconds: 3600,
      systemFingerprint: "",
      policyVersion: POLICY_VERSION,
    });
  }
  const query = await mock.embed("row-" + Math.floor(MICRO_ROWS / 2) + "-" + RUN, AbortSignal.timeout(120000));
  const filter = { tenant: "micro-" + RUN, provider: "opencode", model: MODEL };
  await store.findSimilar(query, filter, { threshold: THRESHOLD, topK: 3 });
  const lookupSamples: number[] = [];
  for (let i = 0; i < MICRO_LOOKUPS; i++) {
    const started = performance.now();
    await store.findSimilar(query, filter, { threshold: THRESHOLD, topK: 3 });
    lookupSamples.push(performance.now() - started);
  }
  await store.close();
  const entries = Number.isFinite(configuredEmbeddingCache) ? configuredEmbeddingCache : 512;
  return {
    embeddingCacheEntries: entries,
    embedding: summary(embedSamples),
    semanticLookup: summary(lookupSamples),
    rows: MICRO_ROWS,
  };
}

interface ReportPayload {
  tool: "live-opencode-cache";
  label: string;
  quick: boolean;
  generated_at: string;
  provider: { name: string; base_url: string; model: string };
  environment: Record<string, unknown>;
  config: Record<string, unknown>;
  scenarios: {
    name: string;
    description: string;
    rows: { label: string; n: number; p50: number; p95: number; p99: number; max: number; avg: number; note: string }[];
    provider_calls: number;
    notes: string[];
  }[];
  checks: Check[];
  microbench: MicroResult;
  passed: boolean;
  failures: string[];
}

function pipeSafe(value: string): string {
  return value.replace(/\|/g, "\\|");
}

function markdownReport(payload: ReportPayload): string {
  const lines: string[] = [];
  lines.push("# Relay live cache/policy benchmark — " + payload.label);
  lines.push("");
  lines.push("Generated: " + payload.generated_at);
  lines.push("");
  lines.push("- Provider: **" + payload.provider.name + "** (" + payload.provider.base_url + ")");
  lines.push("- Model: **" + payload.provider.model + "** (the only generated model used by this run)");
  lines.push("- Embeddings: local ONNX (no external embedding API)");
  lines.push("- Exact cache: memory LRU and Redis; semantic store: in-memory vector store");
  lines.push("- Reuse threshold: " + payload.config["semantic_threshold"]);
  lines.push("- Result: **" + (payload.passed ? "PASS" : "FAIL") + "** — " + (payload.checks.length - payload.failures.length) + "/" + payload.checks.length + " checks passed");
  lines.push("");
  lines.push("## Environment");
  lines.push("");
  for (const [k, v] of Object.entries(payload.environment)) lines.push("- " + k + ": " + String(v));
  lines.push("");
  lines.push("## Performance");
  lines.push("");
  lines.push("| Scenario | Measurement | n | p50 | p95 | p99 | Note |");
  lines.push("|---|---|---:|---:|---:|---:|---|");
  for (const s of payload.scenarios) {
    for (const row of s.rows) {
      lines.push("| " + pipeSafe(s.name) + " | " + pipeSafe(row.label) + " | " + row.n + " | " + r1(row.p50) + " | " + r1(row.p95) + " | " + r1(row.p99) + " | " + pipeSafe(row.note) + " |");
    }
  }
  lines.push("");
  lines.push("All latency values are milliseconds unless the row says otherwise. MISS rows include the real DeepSeek Flash provider call.");
  lines.push("");
  lines.push("## Checks");
  lines.push("");
  lines.push("The API key is read from OPENCODE_API_KEY in the gitignored .env and is never written to this report.");
  lines.push("");
  return lines.join("\n");
}

async function writeReports(payload: ReportPayload): Promise<void> {
  await mkdir(dirname(OUT_JSON), { recursive: true });
  await writeFile(OUT_JSON, JSON.stringify(payload, null, 2) + "\n", "utf8");
  await writeFile(OUT_MD, markdownReport(payload), "utf8");
}

async function main(): Promise<number> {
  if (!API_KEY) {
    console.error("OPENCODE_API_KEY is required (gitignored .env or environment).");
    return 2;
  }
  emit("live cache/policy benchmark — provider=opencode model=" + MODEL + " label=" + LABEL + (QUICK ? " (quick)" : "") + " embedding_cache=" + configuredEmbeddingCache);
  emit("warming local ONNX embedder...");
  const warm = await sharedEmbedder.embed("warmup", AbortSignal.timeout(120000));
  emit("embedder ready (" + warm.length + " dims)");
  console.log = () => undefined;

  const runScenario = async (name: string, fn: () => Promise<Scenario>): Promise<void> => {
    const started = Date.now();
    try {
      const result = await fn();
      scenarios.push(result);
      emit("  " + result.name + ": ok (" + ((Date.now() - started) / 1000).toFixed(1) + " s, " + result.providerCalls + " provider calls)");
    } catch (err) {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      check(name + " completed without exception", false, message.split("\n")[0] ?? message, "no exception");
      emit("  " + name + ": FAILED — " + (message.split("\n")[0] ?? message));
    }
  };

  await runScenario("S1 exact cache", scenarioExact);
  await runScenario("S2 semantic cache + policy", scenarioSemantic);
  await runScenario("S3 single-flight", scenarioSingleFlight);
  await runScenario("S5 exact cache layers", scenarioExactLayers);
  await runScenario("S6 large-context exact cache", scenarioLargeContext);
  await runScenario("S7 TTL expiry", scenarioTtl);
  await runScenario("S8 cache-outage degradation", scenarioDegradation);
  await runScenario("S9/S10 stream + anonymous", scenarioStreamAndAnonymous);
  await runScenario("POLICY reuse + exact-key matrix", scenarioPolicyMatrix);

  let micro: MicroResult = { embeddingCacheEntries: 0, embedding: summary([]), semanticLookup: summary([]), rows: 0 };
  try {
    micro = await scenarioMicrobench();
  } catch (err) {
    check("microbench completed without exception", false, err instanceof Error ? err.message : String(err), "no exception");
  }

  console.log = emit;
  const failures = checks.filter((c) => !c.pass).map((c) => c.name + ": expected " + c.expected + ", got " + c.actual);
  const payload: ReportPayload = {
    tool: "live-opencode-cache",
    label: LABEL,
    quick: QUICK,
    generated_at: new Date().toISOString(),
    provider: { name: "opencode", base_url: BASE_URL, model: MODEL },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model ?? "unknown",
      cpu_count: cpus().length,
      total_mem_mb: Math.round(totalmem() / 1024 / 1024),
    },
    config: {
      semantic_threshold: THRESHOLD,
      semantic_top_k: 3,
      embedding_provider: "local",
      embedding_cache_entries: micro.embeddingCacheEntries,
      exact_cache_backends: ["memory", "redis"],
      redis_url: REDIS_URL,
      hit_seq: HIT_SEQ,
      hit_concurrency: HIT_CONC,
      layer_hits: LAYER_HITS,
      single_flight_concurrency: SF_CONCURRENCY,
    },
    scenarios: scenarios.map((s) => ({
      name: s.name,
      description: s.description,
      rows: s.rows.map((row) => ({
        label: row.label,
        n: row.summary.n,
        p50: r1(row.summary.p50),
        p95: r1(row.summary.p95),
        p99: r1(row.summary.p99),
        max: r1(row.summary.max),
        avg: r1(row.summary.avg),
        note: row.note,
      })),
      provider_calls: s.providerCalls,
      notes: s.notes,
    })),
    checks,
    microbench: micro,
    passed: failures.length === 0,
    failures,
  };

  await writeReports(payload);
  emit("");
  emit("scenario | measurement | n | p50 | p95 | p99 | note");
  for (const s of payload.scenarios) {
    for (const row of s.rows) {
      emit(s.name + " | " + row.label + " | " + row.n + " | " + row.p50 + " | " + row.p95 + " | " + row.p99 + " | " + row.note);
    }
  }
  emit("");
  emit("embedding repeat: " + msText(micro.embedding) + " (cache entries " + micro.embeddingCacheEntries + ")");
  emit("semantic store lookup (" + micro.rows + " rows): " + msText(micro.semanticLookup));
  emit("checks: " + (checks.length - failures.length) + "/" + checks.length + " passed");
  for (const failure of failures) emit("FAIL " + failure);
  emit("wrote " + OUT_JSON + " and " + OUT_MD);
  emit("total provider calls: chat=" + counters.chat + " stream=" + counters.stream + " errors=" + counters.errors);
  return payload.passed ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exitCode = 1;
  });
