/**
 * Typed browser client for the Relay gateway.
 *
 * Base URL resolution: a custom `baseUrl` from the connection (persisted in
 * localStorage under `llm-gateway-api-v1`) or same-origin (""), which routes
 * through the Next rewrites in next.config.ts — no CORS, no keys in the
 * bundle. All requests are `cache: "no-store"` so polled surfaces stay live.
 */

import type {
  CacheVerdict,
  ChatCompletion,
  ChatPayload,
  Connection,
  ConnectionsResult,
  ConnectResult,
  Evidence,
  HealthInfo,
  Lane,
  MetricsSnapshot,
  ProviderStatus,
  StreamChunk,
  RegisterResult,
  TenantUsage,
  Usage,
} from "./types";

export const CONNECTION_KEY = "llm-gateway-api-v1";

/**
 * Anonymous try-out lane (root README): without a key, the gateway accepts
 * `x-provider-key: tryout` and answers on the anonymous lane — always BYPASS,
 * never cached. Only sent when the connection has no key: a registered
 * `lg_…` key takes lane precedence (Authorization > x-provider-key).
 */
const TRYOUT_HEADER = { "x-provider-key": "tryout" } as const;

/** Parseable error from the gateway: `{ error: { code, message, request_id, retry_after? } }`. */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfter: number | null;
  readonly evidence: Evidence | null;
  readonly payload: unknown;

  constructor(
    message: string,
    status: number,
    options?: {
      code?: string | null;
      retryAfter?: number | null;
      evidence?: Evidence | null;
      payload?: unknown;
    },
  ) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = options?.code ?? null;
    this.retryAfter = options?.retryAfter ?? null;
    this.evidence = options?.evidence ?? null;
    this.payload = options?.payload;
  }
}

interface GatewayErrorBody {
  error?: {
    code?: string;
    message?: string;
    request_id?: string;
    retry_after?: number;
  };
}

function errorFrom(status: number, json: unknown, evidence: Evidence | null): GatewayError {
  const body = (json ?? null) as GatewayErrorBody | null;
  // A body-less 500 is usually the dev proxy dying before the gateway replies
  // (e.g. a model call longer than the proxy timeout), not a gateway error
  // envelope. Say so instead of the generic status fallback.
  const fallback =
    status === 500
      ? "Gateway request failed with status 500 (no JSON response). The gateway or the dev proxy closed the connection before replying; long model calls can hit a proxy timeout. Check the gateway log for this request id."
      : `Gateway request failed with status ${status}`;
  const message = body?.error?.message ?? fallback;
  return new GatewayError(message, status, {
    code: body?.error?.code ?? null,
    retryAfter: typeof body?.error?.retry_after === "number" ? body.error.retry_after : null,
    evidence,
    payload: json,
  });
}

export function resolveBaseUrl(baseUrl: string): string {
  return (baseUrl || "").replace(/\/+$/, "");
}

/** Read the persisted connection. SSR-safe: returns same-origin when there is no window. */
export function loadConnection(): Connection {
  if (typeof window === "undefined") return { baseUrl: "", apiKey: "" };
  try {
    const raw = window.localStorage.getItem(CONNECTION_KEY);
    if (!raw) return { baseUrl: "", apiKey: "" };
    const parsed = JSON.parse(raw) as Partial<Connection> | null;
    return {
      baseUrl: typeof parsed?.baseUrl === "string" ? parsed.baseUrl : "",
      apiKey: typeof parsed?.apiKey === "string" ? parsed.apiKey : "",
    };
  } catch {
    return { baseUrl: "", apiKey: "" };
  }
}

/** Persist the connection. SSR-safe no-op when there is no window. */
export function saveConnection(connection: Connection): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CONNECTION_KEY, JSON.stringify(connection));
  } catch {
    /* storage disabled: keep the in-memory connection only */
  }
}

/**
 * Connection handed over in the URL **fragment**, e.g.
 * `/playground#apiKey=lg_…&baseUrl=http://host:3000`. Fragments are never sent
 * to the server (not in request lines, referrers or access logs), so a demo link
 * can carry a key without baking it into the bundle. Hydration consumes the
 * fragment, persists the connection like a manually entered one, and rewrites
 * the URL so a later refresh doesn't keep the secret on screen.
 */
export function connectionFromLocationHash(hash: string): Connection | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "") return null;
  try {
    const params = new URLSearchParams(raw);
    const apiKey = (params.get("apiKey") ?? params.get("key") ?? "").trim();
    const baseUrl = (params.get("baseUrl") ?? params.get("gateway") ?? "").trim();
    if (apiKey === "" && baseUrl === "") return null;
    return { baseUrl, apiKey };
  } catch {
    return null;
  }
}

/** Request id for `x-request-id` (event-handler context only, never render). */
export function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const VERDICTS: readonly CacheVerdict[] = ["HIT", "SEMANTIC_HIT", "MISS", "DISABLED", "BYPASS"];

function cacheVerdict(value: string | null): CacheVerdict | null {
  return value !== null && (VERDICTS as readonly string[]).includes(value)
    ? (value as CacheVerdict)
    : null;
}

