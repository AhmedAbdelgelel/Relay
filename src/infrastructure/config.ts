
export const PROVIDER_NAMES = ["mock", "gemini", "ollama", "openai", "anthropic", "openrouter", "opencode", "groq"] as const;

export type ProviderName = (typeof PROVIDER_NAMES)[number];

export type EmbeddingProviderName = "mock" | "gemini" | "ollama" | "local";

export type SemanticStoreName = "memory" | "pgvector";

export interface SeedApiKey {
  tenant: string;
  provider: ProviderName;
  name: string;
  key: string;
}

export interface GatewayConfig {
  port: number;
  provider: ProviderName;
  upstreamTimeoutMs: number;
  geminiApiKey: string;
  geminiModel: string;
  geminiBaseUrl: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicBaseUrl: string;
  anthropicModel: string;
  openRouterKey: string;
  openRouterBaseUrl: string;
  openRouterModel: string;
  /**
   * OpenCode Go / Zen (OpenAI-compatible inference).
   * Optional so externally-built GatewayConfig literals stay valid; the
   * factory treats undefined/empty as "not configured".
   */
  openCodeApiKey?: string;
  openCodeBaseUrl?: string;
  openCodeModel?: string;
  openCodeZenBaseUrl?: string;
  /** Groq (OpenAI-compatible fast LPU inference, generous free tier). */
  groqApiKey?: string;
  groqBaseUrl?: string;
  groqModel?: string;
  /** Optional ordered fallback provider list (e.g. ["groq", "opencode"]). */
  fallbackProviders?: string[];
  /** Answer-critical lexical & history guard for semantic cache hits (default true). */
  semanticLexicalGuard?: boolean;
  redisUrl: string;
  cacheTtlSec: number;
  cacheEnabled: boolean;
  embeddingProvider: EmbeddingProviderName;
  embeddingModel: string;
  /**
   * Bounded LRU size for the embedding cache in front of the semantic layer.
   * 0 disables the wrapper; undefined is treated as the default 512 so
   * externally-built GatewayConfig literals stay valid.
   */
  embeddingCacheEntries?: number;
  semanticEnabled: boolean;
  semanticThreshold: number;
  semanticTopK: number;
  semanticTtlSec: number;
  semanticStore: SemanticStoreName;
  databaseUrl: string;
  savedUsdPer1kTokens: number;
  gatewayApiKeys: SeedApiKey[];
  credEncKey: string;
  /**
   * SSRF opt-in: allow tenant-supplied provider base_urls that resolve to
   * loopback/private/link-local addresses (e.g. a self-hosted Ollama on
   * 127.0.0.1 or 10.x). Default deny (absent or false). Optional so
   * externally-built GatewayConfig literals stay valid; treat undefined as
   * false (see providerUrlPolicy() in src/api/routes/baseUrl.ts).
   */
  allowPrivateProviderUrls?: boolean;
  /** CORS origin for `/health`, `/metrics`, `/providers`, `/v1/chat/completions`. Default "*". */
  corsOrigin?: string;
  /** Per-IP per-minute limit on `POST /v1/register` (`0` disables). Default 60. */
  registerRateLimitPerMin?: number;
  /**
   * Opt-in for local/self-hosted setups: allow anonymous `x-provider-key: tryout`
   * requests from the Playground to use the gateway's configured provider key.
   * Default `false` so unauthenticated callers cannot spend operator keys in production.
   */
  allowTryoutServerKey?: boolean;
}

function str(env: NodeJS.ProcessEnv, name: string, fallback = ""): string {
  return env[name] ?? fallback;
}

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number; got "${raw}"`);
  }
  return n;
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const n = num(env, name, fallback);
  if (!Number.isInteger(n)) {
    throw new Error(`${name} must be a positive integer; got "${env[name]}"`);
  }
  return n;
}

function frac(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) {
    throw new Error(`${name} must be a number in (0, 1); got "${raw}"`);
  }
  return n;
}

function nonNegative(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${name} must be a non-negative number; got "${raw}"`);
  }
  return n;
}

function nonNegativeInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const n = nonNegative(env, name, fallback);
  if (!Number.isInteger(n)) {
    throw new Error(`${name} must be a non-negative integer; got "${env[name]}"`);
  }
  return n;
}

