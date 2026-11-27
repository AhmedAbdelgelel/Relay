/**
 * Reasoning passthrough contract (gateway level).
 *
 * Reasoning models report how they reached an answer (DeepSeek's
 * `reasoning_content`, OpenRouter's `reasoning`, Anthropic thinking blocks).
 * The gateway must keep that process visible instead of silently dropping it:
 *
 *   - non-stream: choices[0].message.reasoning_content on MISS and on HITs;
 *   - reasoning survives the exact cache (a repeat shows the original trace);
 *   - stream: dedicated `delta.reasoning_content` frames ahead of content;
 *   - answer content stays markdown-normalized, reasoning does not;
 *   - providers that do not reason keep the exact response shape (no key).
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { ChatRequest, ChatResponse } from "../../src/domain/types.js";
import type { StreamChunk } from "../../src/providers/ProviderAdapter.js";
import { metrics } from "../../src/observability/metrics.js";
import { laneAuth } from "../helpers/lane.js";
import { chat, json, makeApp, parseSSE, ScriptedProvider } from "./harness.js";

const lanes = await laneAuth("mock");
const key = () => lanes.laneFor("mock").key;

const REASONING = "Plan: parse the question, check the cache, answer briefly.";
const ANSWER = "**42** is the answer.";

function reasoningProvider(): ScriptedProvider {
  return new ScriptedProvider("mock", {
    chat: async (req: ChatRequest): Promise<ChatResponse> => ({
      id: "scripted-reasoning",
      model: req.model,
      content: ANSWER,
      reasoning: REASONING,
      usage: { prompt_tokens: 12, completion_tokens: 6 },
    }),
  });
}

interface MessageResponse {
  choices: { message: { content: string; reasoning_content?: string } }[];
}

const body = (content: string) => ({
  model: "m",
  messages: [{ role: "user", content }],
});

beforeEach(() => metrics.reset());

describe("non-stream reasoning", () => {
  it("returns reasoning_content next to the normalized answer", async () => {
    const provider = reasoningProvider();
    const { app } = makeApp({ auth: lanes.auth, provider });
    const res = await chat(app, key(), body("what is the answer?"));
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-cache"]).toBe("MISS");

    const parsed = json<MessageResponse>(res);
    // Answer content is normalized (markdown stripped)...
    expect(parsed.choices[0]!.message.content).toBe("42 is the answer.");
    // ...while the reasoning trace is preserved verbatim.
    expect(parsed.choices[0]!.message.reasoning_content).toBe(REASONING);
    await app.close();
  });

  it("keeps reasoning on an exact HIT without calling the provider twice", async () => {
    const provider = reasoningProvider();
    const { app } = makeApp({ auth: lanes.auth, provider });
    const first = await chat(app, key(), body("cache the reasoning"));
    const second = await chat(app, key(), body("cache the reasoning"));
    expect(first.headers["x-cache"]).toBe("MISS");
    expect(second.headers["x-cache"]).toBe("HIT");
    expect(json<MessageResponse>(second).choices[0]!.message.reasoning_content).toBe(REASONING);
    expect(provider.calls).toBe(1);
    await app.close();
  });

  it("omits the field entirely for providers that do not reason", async () => {
    const provider = new ScriptedProvider("mock", {
      chat: async (req: ChatRequest) => ({
        id: "plain",
        model: req.model,
        content: "plain answer",
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    });
    const { app } = makeApp({ auth: lanes.auth, provider });
    const res = await chat(app, key(), body("no reasoning"));
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("reasoning_content");
    expect(json<MessageResponse>(res).choices[0]!.message.content).toBe("plain answer");
    await app.close();
  });
});

describe("stream reasoning", () => {
  it("emits reasoning frames before content frames and keeps both streams separate", async () => {
    const provider = new ScriptedProvider("mock", {
      stream: async function* (req: ChatRequest): AsyncIterable<StreamChunk> {
        yield { delta: "", reasoningDelta: "step one. " };
        yield { delta: "", reasoningDelta: "step two." };
        yield { delta: "final " };
        yield { delta: "answer" };
        yield { delta: "", usage: { prompt_tokens: 7, completion_tokens: 3 } };
      },
    });
    const { app } = makeApp({ auth: lanes.auth, provider });
    const res = await chat(app, key(), { ...body("stream reasoning"), stream: true });
    expect(res.statusCode).toBe(200);

    const { frames, done } = parseSSE(res.body);
    expect(done).toBe(true);
    const deltas = frames
      .map((f) => f["choices"] as { delta?: { content?: string; reasoning_content?: string } }[] | undefined)
      .map((choices) => choices?.[0]?.delta)
      .filter((d): d is { content?: string; reasoning_content?: string } => Boolean(d));

    expect(deltas.map((d) => d.reasoning_content ?? "").join("")).toBe("step one. step two.");
    expect(deltas.map((d) => d.content ?? "").join("")).toBe("final answer");
    // Reasoning frames arrive before the first content frame.
    const firstContent = deltas.findIndex((d) => (d.content ?? "") !== "");
    const lastReasoning = deltas.map((d) => (d.reasoning_content ?? "") !== "").lastIndexOf(true);
    expect(lastReasoning).toBeLessThan(firstContent);
    await app.close();
  });
});
