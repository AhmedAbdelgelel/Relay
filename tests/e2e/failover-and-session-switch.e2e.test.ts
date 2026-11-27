import { beforeEach, describe, expect, it } from "vitest";
import { GatewayError } from "../../src/domain/types.js";
import { LocalEmbedding } from "../../src/embeddings/LocalEmbedding.js";
import { KeywordEmbedder, ScriptedProvider, chat, makeApp, sendJson, startFakeUpstream } from "./harness.js";
import { metrics } from "../../src/observability/metrics.js";
import { laneAuth } from "../helpers/lane.js";
import { AnthropicAdapter } from "../../src/providers/AnthropicAdapter.js";
import { OpenAICompatibleProvider } from "../../src/providers/OpenAICompatibleProvider.js";

const lanes = await laneAuth("groq", "opencode", "anthropic", "openai", "mock");

beforeEach(() => metrics.reset());

describe("failover model remapping, cache-control, and mid-session switching", () => {
  it("explicit x-fallback-providers fails over on 503 outage with model remapping and x-fallback-from/model headers", async () => {
    let primaryCalls = 0;
    const groq = new ScriptedProvider("groq", {
      chat: async () => {
        primaryCalls++;
        throw new GatewayError(503, "provider_error", "groq outage", true);
      },
    });
    let seenModel = "";
    const opencode = new OpenAICompatibleProvider({
      name: "opencode",
      baseURL: "https://example.invalid",
      apiKey: "oc_test",
      defaultModel: "deepseek-v4.1-flash-free",
    });
    const upstream = await startFakeUpstream((hit, res) => {
      seenModel = String(hit.body["model"]);
      sendJson(res, 200, {
        id: "oc-fb-1",
        model: seenModel,
        choices: [{ message: { content: "served by fallback opencode" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    });
    const ocLive = new OpenAICompatibleProvider({
      name: "opencode",
      baseURL: upstream.url,
      apiKey: "oc_test",
      defaultModel: "deepseek-v4.1-flash-free",
    });
    void opencode;

    const providers = new Map<string, typeof groq | typeof ocLive>([
      ["groq", groq],
      ["opencode", ocLive],
    ]);
    const { app } = makeApp({
      auth: lanes.auth,
      provider: groq,
      providers,
      env: { FALLBACK_PROVIDERS: "opencode" },
    });

    const first = await chat(app, lanes.laneFor("groq").key, {
      model: "openai/gpt-oss-120b",
      messages: [{ role: "user", content: "explain mutex in rust" }],
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers["x-provider"]).toBe("opencode");
    expect(first.headers["x-fallback"]).toBe("true");
    expect(first.headers["x-fallback-from"]).toBe("groq");
    expect(first.headers["x-fallback-model"]).toBe("deepseek-v4.1-flash-free");
    expect(seenModel).toBe("deepseek-v4.1-flash-free");
    expect(primaryCalls).toBe(3);

    // Replay hits exact cache under the serving fallback adapter without calling either upstream.
    const replay = await chat(app, lanes.laneFor("groq").key, {
      model: "openai/gpt-oss-120b",
      messages: [{ role: "user", content: "explain mutex in rust" }],
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers["x-cache"]).toBe("HIT");
    expect(replay.headers["x-cache-layer"]).toBe("l1-exact");
    expect(upstream.hits.length).toBe(1);

    await upstream.close();
    await app.close();
  });

  it("404 model typos do NOT trip the circuit breaker on /health", async () => {
    const provider = new ScriptedProvider("mock", {
      chat: async (req) => {
        if (req.model === "bad-model") {
          throw new GatewayError(502, "provider_not_found", "404 unknown model", false);
        }
        return { id: "ok", model: req.model, content: "good", usage: { prompt_tokens: 1, completion_tokens: 1 } };
      },
    });
    const { app } = makeApp({ auth: lanes.auth, provider });
    const key = lanes.laneFor("mock").key;
    for (let i = 0; i < 4; i++) {
      const bad = await chat(app, key, { model: "bad-model", messages: [{ role: "user", content: `typo ${i}` }] });
      expect(bad.statusCode).toBe(502);
    }
    const ok = await chat(app, key, { model: "m", messages: [{ role: "user", content: "healthy request" }] });
    expect(ok.statusCode).toBe(200);
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.json<{ breakers: Record<string, { state: string }> }>().breakers["mock"]!.state).toBe("closed");
    await app.close();
  });

  it("mid-session switching across OpenAI -> Anthropic adapts consecutive roles and temperature > 1", async () => {
    const anthropicUpstream = await startFakeUpstream((hit, res) => {
      sendJson(res, 200, {
        id: "ant-switch-1",
        model: hit.body["model"],
        content: [{ type: "text", text: "Switched to Claude smoothly" }],
        usage: { input_tokens: 12, output_tokens: 6 },
      });
    });
    const anthropic = new AnthropicAdapter({
      name: "anthropic",
      baseURL: anthropicUpstream.url,
      apiKey: "sk-ant-test",
      defaultModel: "claude-4",
    });
    const providers = new Map([["anthropic", anthropic]]);
    const { app } = makeApp({ auth: lanes.auth, provider: anthropic, providers });

    const res = await chat(app, lanes.laneFor("anthropic").key, {
      model: "claude-4",
      temperature: 1.5,
      messages: [
        { role: "system", content: "Coding partner" },
        { role: "assistant", content: "Previously on Groq I wrote function foo() {}" },
        { role: "user", content: "First note" },
        { role: "user", content: "Second note: now optimize foo()" },
      ],
    });
    expect(res.statusCode).toBe(200);
    const sent = anthropicUpstream.hits[0]!.body as {
      temperature: number;
      system: string;
      messages: { role: string; content: string }[];
    };
    expect(sent.temperature).toBe(1);
    expect(sent.system).toBe("Coding partner");
    // Must start with user, alternate roles, and merge consecutive user messages.
    expect(sent.messages[0]!.role).toBe("user");
    expect(sent.messages[1]!.role).toBe("assistant");
    expect(sent.messages[2]!.role).toBe("user");
    expect(sent.messages[2]!.content).toBe("First note\n\nSecond note: now optimize foo()");

    await anthropicUpstream.close();
    await app.close();
  });

  it("multi-turn historyFingerprint blocks semantic reuse when prior turns differ, and x-cache-guard explains lexical blocks", async () => {
    const provider = new ScriptedProvider("mock");
    const embedder = new KeywordEmbedder();
    const { app } = makeApp({ auth: lanes.auth, provider, embedder });
    const key = lanes.laneFor("mock").key;

    // Seed session A (turn 1 -> turn 2)
    await chat(app, key, {
      model: "m",
      messages: [
        { role: "user", content: "We are debugging Redis cache." },
        { role: "assistant", content: "Sure, what is the issue?" },
        { role: "user", content: "gateway ttl check for 30 seconds" },
      ],
    });

    // Session B has different turn 1, same turn 2 -> MUST MISS (history-fingerprint-mismatch)
    const otherSession = await chat(app, key, {
      model: "m",
      messages: [
        { role: "user", content: "We are debugging PostgreSQL." },
        { role: "assistant", content: "Sure, what is the issue?" },
        { role: "user", content: "gateway ttl check for 30 seconds" },
      ],
    });
    expect(otherSession.headers["x-cache"]).toBe("MISS");
    expect(otherSession.headers["x-cache-guard"]).toBe("history-fingerprint-mismatch");

    // Same session A, changed numeric value (30 -> 60) -> MUST MISS (numeric-mismatch)
    const numericDrift = await chat(app, key, {
      model: "m",
      messages: [
        { role: "user", content: "We are debugging Redis cache." },
        { role: "assistant", content: "Sure, what is the issue?" },
        { role: "user", content: "gateway ttl check for 60 seconds" },
      ],
    });
    expect(numericDrift.headers["x-cache"]).toBe("MISS");
    expect(numericDrift.headers["x-cache-guard"]).toBe("numeric-mismatch");

    // Same session A, safe paraphrase without numeric drift -> SEMANTIC_HIT
    const safeHit = await chat(app, key, {
      model: "m",
      messages: [
        { role: "user", content: "We are debugging Redis cache." },
        { role: "assistant", content: "Sure, what is the issue?" },
        { role: "user", content: "gateway ttl check for 30 seconds please" },
      ],
    });
    expect(safeHit.headers["x-cache"]).toBe("SEMANTIC_HIT");
    expect(safeHit.headers["x-cache-layer"]).toBe("l2-semantic");

    // x-cache-control: no-cache bypasses cache read even for an identical prompt
    const bypassed = await chat(
      app,
      key,
      {
        model: "m",
        messages: [
          { role: "user", content: "We are debugging Redis cache." },
          { role: "assistant", content: "Sure, what is the issue?" },
          { role: "user", content: "gateway ttl check for 30 seconds" },
        ],
      },
      { "x-cache-control": "no-cache" },
    );
    expect(bypassed.headers["x-cache"]).toBe("MISS");
    expect(bypassed.headers["x-cache-layer"]).toBe("none");

    void LocalEmbedding;
    await app.close();
  });
});