/** Read every evidence header off a response. Missing headers become null. */
export function evidenceFrom(headers: Headers): Evidence {
  const num = (name: string): number | null => {
    const raw = headers.get(name);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const bool = (name: string): boolean | null => {
    const raw = headers.get(name);
    if (raw === null) return null;
    return raw === "true";
  };
  const laneRaw = headers.get("x-lane");
  const lane: Lane | null = laneRaw === "registered" || laneRaw === "anonymous" ? laneRaw : null;
  return {
    requestId: headers.get("x-request-id"),
    lane,
    keyId: headers.get("x-key-id"),
    provider: headers.get("x-provider"),
    cache: cacheVerdict(headers.get("x-cache")),
    cacheLayer: headers.get("x-cache-layer"),
    cacheGuard: headers.get("x-cache-guard"),
    cacheHash: headers.get("x-cache-hash"),
    latencyMs: num("x-latency-ms"),
    coalesced: bool("x-coalesced"),
    semanticSimilarity: num("x-semantic-similarity"),
    fallback: bool("x-fallback"),
    fallbackFrom: headers.get("x-fallback-from"),
    fallbackModel: headers.get("x-fallback-model"),
  };
}

export interface ChatInit {
  signal?: AbortSignal;
  requestId?: string;
  cacheControl?: "no-cache" | "no-store";
  fallbackProviders?: string[];
}

export interface ChatResult {
  json: ChatCompletion;
  evidence: Evidence;
  status: number;
}

export interface ChatStreamOptions extends ChatInit {
  onChunk?: (chunk: StreamChunk) => void;
  onUsage?: (usage: Usage) => void;
}

export interface StreamResult {
  text: string;
  /** Accumulated provider reasoning ("" when the provider did not reason). */
  reasoning: string;
  usage: Usage | null;
  chunks: number;
  evidence: Evidence;
  status: number;
  /** True when the caller aborted (partial `text` is still preserved). */
  aborted: boolean;
}

export class GatewayClient {
  readonly baseUrl: string;
  readonly apiKey: string;

  constructor(connection: Connection = loadConnection()) {
    this.baseUrl = resolveBaseUrl(connection.baseUrl);
    this.apiKey = connection.apiKey ?? "";
  }

  url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...extra,
    };
  }

  async health(signal?: AbortSignal): Promise<HealthInfo> {
    const res = await fetch(this.url("/health"), {
      headers: this.headers(),
      signal,
      cache: "no-store",
    });
    if (!res.ok) throw errorFrom(res.status, null, null);
    return (await res.json()) as HealthInfo;
  }

  async metrics(signal?: AbortSignal): Promise<MetricsSnapshot> {
    const res = await fetch(this.url("/metrics"), {
      headers: this.headers(),
      signal,
      cache: "no-store",
    });
    if (!res.ok) throw errorFrom(res.status, null, null);
    return (await res.json()) as MetricsSnapshot;
  }

  async providers(signal?: AbortSignal): Promise<ProviderStatus[]> {
    const res = await fetch(this.url("/providers"), {
      // `Accept` must stay application/json: it is what routes the request to
      // the gateway instead of the /providers page (see next.config.ts).
      headers: this.headers({ Accept: "application/json" }),
      signal,
      cache: "no-store",
    });
    if (!res.ok) throw errorFrom(res.status, null, null);
    return (await res.json()) as ProviderStatus[];
  }

  /**
   * Per-tenant usage (`GET /v1/usage`) — the registered-lane story: your own
   * requests, hits, misses and avoided spend. The anonymous lane has no tenant
   * slice, so without a key this returns null without a request; a rejected or
   * revoked key (401/403) reads as unavailable instead of a thrown error — the
   * Overview shows an honest empty state, not an error banner on a metric poll.
   */
  async usage(signal?: AbortSignal): Promise<TenantUsage | null> {
    if (!this.apiKey) return null;
    const res = await fetch(this.url("/v1/usage"), {
      headers: this.headers(),
      signal,
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw errorFrom(res.status, null, null);
    return (await res.json()) as TenantUsage;
  }

  /**
   * POST /v1/register (the product's open route): validate provider, store the
   * upstream key encrypted, issue a gateway key that is shown exactly once.
   * `baseUrl` (optional) pins the tenant's own upstream endpoint for the
   * registered provider — the same setting POST /v1/connections stores later.
   * Registering again creates a NEW tenant — that is the contract, not churn.
   */
  async register(
    body: { name: string; provider: string; providerKey: string; baseUrl?: string },
    signal?: AbortSignal,
  ): Promise<RegisterResult> {
    const baseUrl = body.baseUrl?.trim() ?? "";
    const res = await fetch(this.url("/v1/register"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: body.name,
        provider: body.provider,
        provider_key: body.providerKey,
        ...(baseUrl ? { base_url: baseUrl } : {}),
      }),
      signal,
    });
    const json = (await res.json().catch(() => null)) as RegisterResult | null;
    if (json === null) throw errorFrom(res.status, null, null);
    if (!res.ok) throw errorFrom(res.status, json, null);
    return json;
  }

  /**
   * GET /v1/connections — the tenant's stored provider credentials as metadata
   * (provider, URL, created_at; never keys). Null without a gateway key and on
   * a rejected key (401/403), like usage() — an honest empty state beats an
   * error row on a polled surface.
   */
  async connections(signal?: AbortSignal): Promise<ConnectionsResult | null> {
    if (!this.apiKey) return null;
    const res = await fetch(this.url("/v1/connections"), {
      headers: this.headers(),
      signal,
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw errorFrom(res.status, null, null);
    return (await res.json()) as ConnectionsResult;
  }

  /**
   * POST /v1/connections — attach (or replace) the tenant's own upstream key
   * and optional base URL for one provider, on an existing gateway key.
   */
  async connectProvider(
    body: { provider: string; providerKey: string; baseUrl?: string },
    signal?: AbortSignal,
  ): Promise<ConnectResult> {
    const baseUrl = body.baseUrl?.trim() ?? "";
    const res = await fetch(this.url("/v1/connections"), {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        provider: body.provider,
        provider_key: body.providerKey,
        ...(baseUrl ? { base_url: baseUrl } : {}),
      }),
      signal,
    });
    const json = (await res.json().catch(() => null)) as ConnectResult | null;
    if (json === null) throw errorFrom(res.status, null, null);
    if (!res.ok) throw errorFrom(res.status, json, null);
    return json;
  }

  async chat(body: ChatPayload, init: ChatInit = {}): Promise<ChatResult> {
    const res = await fetch(this.url("/v1/chat/completions"), {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        "x-request-id": init.requestId ?? newRequestId(),
        ...(init.cacheControl ? { "x-cache-control": init.cacheControl } : {}),
        ...(init.fallbackProviders?.length
          ? { "x-fallback-providers": init.fallbackProviders.join(",") }
          : {}),
        ...(this.apiKey ? {} : TRYOUT_HEADER),
      }),
      body: JSON.stringify(body),
      signal: init.signal,
    });
    const evidence = evidenceFrom(res.headers);
    const json = (await res.json().catch(() => null)) as ChatCompletion | null;
    if (!res.ok) throw errorFrom(res.status, json, evidence);
    if (json === null) throw errorFrom(res.status, null, evidence);
    return { json, evidence, status: res.status };
  }

  async chatStream(body: ChatPayload, options: ChatStreamOptions = {}): Promise<StreamResult> {
    const res = await fetch(this.url("/v1/chat/completions"), {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "x-request-id": options.requestId ?? newRequestId(),
        ...(options.cacheControl ? { "x-cache-control": options.cacheControl } : {}),
        ...(options.fallbackProviders?.length
          ? { "x-fallback-providers": options.fallbackProviders.join(",") }
          : {}),
        ...(this.apiKey ? {} : TRYOUT_HEADER),
      }),
      body: JSON.stringify({ ...body, stream: true }),
      signal: options.signal,
    });
    const evidence = evidenceFrom(res.headers);
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw errorFrom(res.status, json, evidence);
    }
    const { text, reasoning, usage, chunks } = await readSSE(res, options);
    return {
      text,
      reasoning,
      usage,
      chunks,
      evidence,
      status: res.status,
      aborted: options.signal?.aborted ?? false,
    };
  }
}

