
import type { ChatRequest, ChatResponse, TokenUsage } from "../domain/types.js";
import { providerHttpError, toGatewayError } from "../infrastructure/errors.js";
import { adaptRequestForProvider } from "./messageAdapter.js";
import type { ProviderAdapter, ProviderCapabilities, StreamChunk } from "./ProviderAdapter.js";

export interface OpenAICompatibleOpts {
  name: string;
  baseURL: string;
  apiKey: string;
  defaultModel: string;
  /** Extra request headers merged before auth (e.g. OpenCode's User-Agent). */
  extraHeaders?: Record<string, string>;
  /** Optional prefix stripped from model ids before forwarding upstream (e.g. "groq/"). */
  stripModelPrefix?: string;
}

type OpenAIMessage = { content?: string; reasoning_content?: string; reasoning?: string };

interface OpenAIChatJson {
  id?: string;
  model?: string;
  choices?: { message?: OpenAIMessage; delta?: OpenAIMessage }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: number | string; message?: string; status?: string };
}

/**
 * Reasoning text from one message/delta. DeepSeek (and most OpenAI-compatible
 * reasoning servers) call it `reasoning_content`; OpenRouter calls it
 * `reasoning`. Empty strings mean "no reasoning in this frame".
 */
function readReasoning(msg?: OpenAIMessage): string {
  if (!msg) return "";
  const value = msg.reasoning_content ?? msg.reasoning;
  return typeof value === "string" ? value : "";
}

function errorPayloadStatus(err: { code?: number | string; status?: string }): number {
  if (err.code === 429 || err.code === "RESOURCE_EXHAUSTED" || err.status === "RESOURCE_EXHAUSTED") return 429;
  if (err.code === 404 || err.status === "NOT_FOUND") return 404;
  if (typeof err.code === "number" && err.code >= 400 && err.code < 600) return err.code;
  return 502;
}

function readUsage(u?: { prompt_tokens?: number; completion_tokens?: number }): TokenUsage | undefined {
  if (!u) return undefined;
  if (typeof u.prompt_tokens !== "number" && typeof u.completion_tokens !== "number") return undefined;
  return { prompt_tokens: u.prompt_tokens ?? 0, completion_tokens: u.completion_tokens ?? 0 };
}

export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly name: string;
  readonly configured: boolean;
  readonly defaultModel: string;
  readonly capabilities: ProviderCapabilities = {
    chat: true,
    streaming: true,
    tools: false,
    json: false,
    systemMessages: true,
    maxTokens: true,
  };
  private baseURL: string;
  private apiKey: string;
  private extraHeaders: Record<string, string>;
  private stripModelPrefix?: string;

  constructor(opts: OpenAICompatibleOpts) {
    this.name = opts.name;
    this.baseURL = opts.baseURL.replace(/\/$/, "");
    this.apiKey = opts.apiKey;
    this.configured = opts.apiKey !== "";
    this.defaultModel = opts.defaultModel;
    this.extraHeaders = opts.extraHeaders ?? {};
    this.stripModelPrefix = opts.stripModelPrefix;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { ...this.extraHeaders, "Content-Type": "application/json" };
    if (this.apiKey) h["Authorization"] = `Bearer ${this.apiKey}`;
    return h;
  }

  /**
   * OpenAI-compatible request body. Supported sampling/stop settings are
   * forwarded verbatim; `undefined` fields are never added, so a request that
   * does not use them keeps the exact body it had before they were supported.
   */
  private bodyFor(req: ChatRequest, stream: boolean, includeUsage = false): Record<string, unknown> {
    const adapted = adaptRequestForProvider(this.name, req, { stripPrefix: this.stripModelPrefix }).req;
    const body: Record<string, unknown> = {
      model: adapted.model || this.defaultModel,
      messages: adapted.messages,
      temperature: adapted.temperature,
      max_tokens: adapted.max_tokens,
      stream,
    };
    if (adapted.top_p !== undefined) body["top_p"] = adapted.top_p;
    if (adapted.stop !== undefined) body["stop"] = adapted.stop;
    if (includeUsage) body["stream_options"] = { include_usage: true };
    return body;
  }

  async chat(req: ChatRequest, signal: AbortSignal): Promise<ChatResponse> {
    try {
      const res = await fetch(`${this.baseURL}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        signal,
        body: JSON.stringify(this.bodyFor(req, false)),
      });
      if (!res.ok) throw providerHttpError(this.name, res.status, await res.text(), res.headers.get("retry-after"));
      const json = (await res.json()) as OpenAIChatJson;
      if (json.error) throw providerHttpError(this.name, errorPayloadStatus(json.error), json.error.message ?? "provider error");
      const message = json.choices?.[0]?.message;
      const content = message?.content ?? "";
      const reasoning = readReasoning(message);
      return {
        id: json.id ?? `gen-${Date.now()}`,
        model: json.model ?? req.model,
        content,
        ...(reasoning ? { reasoning } : {}),
        usage: json.usage
          ? { prompt_tokens: json.usage.prompt_tokens ?? 0, completion_tokens: json.usage.completion_tokens ?? 0 }
          : undefined,
      };
    } catch (err) {
      throw toGatewayError(this.name, err);
    }
  }

  private streamBody(req: ChatRequest, includeUsage: boolean): string {
    return JSON.stringify(this.bodyFor(req, true, includeUsage));
  }

  private fetchStream(req: ChatRequest, signal: AbortSignal, includeUsage: boolean): Promise<Response> {
    return fetch(`${this.baseURL}/chat/completions`, {
      method: "POST",
      headers: { ...this.headers(), Accept: "text/event-stream" },
      signal,
      body: this.streamBody(req, includeUsage),
    });
  }

  async *chatStream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamChunk> {
    let res: Response;
    try {
      res = await this.fetchStream(req, signal, true);
      if (!res.ok) {
        const bodyText = await res.text();
        const retryable = res.status === 400 && /stream_options/i.test(bodyText);
        if (retryable) {
          res = await this.fetchStream(req, signal, false);
          if (!res.ok) throw providerHttpError(this.name, res.status, await res.text(), res.headers.get("retry-after"));
        } else {
          throw providerHttpError(this.name, res.status, bodyText, res.headers.get("retry-after"));
        }
      }
    } catch (err) {
      throw toGatewayError(this.name, err);
    }
    if (!res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          throw toGatewayError(this.name, Object.assign(new Error("aborted"), { name: "AbortError" }));
        }
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          const data = t.slice(5).trim();
          if (data === "[DONE]") return;
          let json: OpenAIChatJson | null = null;
          try {
            json = JSON.parse(data) as OpenAIChatJson;
          } catch {
            continue;
          }
          if (json.error) throw providerHttpError(this.name, errorPayloadStatus(json.error), json.error.message ?? "provider error");
          const choice = json.choices?.[0];
          const delta = choice?.delta?.content ?? choice?.message?.content ?? "";
          const reasoningDelta = readReasoning(choice?.delta) || readReasoning(choice?.message);
          const usage = readUsage(json.usage);
          if (delta || reasoningDelta || usage) {
            yield {
              delta,
              ...(reasoningDelta ? { reasoningDelta } : {}),
              ...(usage ? { usage } : {}),
            };
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

