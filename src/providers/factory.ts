
import type { GatewayConfig } from "../infrastructure/config.js";
import { AnthropicAdapter } from "./AnthropicAdapter.js";
import { MockProvider } from "./MockProvider.js";
import { OpenAICompatibleProvider } from "./OpenAICompatibleProvider.js";
import type { ProviderAdapter } from "./ProviderAdapter.js";

const OPENCODE_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
const OPENCODE_MODEL = "deepseek-v4.1-flash";
const OPENCODE_HEADERS = {
  "User-Agent": "relay-gateway/0.1",
  // OpenCode Go requires a stable session id for routing. Relay has no
  // conversation abstraction, so one gateway process uses one session.
  "x-opencode-session": "relay-gateway",
};

/**
 * OpenCode Go model ids returned by GET /inference/go/openai/v1/models
 * (2026-11-17). The vendor-prefixed ids in that list (gpt-*, claude-*,
 * gemini-*) are deliberately omitted: Relay's prefix router sends those to
 * their own vendor, so advertising them under opencode would promise a route
 * this gateway does not have. Everything here falls through to the active
 * provider (opencode) or routes explicitly by the deepseek-* prefix.
 */
export const OPENCODE_GO_MODELS: readonly string[] = [
  "deepseek-v4.1-flash",
  "deepseek-v4-pro",
  "glm-5.2",
  "glm-5.3",
  "glm-5.3-flash",
  "grok-4.7",
  "muse-spark-1.2-contributor",
  "muse-spark-1.3-contributor",
  "hy3",
  "hy4",
  "hy4-preview",
  "hy4-flash-free",
  "kimi-k2.7-code",
  "kimi-k3",
  "kimi-k3.1-pro",
  "mimo-v2.6-flash",
  "mimo-v2.6-pro",
  "minimax-m3",
  "minimax-m3.1-flash",
  "longcat-2.0",
  "longcat-2.5-free",
  "step-5-preview",
  "beam-free",
  "qwen3.7-plus",
  "qwen3.8-flash",
  "qwen3.8-max",
  "qwen4-max",
  "iceman-contributor-free",
];

export const GROQ_FREE_MODELS: readonly string[] = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
  "allam-2-7b",
];

export const OPENCODE_ZEN_FREE_MODELS: readonly string[] = [
  "big-pickle",
  "deepseek-v4.1-flash-free",
  "mimo-v2.6-flash-free",
  "beam-free",
  "flint-40b-free",
  "hy4-flash-free",
  "iceman-free",
  "jev-1.13-free",
  "nemotron-3.5-lightning-free",
  "nemotron-3.5-super-vl-free",
];

function openCodeAdapter(cfg: GatewayConfig, apiKey: string, baseURL?: string | null): ProviderAdapter {
  return new OpenAICompatibleProvider({
    name: "opencode",
    baseURL: baseURL && baseURL.trim() !== "" ? baseURL.trim() : cfg.openCodeBaseUrl || OPENCODE_BASE_URL,
    apiKey,
    defaultModel: cfg.openCodeModel || OPENCODE_MODEL,
    extraHeaders: OPENCODE_HEADERS,
  });
}

function groqAdapter(cfg: GatewayConfig, apiKey: string, baseURL?: string | null): ProviderAdapter {
  return new OpenAICompatibleProvider({
    name: "groq",
    baseURL: baseURL && baseURL.trim() !== "" ? baseURL.trim() : cfg.groqBaseUrl || "https://api.groq.com/openai/v1",
    apiKey,
    defaultModel: cfg.groqModel || "openai/gpt-oss-120b",
    stripModelPrefix: "groq/",
  });
}

