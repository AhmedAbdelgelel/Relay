
import type { ChatRequest, ChatResponse, TokenUsage } from "../domain/types.js";
import { providerHttpError, toGatewayError } from "../infrastructure/errors.js";
import { adaptRequestForProvider } from "./messageAdapter.js";
import type { ProviderAdapter, ProviderCapabilities, StreamChunk } from "./ProviderAdapter.js";

export interface AnthropicOpts {
  name?: string;
  baseURL: string;
  apiKey: string;
  defaultModel: string;
}

interface AnthropicContentBlock {
  type: string;
  text?: string;
  /** Extended-thinking block text (type === "thinking"). */
  thinking?: string;
}

interface AnthropicChatJson {
  id?: string;
  model?: string;
  content?: AnthropicContentBlock[];
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { message?: string; type?: string };
}

interface AnthropicStreamEvent {
  type?: string;
  delta?: { type?: string; text?: string; thinking?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
}

function contentToString(blocks?: AnthropicContentBlock[]): string {
  if (!blocks) return "";
  return blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string).join("");
}

/** Extended-thinking blocks, in order. Absent unless the caller enabled it. */
function reasoningToString(blocks?: AnthropicContentBlock[]): string {
  if (!blocks) return "";
  return blocks
    .filter((b) => b.type === "thinking" && typeof b.thinking === "string")
    .map((b) => b.thinking as string)
    .join("");
}

function readUsage(u?: { input_tokens?: number; output_tokens?: number }): TokenUsage | undefined {
  if (!u) return undefined;
  if (typeof u.input_tokens !== "number" && typeof u.output_tokens !== "number") return undefined;
  return { prompt_tokens: u.input_tokens ?? 0, completion_tokens: u.output_tokens ?? 0 };
}

function toAnthropicBody(req: ChatRequest, defaultModel: string, omitTemperature = false): Record<string, unknown> {
  const adapted = adaptRequestForProvider("anthropic", req).req;
  const systemParts = adapted.messages.filter((m) => m.role === "system").map((m) => m.content);
  const messages = adapted.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));
  const body: Record<string, unknown> = {
    model: adapted.model || defaultModel,
    max_tokens: adapted.max_tokens ?? 1024,
    messages,
  };
  if (!omitTemperature && adapted.temperature !== undefined) body["temperature"] = adapted.temperature;
  if (systemParts.length > 0) body["system"] = systemParts.join("\n");
  // Anthropic has no `stop` field: it expects `stop_sequences: string[]`.
  // A bare-string stop is the same single-sequence request, so always send an
  // array. Undefined fields are never added (existing bodies stay unchanged).
  if (adapted.top_p !== undefined) body["top_p"] = adapted.top_p;
  if (adapted.stop !== undefined) body["stop_sequences"] = Array.isArray(adapted.stop) ? adapted.stop : [adapted.stop];
  return body;
}

export class AnthropicAdapter implements ProviderAdapter {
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

  constructor(opts: AnthropicOpts) {
    this.name = opts.name ?? "anthropic";
    this.baseURL = opts.baseURL.replace(/\/$/, "");
    this.apiKey = opts.apiKey;
    this.configured = opts.apiKey !== "";
    this.defaultModel = opts.defaultModel;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "x-api-key": this.apiKey,
      "anthropic-version": "2023-06-01",
      ...extra,
    };
  }

  async chat(req: ChatRequest, signal: AbortSignal): Promise<ChatResponse> {
    try {
      let res = await fetch(`${this.baseURL}/v1/messages`, {
        method: "POST",
        headers: this.headers(),
        signal,
        body: JSON.stringify(toAnthropicBody(req, this.defaultModel)),
      });
      if (!res.ok) {
        const bodyText = await res.text();
        // Newer Claude models reject sending both `temperature` and `top_p`.
        if (res.status === 400 && req.top_p !== undefined && /temperature.*top_p|top_p.*temperature/i.test(bodyText)) {
          res = await fetch(`${this.baseURL}/v1/messages`, {
            method: "POST",
            headers: this.headers(),
            signal,
            body: JSON.stringify(toAnthropicBody(req, this.defaultModel, true)),
          });
          if (!res.ok) throw providerHttpError(this.name, res.status, await res.text(), res.headers.get("retry-after"));
        } else {
          throw providerHttpError(this.name, res.status, bodyText, res.headers.get("retry-after"));
        }
      }
      const json = (await res.json()) as AnthropicChatJson;
      if (json.error) throw providerHttpError(this.name, 502, json.error.message ?? "provider error");
      const reasoning = reasoningToString(json.content);
      return {
        id: json.id ?? `gen-${Date.now()}`,
        model: json.model ?? req.model,
        content: contentToString(json.content),
        ...(reasoning ? { reasoning } : {}),
        usage: readUsage(json.usage),
      };
    } catch (err) {
      throw toGatewayError(this.name, err);
    }
  }

  async *chatStream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamChunk> {
    let res: Response;
    try {
      res = await fetch(`${this.baseURL}/v1/messages`, {
        method: "POST",
        headers: this.headers({ Accept: "text/event-stream" }),
        signal,
        body: JSON.stringify({ ...toAnthropicBody(req, this.defaultModel), stream: true }),
      });
      if (!res.ok) throw providerHttpError(this.name, res.status, await res.text(), res.headers.get("retry-after"));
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
        let eventName = "";
        for (const line of lines) {
          const t = line.trim();
          if (t.startsWith("event:")) {
            eventName = t.slice(6).trim();
            continue;
          }
          if (!t.startsWith("data:")) continue;
          const data = t.slice(5).trim();
          if (!data) continue;
          let json: AnthropicStreamEvent | null = null;
          try {
            json = JSON.parse(data) as AnthropicStreamEvent;
          } catch {
            continue;
          }
          const kind = json.type ?? eventName;
          if (kind === "content_block_delta") {
            const text = json.delta?.text ?? "";
            const reasoningDelta = json.delta?.thinking ?? "";
            if (text || reasoningDelta) {
              yield { delta: text, ...(reasoningDelta ? { reasoningDelta } : {}) };
            }
          } else if (kind === "message_delta") {
            const usage = readUsage(json.usage);
            if (usage) yield { delta: "", usage };
          } else if (kind === "error") {
            throw providerHttpError(this.name, 502, JSON.stringify(json).slice(0, 300));
          }
          eventName = "";
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

