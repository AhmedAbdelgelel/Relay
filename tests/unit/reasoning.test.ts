import { describe, expect, it } from "vitest";
import { AnthropicAdapter } from "../../src/providers/AnthropicAdapter.js";
import { OpenAICompatibleProvider } from "../../src/providers/OpenAICompatibleProvider.js";
import type { StreamChunk } from "../../src/providers/ProviderAdapter.js";
import { startFakeUpstream } from "../e2e/harness.js";

const REQ = {
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user" as const, content: "think then answer" }],
  temperature: 0,
  stream: false,
};

function openaiAdapter(baseURL: string): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    name: "opencode",
    baseURL,
    apiKey: "test-key",
    defaultModel: "deepseek-v4.1-flash",
  });
}

async function collect(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

describe("OpenAI-compatible reasoning passthrough", () => {
  it("reads reasoning_content (DeepSeek/OpenCode style) into ChatResponse.reasoning", async () => {
    const upstream = await startFakeUpstream((_hit, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "gen-1",
          model: "deepseek-v4.1-flash",
          choices: [
            {
              message: {
                content: "42",
                reasoning_content: "First I consider the question, then answer 42.",
              },
            },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 4 },
        }),
      );
    });
    try {
      const res = await openaiAdapter(upstream.url).chat(REQ, AbortSignal.timeout(5000));
      expect(res.content).toBe("42");
      expect(res.reasoning).toBe("First I consider the question, then answer 42.");
    } finally {
      await upstream.close();
    }
  });

  it("accepts the OpenRouter 'reasoning' spelling and omits the field when absent", async () => {
    let body: Record<string, unknown> = {};
    const upstream = await startFakeUpstream((hit, res) => {
      body = hit.body;
      const withReasoning = body["messages"] && JSON.stringify(body).includes("reasoning please");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "gen-2",
          model: "m",
          choices: [{ message: { content: "ok", ...(withReasoning ? { reasoning: "because" } : {}) } }],
        }),
      );
    });
    try {
      const adapter = openaiAdapter(upstream.url);
      const first = await adapter.chat(
        { ...REQ, messages: [{ role: "user", content: "reasoning please" }] },
        AbortSignal.timeout(5000),
      );
      expect(first.reasoning).toBe("because");
      const second = await adapter.chat(REQ, AbortSignal.timeout(5000));
      expect(second.reasoning).toBeUndefined();
    } finally {
      await upstream.close();
    }
  });

  it("streams reasoning deltas separately from answer content", async () => {
    const upstream = await startFakeUpstream((_hit, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "let me " } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "think" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "answer" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    try {
      const chunks = await collect(openaiAdapter(upstream.url).chatStream({ ...REQ, stream: true }, AbortSignal.timeout(5000)));
      expect(chunks.map((c) => c.reasoningDelta ?? "").join("")).toBe("let me think");
      expect(chunks.map((c) => c.delta).join("")).toBe("answer");
      expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 3, completion_tokens: 2 });
    } finally {
      await upstream.close();
    }
  });
});

describe("Anthropic thinking passthrough", () => {
  it("maps thinking blocks to reasoning and ignores them in content", async () => {
    const upstream = await startFakeUpstream((_hit, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg-1",
          model: "claude-4",
          content: [
            { type: "thinking", thinking: "Consider the user intent." },
            { type: "text", text: "Here is the answer." },
          ],
          usage: { input_tokens: 8, output_tokens: 5 },
        }),
      );
    });
    try {
      const adapter = new AnthropicAdapter({
        baseURL: upstream.url,
        apiKey: "k",
        defaultModel: "claude-4",
      });
      const res = await adapter.chat(
        { model: "claude-4", messages: [{ role: "user", content: "hi" }], temperature: 0, stream: false },
        AbortSignal.timeout(5000),
      );
      expect(res.content).toBe("Here is the answer.");
      expect(res.reasoning).toBe("Consider the user intent.");
    } finally {
      await upstream.close();
    }
  });

  it("streams thinking_delta as reasoningDelta, text_delta as delta", async () => {
    const upstream = await startFakeUpstream((_hit, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hmm" } })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "yes" } })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });
    try {
      const adapter = new AnthropicAdapter({ baseURL: upstream.url, apiKey: "k", defaultModel: "claude-4" });
      const chunks = await collect(
        adapter.chatStream(
          { model: "claude-4", messages: [{ role: "user", content: "hi" }], temperature: 0, stream: true },
          AbortSignal.timeout(5000),
        ),
      );
      expect(chunks.map((c) => c.reasoningDelta ?? "").join("")).toBe("hmm");
      expect(chunks.map((c) => c.delta).join("")).toBe("yes");
    } finally {
      await upstream.close();
    }
  });
});
