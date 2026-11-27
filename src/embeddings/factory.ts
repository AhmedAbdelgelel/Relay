
import type { GatewayConfig } from "../infrastructure/config.js";
import type { EmbeddingProvider } from "./EmbeddingProvider.js";
import { CachedEmbedding } from "./CachedEmbedding.js";
import { GeminiEmbedding } from "./GeminiEmbedding.js";
import { LocalEmbedding } from "./LocalEmbedding.js";
import { MockEmbedding } from "./MockEmbedding.js";
import { OllamaEmbedding } from "./OllamaEmbedding.js";

function baseEmbedder(cfg: GatewayConfig): EmbeddingProvider {
  switch (cfg.embeddingProvider) {
    case "gemini":
      return new GeminiEmbedding({
        apiKey: cfg.geminiApiKey,
        model: cfg.embeddingModel || undefined,
      });
    case "ollama":
      return new OllamaEmbedding({
        baseUrl: cfg.ollamaBaseUrl.replace(/\/v1$/, ""),
        model: cfg.embeddingModel || undefined,
      });
    case "local":
      return new LocalEmbedding({ model: cfg.embeddingModel || undefined });
    case "mock":
      return new MockEmbedding();
  }
}

export function createEmbedderFromEnv(cfg: GatewayConfig): EmbeddingProvider {
  const base = baseEmbedder(cfg);
  const entries = cfg.embeddingCacheEntries ?? 512;
  if (!Number.isFinite(entries) || entries <= 0) return base;
  return new CachedEmbedding(base, { maxEntries: Math.floor(entries) });
}