/**
 * Parse the gateway's SSE framing exactly like legacy api.js:
 * `data: {...}` frames, optional terminal `usage` frame, `data: [DONE]`.
 * Aborts and socket errors keep the partial text (inventory rough edge #8).
 */
async function readSSE(
  response: Response,
  options: ChatStreamOptions,
): Promise<{ text: string; reasoning: string; usage: Usage | null; chunks: number }> {
  if (!response.body) return { text: "", reasoning: "", usage: null, chunks: 0 };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let reasoning = "";
  let usage: Usage | null = null;
  let chunks = 0;

  for (;;) {
    if (options.signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch {
      // AbortError or socket reset: keep what we already received.
      break;
    }
    if (step.done) break;
    buffer += decoder.decode(step.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") return { text, reasoning, usage, chunks };
      try {
        const frame = JSON.parse(data) as ChatCompletion;
        if (frame.usage) {
          usage = frame.usage;
          options.onUsage?.(frame.usage);
        }
        const choice = frame.choices?.[0];
        // Reasoning frames arrive before (or interleaved with) content frames;
        // they are surfaced separately so the UI can show the process live.
        const reasoningDelta = choice?.delta?.reasoning_content ?? "";
        if (reasoningDelta) {
          reasoning += reasoningDelta;
          options.onChunk?.({ delta: "", reasoningDelta, reasoning, text, chunks });
        }
        const delta = choice?.delta?.content ?? "";
        if (delta) {
          chunks += 1;
          text += delta;
          options.onChunk?.({ delta, reasoningDelta: "", reasoning, text, chunks });
        }
      } catch {
        continue;
      }
    }
  }
  return { text, reasoning, usage, chunks };
}