function seedApiKeys(raw: string): SeedApiKey[] {
  if (raw.trim() === "") return [];
  return raw.split(",").flatMap((entry) => {
    if (entry.trim() === "") return [];
    const parts = entry.split(":");
    if (parts.length < 4) {
      throw new Error(`GATEWAY_API_KEYS entry must be tenant:provider:name:key, got "${entry.trim()}"`);
    }
    const tenant = parts[0]!.trim();
    const provider = parts[1]!.trim().toLowerCase();
    const name = parts[2]!.trim();
    const key = parts.slice(3).join(":").trim();
    if (!tenant || !provider || !name || !key) {
      throw new Error(`GATEWAY_API_KEYS entry must be tenant:provider:name:key with no empty part, got "${entry.trim()}"`);
    }
    if (!(PROVIDER_NAMES as readonly string[]).includes(provider)) {
      throw new Error(`GATEWAY_API_KEYS provider must be one of ${PROVIDER_NAMES.join("|")}, got "${provider}"`);
    }
    return [{ tenant, provider: provider as ProviderName, name, key }];
  });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const provider = (env["PROVIDER"] ?? "mock").toLowerCase() as ProviderName;
  if (!(PROVIDER_NAMES as readonly string[]).includes(provider)) {
    throw new Error(`PROVIDER must be one of ${PROVIDER_NAMES.join("|")}, got "${provider}"`);
  }
  const embeddingProvider = (env["EMBEDDING_PROVIDER"] ?? "mock").toLowerCase() as EmbeddingProviderName;
  if (!["mock", "gemini", "ollama", "local"].includes(embeddingProvider)) {
    throw new Error(`EMBEDDING_PROVIDER must be one of mock|gemini|ollama|local, got "${embeddingProvider}"`);
  }
  const semanticStore = (env["SEMANTIC_STORE"] ?? "memory").toLowerCase() as SemanticStoreName;
  if (!["memory", "pgvector"].includes(semanticStore)) {
    throw new Error(`SEMANTIC_STORE must be one of memory|pgvector, got "${semanticStore}"`);
  }
  const databaseUrl = str(env, "DATABASE_URL");
  const credEncKey = str(env, "CRED_ENC_KEY");
  if (databaseUrl && !credEncKey) {
    throw new Error("CRED_ENC_KEY is required when DATABASE_URL is set (provider keys are stored encrypted)");
  }
  return {
    port: positiveInt(env, "PORT", 3000),
    provider,
    upstreamTimeoutMs: num(env, "UPSTREAM_TIMEOUT_MS", 25000),
    geminiApiKey: str(env, "GEMINI_API_KEY"),
    geminiModel: str(env, "GEMINI_MODEL", "gemini-3.6-flash"),
    geminiBaseUrl: str(env, "GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai"),
    ollamaBaseUrl: str(env, "OLLAMA_BASE_URL", "http://localhost:11434/v1"),
    ollamaModel: str(env, "OLLAMA_MODEL", "llama3.1:8b"),
    openaiApiKey: str(env, "OPENAI_API_KEY"),
    openaiBaseUrl: str(env, "OPENAI_BASE_URL", "https://api.openai.com/v1"),
    openaiModel: str(env, "OPENAI_MODEL", "gpt-4o-mini"),
    anthropicApiKey: str(env, "ANTHROPIC_API_KEY"),
    anthropicBaseUrl: str(env, "ANTHROPIC_BASE_URL", "https://api.anthropic.com"),
    anthropicModel: str(env, "ANTHROPIC_MODEL", "claude-4"),
    openRouterKey: str(env, "OPEN_ROUTER_KEY"),
    openRouterBaseUrl: str(env, "OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"),
    openRouterModel: str(env, "OPENROUTER_MODEL", "cohere/north-mini-code:free"),
    openCodeApiKey: str(env, "OPENCODE_API_KEY"),
    openCodeBaseUrl: str(env, "OPENCODE_BASE_URL", "https://opencode.ai/inference/go/openai/v1"),
    openCodeModel: str(env, "OPENCODE_MODEL", "deepseek-v4.1-flash"),
    openCodeZenBaseUrl: str(env, "OPENCODE_ZEN_BASE_URL", "https://opencode.ai/zen/v1"),
    groqApiKey: str(env, "GROQ_API_KEY"),
    groqBaseUrl: str(env, "GROQ_BASE_URL", "https://api.groq.com/openai/v1"),
    groqModel: str(env, "GROQ_MODEL", "openai/gpt-oss-120b"),
    fallbackProviders: str(env, "FALLBACK_PROVIDERS")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s !== ""),
    redisUrl: str(env, "REDIS_URL"),
    cacheTtlSec: num(env, "CACHE_TTL_S", 3600),
    cacheEnabled: bool(env, "CACHE_ENABLED", true),
    embeddingProvider,
    embeddingModel: str(env, "EMBEDDING_MODEL"),
    embeddingCacheEntries: nonNegativeInt(env, "EMBEDDING_CACHE_ENTRIES", 512),
    semanticEnabled: bool(env, "SEMANTIC_ENABLED", true),
    semanticThreshold: frac(env, "SEMANTIC_THRESHOLD", 0.95),
    semanticTopK: positiveInt(env, "SEMANTIC_TOP_K", 3),
    semanticTtlSec: num(env, "SEMANTIC_TTL_S", 3600),
    semanticLexicalGuard: bool(env, "SEMANTIC_LEXICAL_GUARD", true),
    semanticStore,
    databaseUrl,
    savedUsdPer1kTokens: nonNegative(env, "SAVED_USD_PER_1K_TOKENS", 0),
    gatewayApiKeys: seedApiKeys(str(env, "GATEWAY_API_KEYS")),
    credEncKey,
    allowPrivateProviderUrls: bool(env, "ALLOW_PRIVATE_PROVIDER_URLS", false),
    corsOrigin: str(env, "CORS_ORIGIN", "*"),
    registerRateLimitPerMin: nonNegativeInt(env, "REGISTER_RATE_LIMIT_PER_MIN", 60),
    allowTryoutServerKey: bool(env, "ALLOW_TRYOUT_SERVER_KEY", false),
  };
}