export function createProviderFromEnv(cfg: GatewayConfig, mockOverrides?: { delayMs?: number }): ProviderAdapter {
  switch (cfg.provider) {
    case "mock":
      return new MockProvider({ delayMs: mockOverrides?.delayMs ?? 0 });
    case "gemini": {
      if (!cfg.geminiApiKey) throw new Error("GEMINI_API_KEY is required when PROVIDER=gemini");
      return new OpenAICompatibleProvider({
        name: "gemini",
        baseURL: cfg.geminiBaseUrl,
        apiKey: cfg.geminiApiKey,
        defaultModel: cfg.geminiModel,
      });
    }
    case "ollama":
      return new OpenAICompatibleProvider({
        name: "ollama",
        baseURL: cfg.ollamaBaseUrl,
        apiKey: "",
        defaultModel: cfg.ollamaModel,
      });
    case "openai": {
      if (!cfg.openaiApiKey) throw new Error("OPENAI_API_KEY is required when PROVIDER=openai");
      return new OpenAICompatibleProvider({
        name: "openai",
        baseURL: cfg.openaiBaseUrl,
        apiKey: cfg.openaiApiKey,
        defaultModel: cfg.openaiModel,
      });
    }
    case "anthropic": {
      if (!cfg.anthropicApiKey) throw new Error("ANTHROPIC_API_KEY is required when PROVIDER=anthropic");
      return new AnthropicAdapter({
        name: "anthropic",
        baseURL: cfg.anthropicBaseUrl,
        apiKey: cfg.anthropicApiKey,
        defaultModel: cfg.anthropicModel,
      });
    }
    case "openrouter": {
      return new OpenAICompatibleProvider({
        name: "openrouter",
        baseURL: cfg.openRouterBaseUrl,
        apiKey: cfg.openRouterKey,
        defaultModel: cfg.openRouterModel,
      });
    }
    case "opencode":
      return openCodeAdapter(cfg, cfg.openCodeApiKey ?? "");
    case "groq":
      return groqAdapter(cfg, cfg.groqApiKey ?? "");
  }
}

export function createProvidersFromEnv(cfg: GatewayConfig): Map<string, ProviderAdapter> {
  const map = new Map<string, ProviderAdapter>();
  // The in-process mock is a stand-in for an LLM, not a serving provider: a
  // non-mock deployment must never expose it, because the fallback chain
  // iterates this map. Live-reproduced bug: with PROVIDER=openrouter and a
  // failing/rate-limited upstream, the chain reached "mock" and answered 200
  // with `x-fallback:true` plus fabricated mock-echo content. Only the active
  // mock dev default may register the mock adapter; no model prefix routes to
  // it, so excluding it never affects prefix routing.
  if (cfg.provider === "mock") map.set("mock", new MockProvider());
  // Ollama needs no key and is routable through llama*/nomic* model prefixes,
  // so it stays available as a target; a dead endpoint fails fast.
  map.set("ollama", new OpenAICompatibleProvider({
    name: "ollama",
    baseURL: cfg.ollamaBaseUrl,
    apiKey: "",
    defaultModel: cfg.ollamaModel,
  }));
  if (cfg.geminiApiKey) {
    map.set("gemini", new OpenAICompatibleProvider({
      name: "gemini",
      baseURL: cfg.geminiBaseUrl,
      apiKey: cfg.geminiApiKey,
      defaultModel: cfg.geminiModel,
    }));
  }
  if (cfg.openaiApiKey) {
    map.set("openai", new OpenAICompatibleProvider({
      name: "openai",
      baseURL: cfg.openaiBaseUrl,
      apiKey: cfg.openaiApiKey,
      defaultModel: cfg.openaiModel,
    }));
  }
  if (cfg.anthropicApiKey) {
    map.set("anthropic", new AnthropicAdapter({
      name: "anthropic",
      baseURL: cfg.anthropicBaseUrl,
      apiKey: cfg.anthropicApiKey,
      defaultModel: cfg.anthropicModel,
    }));
  }
  // OpenRouter needs an account key even for `:free` models; without one it
  // must not appear as a configured target (requests get an actionable
  // provider_key_missing 401 from the pre-check instead).
  if (cfg.openRouterKey) {
    map.set("openrouter", new OpenAICompatibleProvider({
      name: "openrouter",
      baseURL: cfg.openRouterBaseUrl,
      apiKey: cfg.openRouterKey,
      defaultModel: cfg.openRouterModel,
    }));
  }
  // OpenCode Go (paid DeepSeek models by default) needs an API key; without
  // one it stays an unconfigured provider option that tenants can connect.
  if (cfg.openCodeApiKey) map.set("opencode", openCodeAdapter(cfg, cfg.openCodeApiKey));
  if (cfg.groqApiKey) map.set("groq", groqAdapter(cfg, cfg.groqApiKey));
  return map;
}

