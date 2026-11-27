"use client";

/**
 * Conversation thread: empty-state greeting + suggestion chips, user bubbles,
 * full-width assistant rows with the collapsible metrics, amber empty-response
 * notices and error cards (quota 429 with Retry).
 *
 * The live/draft rows are drawn from page state; everything committed lives in
 * the store so it survives chat switches and reloads.
 */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ChatMessage, ChatRecord, Evidence, MessageMeta } from "@/lib/types";
import { Badge, Button, verdictTone } from "@/components/ui";
import { IconBolt, IconCopy, IconSparkles } from "@/components/ui/icons";
import { estimateTokens, timeShort } from "@/lib/format";
import { cacheHint, providerDisplayLabel, SUGGESTIONS } from "./catalog";
import { copyText } from "./clipboard";
import { MetricsCard, MetricsLine } from "./Metrics";

export interface LiveState {
  messageId: string;
  who: string;
  model: string;
  chunks: number;
  elapsedMs: number;
  /** Reasoning text accumulated so far (shown live, ahead of the answer). */
  reasoning: string;
  /** Time spent reasoning before the first answer token (ms), once known. */
  reasoningMs: number | null;
}

export interface PendingState {
  who: string;
  model: string;
}

interface ThreadProps {
  chat: ChatRecord | null;
  fallbackLabel: string;
  live: LiveState | null;
  pending: PendingState | null;
  regenerateId: string | null;
  retryId: string | null;
  /** Settings → Advanced: full metrics line + evidence card; off: compact verdict only. */
  detailed: boolean;
  onRegenerate: () => void;
  onRetry: () => void;
  onPick: (text: string) => void;
}

/** "{Provider} · {model}" — x-provider evidence wins, selection label is the fallback. */
function whoLine(provider: string | null, model: string | null, fallback: string): string {
  const name = provider ? providerDisplayLabel(provider) : fallback;
  return model ? `${name} · ${model}` : name;
}

/** Small monogram tile so each assistant row reads as "someone answered". */
function ProviderAvatar({ label }: { label: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-line-subtle bg-neutral-soft text-[10px] font-semibold text-ink-2"
    >
      {label.slice(0, 1).toUpperCase() || "A"}
    </span>
  );
}

function Meta({ children }: { children: ReactNode }) {
  return <div className="min-w-0 text-[11px] leading-4 font-medium text-ink-3">{children}</div>;
}

/**
 * Simple mode (Advanced off): the one cache surface a caching-focused user
 * needs — the verdict badge plus the plain-language hint (anonymous-lane
 * BYPASS and semantic similarity included). The full technical card stays
 * behind Settings → Advanced.
 */
function CacheVerdictLine({
  meta,
  evidence,
}: {
  meta: MessageMeta;
  evidence: Evidence | undefined;
}) {
  if (!meta.verdict) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge tone={verdictTone(meta.verdict)}>{meta.verdict}</Badge>
      {evidence?.cacheGuard ? (
        <Badge tone="miss" title="Semantic candidate blocked by guard">
          guard: {evidence.cacheGuard}
        </Badge>
      ) : null}
      {evidence?.fallback && evidence.fallbackFrom && evidence.provider ? (
        <Badge tone="bypass" title="Automatic outage failover">
          failover: {evidence.fallbackFrom} → {evidence.provider}
        </Badge>
      ) : null}
      <span className="min-w-0 text-[11px] leading-4 text-ink-3">
        {cacheHint(meta.verdict, evidence?.semanticSimilarity, evidence?.lane)}
      </span>
    </div>
  );
}

function CopyToolButton({ text }: { text: string }) {
  const timer = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const onCopy = () => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <button
      type="button"
      onClick={onCopy}
      className="inline-flex h-8 items-center gap-1 rounded-[6px] px-1.5 text-[11px] text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink md:h-6"
    >
      <IconCopy size={11} />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function RegenerateToolButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-8 items-center rounded-[6px] px-1.5 text-[11px] text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink md:h-6"
    >
      Regenerate
    </button>
  );
}

/** Row actions reveal on hover, but focus-within keeps them keyboard reachable. */
function RowActions({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 flex items-center gap-0.5 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
      {children}
    </div>
  );
}

