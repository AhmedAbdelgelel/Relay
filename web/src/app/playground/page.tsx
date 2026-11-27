"use client";

/**
 * Playground — send real requests through the gateway
 * (POST /v1/chat/completions), watch the cache evidence come back.
 *
 * Full parity with the legacy page (agent/ui-inventory.md §2.2) plus the
 * agreed fixes: semantic verdicts are first-class, lane/routing evidence is
 * surfaced, latency keeps ms precision, partial stream text survives aborts,
 * drafts survive route switches and every request lands in `lastIO` for the
 * Request Inspector.
 *
 * Determinism: nothing here reads wall-clock or crypto during render — live
 * values (performance.now, new Date, request ids) are produced in event
 * handlers, async callbacks and effects only.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import { IconBolt, IconSettings } from "@/components/ui/icons";
import { PageShell } from "@/components/pages/shared/PageShell";
import {
  GatewayClient,
  GatewayError,
  newRequestId,
} from "@/lib/gateway";
import { buildPayload, canonicalizePayload } from "@/lib/canonical";
import { estimateTokens, formatWait } from "@/lib/format";
import { newId, useAppStore } from "@/lib/store";
import type {
  ChatMessage,
  ChatPayload,
  ChatPayloadMessage,
  Evidence,
  MessageMeta,
} from "@/lib/types";
import {
  catalogProviderId,
  DEFAULTS,
  freeModelFailureHint,
  providerDisplayLabel,
  providerForModel,
  providerPillLabel,
} from "@/components/playground/catalog";
import { type PlaygroundDraft, getDraft, setDraft } from "@/components/playground/draft";
import { RequestPanel } from "@/components/playground/RequestPanel";
import { Thread, type LiveState, type PendingState } from "@/components/playground/Thread";
import { ResponseMeta, type RunSummary } from "@/components/playground/ResponseMeta";
import { RequestTrace } from "@/components/playground/RequestTrace";
import { SessionPanel } from "@/components/playground/SessionPanel";

const EMPTY_NOTICE =
  "The provider returned an empty response — the model may have hit its limit.";

interface StreamingState {
  chatId: string;
  messageId: string;
  who: string;
  model: string;
  chunks: number;
  elapsedMs: number;
  /** Reasoning text accumulated so far (empty until the model starts reasoning). */
  reasoning: string;
  /** Time spent in the reasoning phase before the first answer token (ms). */
  reasoningMs: number | null;
}

interface RunState {
  messageId: string;
  payload: ChatPayload;
}

interface RetryState {
  messageId: string;
  payload: ChatPayload;
}

interface TraceState {
  payload: ChatPayload | null;
  summary: RunSummary | null;
  running: boolean;
}

/* ── pure helpers (module scope) ─────────────────────────────────────────── */

