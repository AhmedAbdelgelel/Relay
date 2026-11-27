
import type { FastifyInstance } from "fastify";
import type { GatewayConfig } from "../../infrastructure/config.js";
import type { ProviderAdapter } from "../../providers/ProviderAdapter.js";
import { GROQ_FREE_MODELS, OPENCODE_GO_MODELS, OPENCODE_ZEN_FREE_MODELS } from "../../providers/factory.js";
import type { BreakerStatus, TargetBreaker } from "../../routing/fallback.js";

export interface ProviderStatus {
  id: string;
  label: string;
  endpoint: string;
  models: string[];
  configured: boolean;
  active: boolean;
  health?: BreakerStatus;
}

const LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google",
  ollama: "Ollama-local",
  openrouter: "OpenRouter",
  opencode: "OpenCode Go / Zen",
  groq: "Groq",
  mock: "Mock",
};

export function buildProviderStatus(
  cfg: GatewayConfig,
  providers: Map<string, ProviderAdapter>,
  breaker?: TargetBreaker,
): ProviderStatus[] {
  const openCodeModels = [...new Set([cfg.openCodeModel || "deepseek-v4.1-flash", ...OPENCODE_ZEN_FREE_MODELS, ...OPENCODE_GO_MODELS])];
  const groqModels = [...new Set([cfg.groqModel || "openai/gpt-oss-120b", ...GROQ_FREE_MODELS])];
  const defs: { id: string; endpoint: string; models: string[]; configured: boolean }[] = [
    { id: "openai", endpoint: cfg.openaiBaseUrl, models: [cfg.openaiModel], configured: cfg.openaiApiKey !== "" },
    { id: "anthropic", endpoint: cfg.anthropicBaseUrl, models: [cfg.anthropicModel], configured: cfg.anthropicApiKey !== "" },
    { id: "gemini", endpoint: cfg.geminiBaseUrl, models: [cfg.geminiModel], configured: cfg.geminiApiKey !== "" },
    { id: "ollama", endpoint: cfg.ollamaBaseUrl, models: [cfg.ollamaModel], configured: true },
    { id: "openrouter", endpoint: cfg.openRouterBaseUrl, models: [cfg.openRouterModel], configured: cfg.openRouterKey !== "" },
    { id: "opencode", endpoint: cfg.openCodeBaseUrl || "https://opencode.ai/inference/go/openai/v1", models: openCodeModels, configured: (cfg.openCodeApiKey ?? "") !== "" },
    { id: "groq", endpoint: cfg.groqBaseUrl || "https://api.groq.com/openai/v1", models: groqModels, configured: (cfg.groqApiKey ?? "") !== "" },
    ...(cfg.provider === "mock"
      ? [{ id: "mock", endpoint: "in-process", models: ["mock"], configured: true }]
      : []),
  ];
  return defs.map((d) => ({
    id: d.id,
    label: LABELS[d.id] ?? d.id,
    endpoint: d.endpoint,
    models: d.models,
    configured: d.configured && providers.has(d.id),
    active: cfg.provider === d.id,
    ...(breaker ? { health: breaker.status(d.id) } : {}),
  }));
}

export function registerProviderRoutes(
  app: FastifyInstance,
  cfg: GatewayConfig,
  providers: Map<string, ProviderAdapter>,
  breaker?: TargetBreaker,
): void {
  app.get("/providers", async () => buildProviderStatus(cfg, providers, breaker));
}