function UserRow({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-[16px] rounded-br-[6px] bg-sunken px-3.5 py-2 text-[13px] leading-5 break-words whitespace-pre-wrap text-ink">
        {text}
      </div>
    </div>
  );
}

/**
 * The model's reasoning / thinking trace — process evidence, not answer
 * content. While it streams it is shown live; afterwards it stays expanded
 * (collapsible by the user) so "how the answer was made" is never hidden.
 */
function ReasoningTrace({
  text,
  live,
  durationMs,
}: {
  text: string;
  live: boolean;
  durationMs: number | null;
}) {
  if (!text.trim()) return null;
  const label =
    durationMs !== null && durationMs > 0
      ? `Reasoning · ${(durationMs / 1000).toFixed(1)}s`
      : "Reasoning";

  if (live) {
    return (
      <div
        className="mt-1.5 rounded-control border border-line-subtle bg-surface-sunken px-3 py-2"
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-1.5 text-[11px] leading-4 font-medium text-ink-2">
          <ThinkingDots />
          <span>{label}</span>
          <span className="text-ink-3">· streaming</span>
        </div>
        <p className="mt-1 max-h-44 overflow-y-auto text-[12px] leading-5 break-words whitespace-pre-wrap text-ink-2">
          {text}
        </p>
      </div>
    );
  }

  return (
    <details
      open
      className="group mt-1.5 rounded-control border border-line-subtle bg-surface-sunken"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-control px-3 py-1.5 text-[11px] leading-4 font-medium text-ink-2 transition-colors duration-150 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-center gap-1.5">
          <IconSparkles size={12} className="shrink-0 text-accent" />
          <span className="truncate">{label}</span>
        </span>
        <span className="shrink-0 text-[10px] text-ink-3">
          <span className="group-open:hidden">show</span>
          <span className="hidden group-open:inline">hide</span>
        </span>
      </summary>
      <div className="max-h-56 overflow-y-auto border-t border-line-subtle px-3 py-2">
        <p className="text-[12px] leading-5 break-words whitespace-pre-wrap text-ink-2">{text}</p>
      </div>
    </details>
  );
}