/**
 * Pure routing rule: model id → provider name, or null when no prefix/pattern
 * matches (the default provider serves those). Extracted so the chat route can
 * look up a tenant credential for the routed provider even when the operator
 * did not configure that provider from env.
 */
export function routeProviderName(model: string): string | null {
  const m = (model || "").toLowerCase();
  if (m.startsWith("gpt-")) return "openai";
  if (m.startsWith("claude-")) return "anthropic";
  if (m.startsWith("gemini-")) return "gemini";
  if (m.startsWith("llama") || m.startsWith("nomic")) return "ollama";
  if (m.startsWith("openrouter/") || m.endsWith(":free")) return "openrouter";
  // Groq free-tier and hosted open-weight models.
  if (m.startsWith("groq/") || m.startsWith("openai/gpt-oss-") || m.startsWith("qwen/qwen3.8-") || m.startsWith("allam-")) {
    return "groq";
  }
  // OpenCode Go / Zen free & hosted model ids route to OpenCode.
  if (m.startsWith("deepseek-") || m.startsWith("opencode/") || m === "big-pickle" || m.endsWith("-free")) {
    return "opencode";
  }
  return null;
}

export function providerForModel(
  model: string,
  providers: Map<string, ProviderAdapter>,
  fallback: ProviderAdapter,
): ProviderAdapter {
  const name = routeProviderName(model);
  return (name ? providers.get(name) : undefined) ?? fallback;
}

/** Providers whose upstream rejects unauthenticated calls. */
const AUTH_PROVIDERS = new Set(["openai", "anthropic", "gemini", "openrouter", "opencode", "groq"]);

export function providerRequiresKey(name: string): boolean {
  return AUTH_PROVIDERS.has(name);
}

/** The gateway's configured endpoint for a provider. */
export function defaultEndpointFor(name: string, cfg: GatewayConfig): string {
  switch (name) {
    case "gemini":
      return cfg.geminiBaseUrl;
    case "openai":
      return cfg.openaiBaseUrl;
    case "anthropic":
      return cfg.anthropicBaseUrl;
    case "ollama":
      return cfg.ollamaBaseUrl;
    case "openrouter":
      return cfg.openRouterBaseUrl;
    case "opencode":
      return cfg.openCodeBaseUrl || OPENCODE_BASE_URL;
    case "groq":
      return cfg.groqBaseUrl || "https://api.groq.com/openai/v1";
    case "mock":
      return "in-process";
    default:
      return "";
  }
}

export function providerWithKey(
  name: string,
  apiKey: string,
  cfg: GatewayConfig,
  baseUrl?: string | null,
): ProviderAdapter {
  const url = (fallback: string): string => (baseUrl && baseUrl.trim() !== "" ? baseUrl.trim() : fallback);
  switch (name) {
    case "mock":
      return new MockProvider();
    case "gemini":
      return new OpenAICompatibleProvider({ name, baseURL: url(cfg.geminiBaseUrl), apiKey, defaultModel: cfg.geminiModel });
    case "ollama":
      return new OpenAICompatibleProvider({ name, baseURL: url(cfg.ollamaBaseUrl), apiKey: "", defaultModel: cfg.ollamaModel });
    case "openai":
      return new OpenAICompatibleProvider({ name, baseURL: url(cfg.openaiBaseUrl), apiKey, defaultModel: cfg.openaiModel });
    case "anthropic":
      return new AnthropicAdapter({ name, baseURL: url(cfg.anthropicBaseUrl), apiKey, defaultModel: cfg.anthropicModel });
    case "openrouter":
      return new OpenAICompatibleProvider({ name, baseURL: url(cfg.openRouterBaseUrl), apiKey, defaultModel: cfg.openRouterModel });
    case "opencode":
      return openCodeAdapter(cfg, apiKey, baseUrl);
    case "groq":
      return groqAdapter(cfg, apiKey, baseUrl);
    default:
      throw new Error(`providerWithKey: unknown provider "${name}"`);
  }
}
