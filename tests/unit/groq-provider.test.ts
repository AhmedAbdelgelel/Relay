import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/infrastructure/config.js";
import { redactSecrets } from "../../src/infrastructure/errors.js";
import {
  createProviderFromEnv,
  createProvidersFromEnv,
  defaultEndpointFor,
  providerRequiresKey,
  providerWithKey,
  routeProviderName,
} from "../../src/providers/factory.js";

describe("Groq provider & OpenCode Zen free routing", () => {
  it("loads Groq defaults and overrides from env", () => {
    const defaults = loadConfig({});
    expect(defaults.groqApiKey).toBe("");
    expect(defaults.groqBaseUrl).toBe("https://api.groq.com/openai/v1");
    expect(defaults.groqModel).toBe("openai/gpt-oss-120b");

    const cfg = loadConfig({
      PROVIDER: "groq",
      GROQ_API_KEY: "gsk_test_0000000000000000",
      GROQ_MODEL: "qwen/qwen3.8-27b",
      FALLBACK_PROVIDERS: "opencode, gemini",
      SEMANTIC_LEXICAL_GUARD: "false",
    });
    expect(cfg.provider).toBe("groq");
    expect(cfg.groqModel).toBe("qwen/qwen3.8-27b");
    expect(cfg.fallbackProviders).toEqual(["opencode", "gemini"]);
    expect(cfg.semanticLexicalGuard).toBe(false);

    const adapter = createProviderFromEnv(cfg);
    expect(adapter.name).toBe("groq");
    expect(adapter.configured).toBe(true);
    expect(adapter.defaultModel).toBe("qwen/qwen3.8-27b");
    expect(providerRequiresKey("groq")).toBe(true);
    expect(defaultEndpointFor("groq", cfg)).toBe("https://api.groq.com/openai/v1");
    expect(providerWithKey("groq", "gsk_tenant", cfg).name).toBe("groq");
    expect(createProvidersFromEnv(cfg).has("groq")).toBe(true);
  });

  it("routes Groq models and OpenCode Zen free models without breaking :free OpenRouter routing", () => {
    expect(routeProviderName("openai/gpt-oss-120b")).toBe("groq");
    expect(routeProviderName("openai/gpt-oss-20b")).toBe("groq");
    expect(routeProviderName("qwen/qwen3.8-27b")).toBe("groq");
    expect(routeProviderName("allam-2-7b")).toBe("groq");
    expect(routeProviderName("groq/openai/gpt-oss-120b")).toBe("groq");

    // OpenRouter `:free` suffix keeps precedence over Groq/OpenCode prefixes.
    expect(routeProviderName("qwen/qwen3.8-27b:free")).toBe("openrouter");
    expect(routeProviderName("deepseek/deepseek-v4.1-flash:free")).toBe("openrouter");

    // OpenCode Zen free models
    expect(routeProviderName("big-pickle")).toBe("opencode");
    expect(routeProviderName("deepseek-v4.1-flash-free")).toBe("opencode");
    expect(routeProviderName("beam-free")).toBe("opencode");
    expect(routeProviderName("flint-40b-free")).toBe("opencode");
  });

  it("redacts gsk_ keys in error messages", () => {
    const out = redactSecrets("upstream rejected Bearer gsk_ABCDEFGHIJKLMNOPQRST123456");
    expect(out).not.toContain("gsk_ABCDEFGHIJKLMNOPQRST123456");
    expect(out).toContain("[redacted]");
  });
});