function AssistantRow({
  message,
  fallbackLabel,
  evidence,
  isLive,
  live,
  detailed,
  canRegenerate,
  onRegenerate,
}: {
  message: ChatMessage;
  fallbackLabel: string;
  evidence: Evidence | undefined;
  isLive: boolean;
  live: LiveState | null;
  detailed: boolean;
  canRegenerate: boolean;
  onRegenerate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const meta = message.meta;
  const who = meta
    ? whoLine(meta.provider, meta.model, fallbackLabel)
    : live
      ? whoLine(null, live.model, live.who)
      : fallbackLabel;
  const providerLabel = meta
    ? (meta.provider ? providerDisplayLabel(meta.provider) : fallbackLabel)
    : live
      ? live.who
      : fallbackLabel;
  const cardId = `metrics-${message.id}`;

  return (
    <div className="group flex flex-col">
      <div className="flex items-center gap-1.5">
        <ProviderAvatar label={providerLabel} />
        <Meta>{who}</Meta>
      </div>
      <ReasoningTrace
        text={isLive && live ? live.reasoning : (message.reasoning ?? "")}
        live={Boolean(isLive && live && live.reasoning) && message.text.length === 0}
        durationMs={isLive && live ? live.reasoningMs : (meta?.reasoningMs ?? null)}
      />
      <div className="mt-1 max-w-[76ch] text-[13px] leading-6 break-words whitespace-pre-wrap text-ink">
        {message.text}
        {isLive && message.text.length > 0 ? (
          <span
            aria-hidden="true"
            className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-[1px] bg-ink-2"
          />
        ) : null}
      </div>
      {isLive && live && !(live.reasoning && message.text.length === 0) ? (
        <div
          className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3 tabular-nums"
          role="status"
          aria-live="polite"
        >
          <ThinkingDots />
          <span>Generating…</span>
          {detailed ? (
            <span>
              · {live.chunks} chunks · {(live.elapsedMs / 1000).toFixed(1)}s · ≈{" "}
              {estimateTokens(message.text).toLocaleString("en-US")} tok
            </span>
          ) : null}
        </div>
      ) : null}
      {!isLive && meta ? (
        detailed ? (
          <>
            <MetricsLine
              meta={meta}
              open={open}
              cardId={cardId}
              onToggle={() => setOpen((prev) => !prev)}
            />
            <MetricsCard meta={meta} evidence={evidence} id={cardId} open={open} />
          </>
        ) : (
          <CacheVerdictLine meta={meta} evidence={evidence} />
        )
      ) : null}
      {!isLive ? (
        <RowActions>
          <CopyToolButton text={message.text} />
          {canRegenerate ? <RegenerateToolButton onClick={onRegenerate} /> : null}
        </RowActions>
      ) : null}
    </div>
  );
}

function NoticeRow({
  message,
  fallbackLabel,
  evidence,
  detailed,
  canRegenerate,
  onRegenerate,
}: {
  message: ChatMessage;
  fallbackLabel: string;
  evidence: Evidence | undefined;
  detailed: boolean;
  canRegenerate: boolean;
  onRegenerate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const meta = message.meta;
  const cardId = `metrics-${message.id}`;
  const providerLabel = meta
    ? (meta.provider ? providerDisplayLabel(meta.provider) : fallbackLabel)
    : fallbackLabel;

  return (
    <div className="group rounded-card border border-line bg-warn-soft px-3.5 py-2.5">
      <div className="flex items-center gap-1.5">
        <ProviderAvatar label={providerLabel} />
        <Meta>{meta ? whoLine(meta.provider, meta.model, fallbackLabel) : fallbackLabel}</Meta>
      </div>
      <ReasoningTrace
        text={message.reasoning ?? ""}
        live={false}
        durationMs={meta?.reasoningMs ?? null}
      />
      <div className="mt-1 text-[13px] leading-5 text-warn">{message.text}</div>
      {meta ? (
        detailed ? (
          <>
            <MetricsLine
              meta={meta}
              open={open}
              cardId={cardId}
              onToggle={() => setOpen((prev) => !prev)}
            />
            <MetricsCard meta={meta} evidence={evidence} id={cardId} open={open} />
          </>
        ) : (
          <CacheVerdictLine meta={meta} evidence={evidence} />
        )
      ) : null}
      <RowActions>
        <CopyToolButton text={message.text} />
        {canRegenerate ? <RegenerateToolButton onClick={onRegenerate} /> : null}
      </RowActions>
    </div>
  );
}

function ErrorRow({
  message,
  fallbackLabel,
  canRetry,
  onRetry,
}: {
  message: ChatMessage;
  fallbackLabel: string;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const [title, ...rest] = message.text.split("\n");
  const body = rest.join("\n").trim();
  const meta = message.meta;
  const providerLabel = meta?.provider ? providerDisplayLabel(meta.provider) : fallbackLabel;

  return (
    <div className="rounded-card border border-line bg-err-soft px-3.5 py-2.5">
      <div className="flex items-center gap-1.5">
        <ProviderAvatar label={providerLabel} />
        <Meta>{providerLabel}</Meta>
      </div>
      <div className="mt-1 text-[13px] leading-5 font-medium text-err">{title}</div>
      {body ? (
        <div className="mt-0.5 text-[12px] leading-5 break-words whitespace-pre-wrap text-ink-2">
          {body}
        </div>
      ) : null}
      <div className="mt-1.5 font-mono text-[11px] text-ink-3 tabular-nums">
        request {meta?.requestId ?? "—"} · {meta ? timeShort(meta.at) : "—"}
      </div>
      {canRetry ? (
        <div className="mt-2">
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Three-dot bounce used by both the thinking (pre-first-token) and the
 * generating (streaming) status lines. Animation lives in globals.css and the
 * global `prefers-reduced-motion` rule turns it into a static marker. */
function ThinkingDots() {
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      <span className="relay-dot size-1.5 rounded-full bg-ink-3" />
      <span className="relay-dot size-1.5 rounded-full bg-ink-3" />
      <span className="relay-dot size-1.5 rounded-full bg-ink-3" />
    </span>
  );
}

function PendingRow({ who, model }: PendingState) {
  return (
    <div className="flex flex-col" role="status" aria-live="polite">
      <div className="flex items-center gap-1.5">
        <ProviderAvatar label={who} />
        <Meta>{whoLine(null, model, who)}</Meta>
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-3">
        <ThinkingDots />
        <span>Thinking…</span>
      </div>
    </div>
  );
}

function EmptyThread({
  fallbackLabel,
  onPick,
}: {
  fallbackLabel: string;
  onPick: (text: string) => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-2 py-10 text-center">
      <div className="bg-halo grid size-12 place-items-center rounded-card border border-line bg-surface text-accent shadow-card">
        <span className="grid size-6 place-items-center rounded-[7px] bg-accent-soft">
          <IconBolt size={14} />
        </span>
      </div>
      <p className="max-w-md text-[13px] leading-5 text-ink-2">
        Connected through your gateway to {fallbackLabel}. Ask anything.
      </p>
      <div className="flex max-w-lg flex-wrap items-center justify-center gap-2">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => onPick(suggestion)}
            className="rounded-pill border border-line bg-surface px-3 py-1.5 text-[12px] text-ink-2 transition-colors duration-150 hover:border-line-strong hover:bg-wash hover:text-ink"
          >
            {suggestion}
          </button>
        ))}
      </div>
      <p className="flex max-w-md items-start gap-1.5 text-left text-[11px] leading-4 text-ink-3">
        <IconBolt size={12} className="mt-0.5 shrink-0 text-accent" />
        <span>
          Send the same prompt twice with Streaming off — the second one comes back as a cache HIT
          with no provider call.
        </span>
      </p>
    </div>
  );
}

export function Thread({
  chat,
  fallbackLabel,
  live,
  pending,
  regenerateId,
  retryId,
  detailed,
  onRegenerate,
  onRetry,
  onPick,
}: ThreadProps) {
  const messages = chat?.messages ?? [];
  const empty = messages.length === 0 && !pending && !live;

  if (empty) {
    return <EmptyThread fallbackLabel={fallbackLabel} onPick={onPick} />;
  }

  return (
    <>
      {messages.map((message, index) => {
        if (message.role === "user") {
          return <UserRow key={message.id} text={message.text} />;
        }
        // Detect mid-session provider switch from the previous normal assistant turn.
        let switchedFrom: string | null = null;
        if (message.kind === "normal" && message.meta?.provider) {
          for (let j = index - 1; j >= 0; j--) {
            const prev = messages[j];
            if (prev?.role === "assistant" && prev.kind === "normal" && prev.meta?.provider) {
              if (prev.meta.provider !== message.meta.provider) {
                switchedFrom = prev.meta.provider;
              }
              break;
            }
          }
        }
        const switchDivider = switchedFrom ? (
          <div className="my-1 flex items-center gap-2 text-[10.5px] text-ink-3">
            <span className="h-px flex-1 bg-line-subtle" />
            <span className="rounded-pill border border-line-subtle bg-sunken px-2 py-0.5 font-mono">
              switched provider: {providerDisplayLabel(switchedFrom)} →{" "}
              {providerDisplayLabel(message.meta?.provider)} (context adapted)
            </span>
            <span className="h-px flex-1 bg-line-subtle" />
          </div>
        ) : null;

        if (message.kind === "error") {
          return (
            <ErrorRow
              key={message.id}
              message={message}
              fallbackLabel={fallbackLabel}
              canRetry={retryId === message.id}
              onRetry={onRetry}
            />
          );
        }
        if (message.kind === "notice") {
          return (
            <NoticeRow
              key={message.id}
              message={message}
              fallbackLabel={fallbackLabel}
              evidence={message.evidence}
              detailed={detailed}
              canRegenerate={regenerateId === message.id}
              onRegenerate={onRegenerate}
            />
          );
        }
        return (
          <div key={message.id} className="flex flex-col gap-2">
            {switchDivider}
            <AssistantRow
              message={message}
              fallbackLabel={fallbackLabel}
              evidence={message.evidence}
              isLive={live !== null && live.messageId === message.id}
              live={live}
              detailed={detailed}
              canRegenerate={regenerateId === message.id}
              onRegenerate={onRegenerate}
            />
          </div>
        );
      })}
      {pending ? (
        <PendingRow who={pending.who} model={pending.model} />
      ) : null}
    </>
  );
}
