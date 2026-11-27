import type { ProviderStatus } from "@/lib/types";

export type ProviderCatalogEntry = Omit<ProviderStatus, "configured" | "active">;

/**
 * Static catalog for the offline fallback (rough edge #15: the fallback used
 * to invent its own provider ids). These mirror the live ids and metadata:
 * labels come from src/api/routes/providers.ts, endpoints/models from the
 * defaults in src/infrastructure/config.ts — openai, anthropic, gemini,
 * ollama, openrouter, mock, in that order.
 */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: "openai",
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1",
    models: ["gpt-4o-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    endpoint: "https://api.anthropic.com",
    models: ["claude-4"],
  },
  {
    id: "gemini",
    label: "Google",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-3.6-flash"],
  },
  {
    id: "ollama",
    label: "Ollama-local",
    endpoint: "http://localhost:11434/v1",
    models: ["llama3.1:8b"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    models: ["cohere/north-mini-code:free"],
  },
  {
    id: "groq",
    label: "Groq",
    endpoint: "https://api.groq.com/openai/v1",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b", "allam-2-7b"],
  },
  {
    id: "opencode",
    label: "OpenCode Go / Zen",
    endpoint: "https://opencode.ai/inference/go/openai/v1",
    models: [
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
      "deepseek-v4.1-flash",
      "deepseek-v4-pro",
      "glm-5.2",
      "glm-5.3",
      "glm-5.3-flash",
      "grok-4.7",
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
      "qwen3.7-plus",
      "qwen3.8-flash",
      "qwen3.8-max",
      "qwen4-max",
      "iceman-contributor-free",
    ],
  },
  {
    id: "mock",
    label: "Mock",
    endpoint: "in-process",
    models: ["mock"],
  },
];