function emptyEvidence(requestId: string | null): Evidence {
  return {
    requestId,
    lane: null,
    keyId: null,
    provider: null,
    cache: null,
    cacheHash: null,
    latencyMs: null,
    coalesced: null,
    semanticSimilarity: null,
    fallback: null,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** Browser fallback when the provider reports no usage (legacy estimateUsage()). */
function estimateTokensFromPayload(
  payload: ChatPayload,
  text: string,
): { promptTokens: number; completionTokens: number; estimated: boolean } {
  const prompt = payload.messages.map((message) => message.content).join("\n");
  return {
    promptTokens: estimateTokens(prompt),
    completionTokens: estimateTokens(text),
    estimated: true,
  };
}

/**
 * Rebuild a payload from a stored canonical request (sorted keys, stream
 * excluded by design, so the stream flag is inferred from the message meta).
 * Returns null when the string does not round-trip — never fabricate a body.
 */
function payloadFromCanonical(
  canonical: string | undefined,
  stream: boolean,
): ChatPayload | null {
  if (!canonical) return null;
  try {
    const parsed: unknown = JSON.parse(canonical);
    if (parsed === null || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.model !== "string" || !Array.isArray(record.messages)) return null;
    const messages: ChatPayloadMessage[] = [];
    for (const item of record.messages) {
      if (item === null || typeof item !== "object") return null;
      const entry = item as Record<string, unknown>;
      const role = entry.role;
      const content = entry.content;
      if (
        (role !== "system" && role !== "user" && role !== "assistant") ||
        typeof content !== "string"
      ) {
        return null;
      }
      messages.push({ role, content });
    }
    if (messages.length === 0) return null;
    const payload: ChatPayload = {
      model: record.model,
      messages,
      temperature: typeof record.temperature === "number" ? record.temperature : 1,
      stream,
    };
    if (typeof record.max_tokens === "number") payload.max_tokens = record.max_tokens;
    return payload;
  } catch {
    return null;
  }
}

function resolvePayload(message: ChatMessage | null, lastRun: RunState | null): ChatPayload | null {
  if (!message) return null;
  if (lastRun && lastRun.messageId === message.id) return lastRun.payload;
  return payloadFromCanonical(message.meta?.canonical, message.meta?.chunks !== undefined);
}

/* ── page ────────────────────────────────────────────────────────────────── */

export default function PlaygroundPage(): ReactNode {
  const {
    connection,
    hydrated,
    advanced,
    health,
    activeChat,
    activeChatId,
    newChat,
    appendMessage,
    updateMessage,
    recordStats,
    setLastIO,
    stats,
  } = useAppStore();

  const [form, setForm] = useState<PlaygroundDraft>(() => ({ ...getDraft() }));
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState<PendingState & { chatId: string } | null>(null);
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [lastRun, setLastRun] = useState<RunState | null>(null);
  const [retry, setRetry] = useState<RetryState | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [trace, setTrace] = useState<TraceState | null>(null);

  const aborterRef = useRef<AbortController | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  /** Reasoning accumulated for the in-flight run (shown live, then stored). */
  const reasoningRef = useRef("");
  const reasoningStartRef = useRef<number | null>(null);
  const reasoningMsRef = useRef<number | null>(null);

  /* draft + derived values */

  const patchForm = (patch: Partial<PlaygroundDraft>): void => {
    const next = { ...form, ...patch };
    setForm(next);
    setDraft(next);
  };

  /**
   * Display-only mirror of the gateway's model routing (the model alone
   * decides the provider; the gateway stays authoritative). `health.provider`
   * is the gateway's default provider used as the fallback for unknown ids.
   */
  const providerId = providerForModel(form.model, catalogProviderId(health?.provider));
  const selectionLabel = providerDisplayLabel(providerId);

  const messages = activeChat?.messages ?? [];
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastMessagePayload = resolvePayload(lastMessage, lastRun);
  const regenerateId =
    !running &&
    lastMessage !== null &&
    lastMessage.role === "assistant" &&
    lastMessage.kind !== "error" &&
    lastMessagePayload !== null
      ? lastMessage.id
      : null;
  const retryId = retry !== null && !running ? retry.messageId : null;

  const live: LiveState | null =
    streaming !== null && streaming.chatId === activeChatId
      ? {
          messageId: streaming.messageId,
          who: streaming.who,
          model: streaming.model,
          chunks: streaming.chunks,
          elapsedMs: streaming.elapsedMs,
          reasoning: streaming.reasoning,
          reasoningMs: streaming.reasoningMs,
        }
      : null;
  const pendingRow: PendingState | null = useMemo(
    () =>
      pending !== null && pending.chatId === activeChatId
        ? { who: pending.who, model: pending.model }
        : null,
    [pending, activeChatId],
  );

  const lastMessageText = lastMessage ? lastMessage.text : "";
  const liveChunks = streaming?.chunks ?? 0;

  // Keep the newest row in view while the thread grows (DOM-only effect).
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeChatId, messages.length, lastMessageText, liveChunks, pendingRow]);

  // Fresh-checkout default: the bundled draft model is the sentinel (`mock`,
  // the gateway's zero-setup provider). While the user has not picked a model
  // yet, adopt the active provider's first model from GET /providers so a
  // gateway configured with a real default (gemini/openai/…) is ready to send.
  // A mock gateway reports model "mock" and this is a no-op. Client-only
  // (SSR-safe); offline or proxy failures silently keep the sentinel.
  useEffect(() => {
    if (!hydrated) return; // wait for the persisted connection, never adopt from a stale one
    let cancelled = false;
    new GatewayClient(connection)
      .providers()
      .then((providers) => {
        if (cancelled) return;
        const active =
          providers.find((provider) => provider.active) ??
          providers.find((provider) => provider.configured);
        const model = active?.models[0];
        if (!model || model === DEFAULTS.model || getDraft().model !== DEFAULTS.model) return;
        setForm((prev) => (prev.model === DEFAULTS.model ? { ...prev, model } : prev));
        const current = getDraft();
        if (current.model === DEFAULTS.model) setDraft({ ...current, model });
      })
      .catch(() => {
        /* offline or proxy down: keep the bundled sentinel model */
      });
    return () => {
      cancelled = true;
    };
  }, [connection, hydrated]);

  /* actions */

  /**
   * Publish a completed run to both the response meta strip and the Request
   * Trace panel. Without this the trace's `summary` stays null forever and
   * every trace step renders "pending" even after the reply lands.
   */
  const publish = (next: RunSummary): void => {
    setSummary(next);
    setTrace((prev) => (prev ? { ...prev, summary: next } : prev));
  };

  const abort = () => {
    aborterRef.current?.abort();
  };

  const run = async (chatId: string, payload: ChatPayload): Promise<void> => {
    const controller = new AbortController();
    aborterRef.current = controller;
    setRunning(true);
    setPending(null);
    setStreaming(null);

    const client = new GatewayClient(connection);
    const canonical = canonicalizePayload(payload);
    const sentId = newRequestId();
    const streamed = payload.stream;
    // The display label is derived from THIS payload (not the render-phase
    // selection) so regenerate/retry rows keep the label of the model that
    // actually ran — and the closure stays decoupled from render dataflow.
    const selectLabel = providerDisplayLabel(
      providerForModel(payload.model, catalogProviderId(health?.provider)),
    );
    const t0 = performance.now();
    // A new run starts clean: the previous run's meta strip and header id
    // chip must not sit next to this request while it is in flight (both the
    // streaming and the JSON paths, and aborts, all pass through here).
    setSummary(null);
    setTrace({ payload, summary: null, running: true });
    // Every request waits at least one provider round trip; show the animated
    // thinking row immediately (streams clear it when the first token lands and
    // switch to the Generating row; JSON replies clear it in `finally`).
    setPending({ chatId, who: selectLabel, model: payload.model });

    let messageId: string | null = null;
    let ttftMs: number | null = null;
    // A new run starts with an empty reasoning trace; the previous run's
    // process text must never leak into this response.
    reasoningRef.current = "";
    reasoningStartRef.current = null;
    reasoningMsRef.current = null;

    const makeMeta = (args: {
      verdict: MessageMeta["verdict"];
      provider: string | null;
      model: string;
      latencyMs: number | null;
      ttftMs?: number;
      chunks?: number;
      promptTokens?: number;
      completionTokens?: number;
      estimated?: boolean;
      cacheHash?: string | null;
      reasoningMs?: number;
      requestId: string;
    }): MessageMeta => ({
      verdict: args.verdict,
      provider: args.provider,
      model: args.model,
      latencyMs: args.latencyMs,
      ttftMs: args.ttftMs,
      chunks: args.chunks,
      promptTokens: args.promptTokens,
      completionTokens: args.completionTokens,
      estimated: args.estimated,
      cacheHash: args.cacheHash ?? undefined,
      reasoningMs: args.reasoningMs,
      canonical,
      requestId: args.requestId,
      at: new Date().toISOString(),
    });

    const buildSummary = (args: {
      evidence: Evidence;
      latencyMs: number;
      model: string;
      chunks: number | null;
      promptTokens: number | null;
      completionTokens: number | null;
      estimated: boolean;
    }): RunSummary => ({
      requestId: args.evidence.requestId ?? sentId,
      model: args.model,
      provider: args.evidence.provider,
      verdict: args.evidence.cache,
      latencyMs: args.latencyMs,
      gwMs: args.evidence.latencyMs,
      ttftMs: args.evidence.ttftMs ?? null,
      chunks: args.chunks,
      promptTokens: args.promptTokens,
      completionTokens: args.completionTokens,
      estimated: args.estimated,
      at: new Date().toISOString(),
    });

    try {
      if (streamed) {
        const res = await client.chatStream(payload, {
          signal: controller.signal,
          requestId: sentId,
          cacheControl: form.bypassCache ? "no-cache" : undefined,
          onChunk: (chunk) => {
            const now = performance.now();
            if (chunk.reasoningDelta) {
              // Reasoning phase: the first reasoning frame opens the assistant
              // row so the process is visible before any answer token lands.
              if (reasoningStartRef.current === null) reasoningStartRef.current = now;
              reasoningRef.current = chunk.reasoning;
            }
            if (chunk.delta && reasoningMsRef.current === null) {
              // First answer token marks the end of the reasoning phase. Under
              // 250 ms the phase label would round to "0.0s", so treat that as
              // "reasoning finished immediately" and show no duration.
              if (reasoningStartRef.current !== null) {
                const spent = now - reasoningStartRef.current;
                reasoningMsRef.current = spent >= 250 ? Math.round(spent) : null;
              }
              if (ttftMs === null) ttftMs = now - t0;
            }
            let id = messageId;
            if (id === null) {
              id = newId("m");
              messageId = id;
              appendMessage(chatId, {
                id,
                role: "assistant",
                kind: "normal",
                text: chunk.text,
                ...(reasoningRef.current ? { reasoning: reasoningRef.current } : {}),
              });
              setPending(null);
            } else {
              updateMessage(chatId, id, {
                text: chunk.text,
                ...(reasoningRef.current ? { reasoning: reasoningRef.current } : {}),
              });
            }
            setStreaming({
              chatId,
              messageId: id,
              who: selectLabel,
              model: payload.model,
              chunks: chunk.chunks,
              elapsedMs: now - t0,
              reasoning: reasoningRef.current,
              reasoningMs: reasoningMsRef.current,
            });
          },
        });

        const latencyMs = performance.now() - t0;
        const evidence: Evidence = { ...res.evidence, ttftMs };

        if (res.aborted) {
          // Partial text survives (rough edge #8): keep the message, patch meta.
          const id = messageId ?? newId("m");
          const meta = makeMeta({
            verdict: evidence.cache,
            provider: evidence.provider,
            model: payload.model,
            latencyMs,
            ttftMs: ttftMs ?? undefined,
            chunks: res.chunks,
            cacheHash: evidence.cacheHash,
            requestId: evidence.requestId ?? sentId,
          });
          if (messageId === null) {
            appendMessage(chatId, {
              id,
              role: "assistant",
              kind: "normal",
              text: "Stopped.",
              meta,
              ...(reasoningRef.current ? { reasoning: reasoningRef.current } : {}),
            });
          } else {
            updateMessage(chatId, messageId, {
              meta,
              ...(reasoningRef.current ? { reasoning: reasoningRef.current } : {}),
            });
          }
          updateMessage(chatId, id, { evidence });
          setLastRun({ messageId: id, payload });
          recordStats(evidence, null, null, {
            error: "aborted",
            ttftMs: ttftMs ?? undefined,
            chunks: res.chunks,
          });
          setLastIO({
            payload,
            canonical,
            evidence,
            usage: res.usage,
            text: res.text,
            ...(reasoningRef.current ? { reasoning: reasoningRef.current } : {}),
            mode: "stream",
            error: "aborted",
          });
          return;
        }

        if (!res.text.trim()) {
          const id = messageId ?? newId("m");
          const usage = res.usage;
          const meta = makeMeta({
            verdict: evidence.cache,
            provider: evidence.provider,
            model: payload.model,
            latencyMs,
            ttftMs: ttftMs ?? undefined,
            chunks: res.chunks,
            promptTokens: usage?.prompt_tokens,
            completionTokens: usage?.completion_tokens,
            estimated: false,
            cacheHash: evidence.cacheHash,
            requestId: evidence.requestId ?? sentId,
          });
          if (messageId === null) {
            appendMessage(chatId, { id, role: "assistant", kind: "notice", text: EMPTY_NOTICE, meta });
          } else {
            updateMessage(chatId, messageId, { kind: "notice", text: EMPTY_NOTICE, meta });
          }
          updateMessage(chatId, id, { evidence });
          recordStats(
            evidence,
            usage
              ? { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens }
              : null,
            latencyMs,
            { chunks: res.chunks, error: null },
          );
          setLastIO({
            payload,
            canonical,
            evidence,
            usage: res.usage,
            text: res.text,
            mode: "stream",
          });
          publish(
            buildSummary({
              evidence,
              latencyMs,
              model: payload.model,
              chunks: res.chunks,
              promptTokens: usage?.prompt_tokens ?? null,
              completionTokens: usage?.completion_tokens ?? null,
              estimated: false,
            }),
          );
          return;
        }

        // Normal streamed answer.
        const usage = res.usage;
        const tokens = usage
          ? {
              promptTokens: usage.prompt_tokens,
              completionTokens: usage.completion_tokens,
              estimated: false,
            }
          : estimateTokensFromPayload(payload, res.text);
        const id = messageId ?? newId("m");
        const reasoning = res.reasoning || reasoningRef.current;
        const reasoningMs = reasoningMsRef.current ?? undefined;
        const meta = makeMeta({
          verdict: evidence.cache,
          provider: evidence.provider,
          model: payload.model,
          latencyMs,
          ttftMs: ttftMs ?? undefined,
          chunks: res.chunks,
          promptTokens: tokens.promptTokens,
          completionTokens: tokens.completionTokens,
          estimated: tokens.estimated,
          cacheHash: evidence.cacheHash,
          reasoningMs,
          requestId: evidence.requestId ?? sentId,
        });
        if (messageId === null) {
          appendMessage(chatId, {
            id,
            role: "assistant",
            kind: "normal",
            text: res.text,
            meta,
            ...(reasoning ? { reasoning } : {}),
          });
        } else {
          updateMessage(chatId, messageId, {
            text: res.text,
            meta,
            ...(reasoning ? { reasoning } : {}),
          });
        }
        updateMessage(chatId, id, { evidence });
        setLastRun({ messageId: id, payload });
        recordStats(evidence, tokens, latencyMs, {
          ttftMs: ttftMs ?? undefined,
          chunks: res.chunks,
        });
        setLastIO({
          payload,
          canonical,
          evidence,
          usage: res.usage,
          text: res.text,
          ...(reasoning ? { reasoning } : {}),
          mode: "stream",
        });
        publish(
          buildSummary({
            evidence,
            latencyMs,
            model: payload.model,
            chunks: res.chunks,
            promptTokens: tokens.promptTokens,
            completionTokens: tokens.completionTokens,
            estimated: tokens.estimated,
          }),
        );
        return;
      }

      // JSON mode.
      const res = await client.chat(payload, {
        signal: controller.signal,
        requestId: sentId,
        cacheControl: form.bypassCache ? "no-cache" : undefined,
      });
      const latencyMs = performance.now() - t0;
      const evidence = res.evidence;
      const choice = res.json.choices?.[0]?.message;
      const reply = choice?.content ?? "";
      const reasoning = choice?.reasoning_content ?? undefined;
      const usage = res.json.usage ?? null;
      const model = res.json.model ?? payload.model;

      if (!reply.trim()) {
        const id = newId("m");
        const meta = makeMeta({
          verdict: evidence.cache,
          provider: evidence.provider,
          model,
          latencyMs,
          promptTokens: usage?.prompt_tokens,
          completionTokens: usage?.completion_tokens,
          estimated: false,
          cacheHash: evidence.cacheHash,
          requestId: evidence.requestId ?? sentId,
        });
        appendMessage(chatId, {
          id,
          role: "assistant",
          kind: "notice",
          text: EMPTY_NOTICE,
          meta,
          ...(reasoning ? { reasoning } : {}),
        });
        updateMessage(chatId, id, { evidence });
        recordStats(
          evidence,
          usage
            ? { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens }
            : null,
          latencyMs,
          { error: null },
        );
        setLastIO({
          payload,
          canonical,
          evidence,
          usage,
          text: reply,
          ...(reasoning ? { reasoning } : {}),
          mode: "json",
        });
        publish(
          buildSummary({
            evidence,
            latencyMs,
            model,
            chunks: null,
            promptTokens: usage?.prompt_tokens ?? null,
            completionTokens: usage?.completion_tokens ?? null,
            estimated: false,
          }),
        );
        return;
      }

      const tokens = usage
        ? {
            promptTokens: usage.prompt_tokens,
            completionTokens: usage.completion_tokens,
            estimated: false,
          }
        : estimateTokensFromPayload(payload, reply);
      const id = newId("m");
      const meta = makeMeta({
        verdict: evidence.cache,
        provider: evidence.provider,
        model,
        latencyMs,
        promptTokens: tokens.promptTokens,
        completionTokens: tokens.completionTokens,
        estimated: tokens.estimated,
        cacheHash: evidence.cacheHash,
        requestId: evidence.requestId ?? sentId,
      });
      appendMessage(chatId, {
        id,
        role: "assistant",
        kind: "normal",
        text: reply,
        meta,
        ...(reasoning ? { reasoning } : {}),
      });
      updateMessage(chatId, id, { evidence });
      setLastRun({ messageId: id, payload });
      recordStats(evidence, tokens, latencyMs, { error: null });
      setLastIO({
        payload,
        canonical,
        evidence,
        usage,
        text: reply,
        ...(reasoning ? { reasoning } : {}),
        mode: "json",
      });
      publish(
        buildSummary({
          evidence,
          latencyMs,
          model,
          chunks: null,
          promptTokens: tokens.promptTokens,
          completionTokens: tokens.completionTokens,
          estimated: tokens.estimated,
        }),
      );
    } catch (error) {
      const latencyMs = performance.now() - t0;

      if (isAbortError(error) || controller.signal.aborted) {
        // Aborted before the first byte: no partial text to keep.
        const id = newId("m");
        appendMessage(chatId, {
          id,
          role: "assistant",
          kind: "normal",
          text: "Stopped.",
          meta: makeMeta({
            verdict: null,
            provider: null,
            model: payload.model,
            latencyMs,
            chunks: streamed ? 0 : undefined,
            requestId: sentId,
          }),
        });
        recordStats(null, null, null, { error: "aborted" });
        setLastIO({
          payload,
          canonical,
          evidence: emptyEvidence(sentId),
          usage: null,
          text: "",
          mode: streamed ? "stream" : "json",
          error: "aborted",
        });
      } else if (error instanceof GatewayError) {
        const evidence = error.evidence ?? emptyEvidence(sentId);
        const wait = formatWait(`${JSON.stringify(error.payload ?? {})} ${error.message}`);
        const quota = error.status === 429;
        // A free model can be dead upstream (404) or rate-limited (429) while
        // the gateway/account are healthy — say so and point at verified $0 ids.
        const freeHint = freeModelFailureHint(payload.model, error.code);
        const title = freeHint
          ? `Free model unavailable · ${payload.model}`
          : quota
            ? "Quota exhausted · 429"
            : `Request failed · ${error.status}`;
        const body = freeHint
          ? freeHint
          : quota
            ? `Quota exhausted for ${payload.model}.${
                wait ? ` Retry window ~${wait} from now.` : ""
              } Your prompt is saved — hit Retry or switch models.`
            : error.message;
        const id = newId("m");
        const meta = makeMeta({
          verdict: evidence.cache,
          provider: evidence.provider,
          model: payload.model,
          latencyMs,
          chunks: streamed ? 0 : undefined,
          cacheHash: evidence.cacheHash,
          requestId: evidence.requestId ?? sentId,
        });
        appendMessage(chatId, {
          id,
          role: "assistant",
          kind: "error",
          text: `${title}\n${body}`,
          meta,
        });
        if (quota || freeHint) setRetry({ messageId: id, payload });
        updateMessage(chatId, id, { evidence });
        recordStats(evidence, null, null, { error: error.message });
        setLastIO({
          payload,
          canonical,
          evidence,
          usage: null,
          text: "",
          mode: streamed ? "stream" : "json",
          error: error.message,
        });
      } else {
        // Gateway unreachable (network error): keep the legacy recovery copy.
        const message = error instanceof Error ? error.message : String(error);
        const id = newId("m");
        appendMessage(chatId, {
          id,
          role: "assistant",
          kind: "error",
          text: "Cannot reach the gateway\nStart it with npm run dev, then retry.",
          meta: makeMeta({
            verdict: null,
            provider: null,
            model: payload.model,
            latencyMs: null,
            requestId: sentId,
          }),
        });
        recordStats(null, null, null, { error: "gateway unreachable" });
        setLastIO({
          payload,
          canonical,
          evidence: emptyEvidence(sentId),
          usage: null,
          text: "",
          mode: streamed ? "stream" : "json",
          error: message,
        });
      }
    } finally {
      aborterRef.current = null;
      setRunning(false);
      setPending(null);
      setStreaming(null);
      setTrace((prev) => (prev ? { ...prev, running: false } : prev));
    }
  };

  const sendOrStop = (): void => {
    if (running) {
      abort();
      return;
    }
    const text = form.user.trim();
    if (!text) return;
    const chatId = activeChatId ?? newChat();
    const priorHistory =
      form.multiTurn && activeChat
        ? activeChat.messages
            .filter((m) => m.role === "user" || (m.role === "assistant" && m.kind === "normal"))
            .map((m) => ({ role: m.role, content: m.text }))
        : undefined;
    const payload = buildPayload({
      model: form.model,
      system: form.system,
      user: text,
      ...(priorHistory?.length ? { history: priorHistory } : {}),
      stream: form.stream,
    });
    appendMessage(chatId, { id: newId("m"), role: "user", kind: "normal", text });
    patchForm({ user: "" });
    void run(chatId, payload);
  };

  const regenerate = (): void => {
    if (running || !activeChatId || lastMessagePayload === null) return;
    void run(activeChatId, lastMessagePayload);
  };

  const retryLast = (): void => {
    if (running || !activeChatId || retry === null) return;
    void run(activeChatId, retry.payload);
  };

  const pickSuggestion = (text: string): void => {
    patchForm({ user: text });
    composerRef.current?.focus();
  };

  return (
    <PageShell
      title="Playground"
      sub="Send real requests through the gateway · POST /v1/chat/completions"
      actions={
        <>
          <Badge tone="neutral" title="Routed by model id — the gateway picks the provider">
            {providerPillLabel(providerId)}
          </Badge>
          {advanced ? (
            <Badge tone="accent" dot>
              Advanced
            </Badge>
          ) : null}
          <Link
            href="/settings"
            className="inline-flex h-8 items-center gap-1.5 rounded-pill border border-line bg-surface px-3 text-[12px] font-medium text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink"
          >
            <IconSettings size={13} className="text-ink-3" />
            Settings → Advanced
          </Link>
        </>
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <RequestPanel
          form={form}
          onPatch={patchForm}
          running={running}
          onSendOrStop={sendOrStop}
          composerRef={composerRef}
        />

        <div className="flex min-w-0 flex-col gap-4">
          {/* The response panel owns the viewport height on desktop so the
              thread scrolls inside it and the composer stays put. */}
          <Card
            padded={false}
            className="flex min-h-[440px] flex-col overflow-hidden lg:h-[calc(100dvh-10.5rem)]"
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="shrink-0 text-[13px] leading-5 font-semibold text-ink">Response</h2>
                {running ? (
                  <Badge tone="info" dot>
                    Running
                  </Badge>
                ) : advanced && summary ? (
                  <span
                    className="hidden truncate font-mono text-[11px] text-ink-3 sm:inline"
                    title={summary.requestId}
                  >
                    {summary.requestId.slice(0, 8)}
                  </span>
                ) : null}
              </div>
              <span className="min-w-0 truncate text-[11px] text-ink-3">
                {selectionLabel} · {form.model}
              </span>
            </div>

            <div
              ref={threadRef}
              aria-live="polite"
              aria-busy={running}
              aria-label="Conversation"
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4"
            >
              <Thread
                chat={activeChat}
                fallbackLabel={selectionLabel}
                live={live}
                pending={pendingRow}
                regenerateId={regenerateId}
                retryId={retryId}
                detailed={advanced}
                onRegenerate={regenerate}
                onRetry={retryLast}
                onPick={pickSuggestion}
              />
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line-subtle px-4 py-2 text-[11px] text-ink-3">
              <span className="flex min-w-0 items-center gap-1.5">
                <IconBolt size={12} className="shrink-0 text-accent" />
                <span className="truncate">
                  {form.stream
                    ? "Streaming on · exact cache bypassed"
                    : "Streaming off · exact cache enabled"}
                </span>
              </span>
              <span className="hidden shrink-0 tabular-nums sm:inline">
                {messages.length > 0
                  ? `${messages.length} message${messages.length === 1 ? "" : "s"}`
                  : "No messages yet"}
              </span>
            </div>
          </Card>

          {/* The process is always visible: what ran, where time went, which
              layer answered. Only the raw session counters stay behind
              Settings → Advanced, because they are aggregate noise. */}
          <div className="flex flex-col gap-4">
            <ResponseMeta summary={summary} />

            <RequestTrace
              payload={trace?.payload ?? null}
              summary={trace?.summary ?? null}
              running={trace?.running ?? false}
              providerId={providerId}
            />

            {advanced ? <SessionPanel stats={stats} /> : null}
          </div>
        </div>
      </div>
    </PageShell>
  );
}
