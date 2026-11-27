
import type { ChatResponse } from "../domain/types.js";
import type { ChatRequest } from "../domain/types.js";
import { GatewayError } from "../domain/types.js";
import type { ProviderAdapter, ProviderCapabilities, StreamChunk } from "./ProviderAdapter.js";

export type MockFailure = "rate_limited" | "server_error" | null;

export class MockProvider implements ProviderAdapter {
  readonly name = "mock";
  readonly configured = true;
  readonly capabilities: ProviderCapabilities = {
    chat: true,
    streaming: true,
    tools: false,
    json: false,
    systemMessages: true,
    maxTokens: true,
  };
  private delayMs: number;
  private failure: MockFailure;
  private reasoning: string | undefined;

  constructor(opts: { delayMs?: number; failure?: MockFailure; reasoning?: string } = {}) {
    this.delayMs = opts.delayMs ?? 0;
    this.failure = opts.failure ?? null;
    this.reasoning = opts.reasoning;
  }

  private async wait(signal: AbortSignal): Promise<void> {
    if (this.delayMs <= 0) {
      if (signal.aborted) throw new GatewayError(504, "gateway_timeout", "mock timed out or aborted.", true);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, this.delayMs);
      const onAbort = () => {
        clearTimeout(t);
        reject(new GatewayError(504, "gateway_timeout", "mock timed out or aborted.", true));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private maybeFail(): void {
    if (this.failure === "rate_limited") {
      throw new GatewayError(429, "provider_rate_limited", "mock rate limited.", true);
    }
    if (this.failure === "server_error") {
      throw new GatewayError(502, "provider_error", "mock upstream 500.", true);
    }
  }

  async chat(req: ChatRequest, signal: AbortSignal): Promise<ChatResponse> {
    await this.wait(signal);
    this.maybeFail();
    const last = req.messages[req.messages.length - 1]?.content ?? "";
    return {
      id: `mock-${Date.now()}`,
      model: req.model,
      content: `mock echo (${req.model}): ${last.slice(0, 200)}`,
      ...(this.reasoning ? { reasoning: this.reasoning } : {}),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    };
  }

  async *chatStream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamChunk> {
    await this.wait(signal);
    this.maybeFail();
    if (this.reasoning) {
      yield { delta: "", reasoningDelta: this.reasoning };
    }
    for (const chunk of ["mock ", "stream ", `(${req.model})`]) {
      if (signal.aborted) throw new GatewayError(504, "gateway_timeout", "mock stream aborted.", true);
      yield { delta: chunk };
    }
    yield { delta: "", usage: { prompt_tokens: 10, completion_tokens: 5 } };
  }
}
