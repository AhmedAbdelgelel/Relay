"use client";

/**
 * Requests — "Request Inspector"
 *
 * Split-pane request history feed + interactive 4-tab pipeline inspector:
 * Overview (pipeline trace & evidence), Request (incoming vs canonical),
 * Response (headers, usage, reasoning & body), and copyable cURL.
 *
 * Preserves the exact empty-state copy when no live request was captured.
 */

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  buttonClasses,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  useToast,
  verdictTone,
} from "@/components/ui";
import { IconChevronRight, IconCopy, IconRequests } from "@/components/ui/icons";
import { JsonBlock } from "@/components/pages/shared/JsonBlock";
import { PageShell } from "@/components/pages/shared/PageShell";
import { cn } from "@/lib/cn";
import { formatLatency, timeShort } from "@/lib/format";
import { useAppStore } from "@/lib/store";
import type { LastIO, RequestHistoryEntry } from "@/lib/types";

const FLOW = [
  "Client",
  "Canonical",
  "L1 Exact",
  "L2 Semantic + Guard",
  "Single-Flight",
  "Adapter",
  "Provider",
  "Client",
] as const;

const EMPTY_COPY =
  "No live request yet — send one from the Playground to inspect the real pipeline.";

type InspectorTab = "overview" | "request" | "response" | "curl";

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function buildCurlCommand(entry: LastIO, baseUrl: string): string {
  const endpoint = `${(baseUrl || "http://localhost:3000").replace(/\/+$/, "")}/v1/chat/completions`;
  const body = JSON.stringify(entry.payload, null, 2).replace(/'/g, `'\\''`);
  return [
    `curl -sS -X POST "${endpoint}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Authorization: Bearer $RELAY_GATEWAY_KEY" \\`,
    `  -d '${body}'`,
  ].join("\n");
}

function ageLabel(capturedAt: number, now: number): string {
  const delta = Math.max(0, now - capturedAt);
  if (delta < 1000) return "captured just now";
  const seconds = Math.floor(delta / 1000);
  if (seconds < 60) return `captured ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `captured ${minutes}m ago`;
  return `captured ${Math.floor(minutes / 60)}h ago`;
}

interface Clock {
  anchor: LastIO;
  now: number;
  capturedAt: number;
}

function useClock(activeIO: LastIO | null): Clock | null {
  const [clock, setClock] = useState<Clock | null>(null);

  useEffect(() => {
    if (!activeIO) return;
    const tick = () => {
      const now = Date.now();
      setClock((prev) =>
        prev && prev.anchor === activeIO ? { ...prev, now } : { anchor: activeIO, now, capturedAt: now },
      );
    };
    const first = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [activeIO]);

  return clock;
}

function useMatchedMeta(activeIO: LastIO | null): { at: number | null; chunks: number | null } {
  const { chats } = useAppStore();
  const requestId = activeIO?.evidence.requestId ?? null;

  if (!requestId) return { at: null, chunks: null };
  for (const chat of chats) {
    for (const message of chat.messages) {
      const meta = message.meta;
      if (message.role !== "assistant" || !meta || meta.requestId !== requestId) continue;
      const at = Date.parse(meta.at);
      return { at: Number.isFinite(at) ? at : null, chunks: meta.chunks ?? null };
    }
  }
  return { at: null, chunks: null };
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { push } = useToast();

  const copy = () => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (!clipboard?.writeText) {
      push("Clipboard unavailable in this browser", "error");
      return;
    }
    void clipboard.writeText(text).then(
      () => push(`Copied ${label}`, "success"),
      () => push("Copy failed — select the text manually", "error"),
    );
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      className="grid size-7 shrink-0 place-items-center rounded-[6px] border border-line bg-surface text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink"
    >
      <IconCopy size={13} />
    </button>
  );
}

function CopyableBlock({
  label,
  text,
  children,
}: {
  label: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-[11px] leading-4 text-ink-3">{label}</span>
        <CopyButton text={text} label={label} />
      </div>
      {children ?? <JsonBlock text={text} className="flex-1" />}
    </div>
  );
}

function StageStepper({ activeIO }: { activeIO: LastIO | null }) {
  const live = activeIO !== null;
  const verdict = activeIO?.evidence.cache ?? null;
  const isHit = verdict === "HIT" || verdict === "SEMANTIC_HIT";
  const last = FLOW.length - 1;

  return (
    <Card>
      <CardHeader
        title="Execution Pipeline"
        description={
          isHit
            ? `Cache ${verdict} (${activeIO?.evidence.cacheLayer ?? "cache"}) — skipped single-flight, adapter & provider.`
            : "Every stage traversed by the inspected exchange — client back to client."
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {activeIO?.evidence.cacheGuard ? (
              <Badge tone="miss">guard: {activeIO.evidence.cacheGuard}</Badge>
            ) : null}
            {activeIO?.evidence.fallback && activeIO.evidence.fallbackFrom ? (
              <Badge tone="bypass">
                failover: {activeIO.evidence.fallbackFrom} → {activeIO.evidence.provider ?? "?"}
              </Badge>
            ) : null}
            <Badge tone={live ? "ok" : "neutral"} dot>
              {live ? (verdict ?? "captured") : "no capture yet"}
            </Badge>
          </div>
        }
      />
      <ol aria-label="Request pipeline stages" className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
        {FLOW.map((stage, index) => {
          const skipped =
            (verdict === "HIT" && index >= 3 && index <= 6) ||
            (verdict === "SEMANTIC_HIT" && index >= 4 && index <= 6);
          return (
            <li key={`${stage}-${index}`} className="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border border-line text-[11px] font-semibold tabular-nums",
                  skipped
                    ? "bg-sunken text-ink-3"
                    : live
                      ? index === last
                        ? "bg-ok-soft text-ok"
                        : "bg-accent-soft text-accent-ink"
                      : "bg-sunken text-ink-3",
                )}
              >
                {skipped ? "–" : index + 1}
              </span>
              <span
                className={cn(
                  "min-w-0 truncate text-[12px]",
                  skipped ? "line-through text-ink-3" : live ? "text-ink-2" : "text-ink-3",
                )}
              >
                {stage}
              </span>
              {index < last ? (
                <IconChevronRight
                  size={11}
                  className={cn("shrink-0", live ? "text-accent-ink" : "text-line-strong")}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function InspectorPanel({
  title,
  badge,
  caption,
  children,
}: {
  title: string;
  badge?: ReactNode;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardTitle actions={badge}>{title}</CardTitle>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {caption ? <p className="mt-2 text-[11px] leading-4 text-ink-3">{caption}</p> : null}
    </Card>
  );
}

function InspectorTabs({
  entry,
  chunks,
  baseUrl,
}: {
  entry: LastIO;
  chunks: number | null;
  baseUrl: string;
}) {
  const [tab, setTab] = useState<InspectorTab>("overview");
  const evidence = entry.evidence;
  const stream = entry.mode === "stream";
  const verdict = evidence.cache;

  const incoming = JSON.stringify(entry.payload, null, 2);
  const canonical = prettyJson(entry.canonical);
  const curlCmd = buildCurlCommand(entry, baseUrl);

  const evidenceJson = JSON.stringify(
    {
      request_id: evidence.requestId,
      lane: evidence.lane,
      key_id: evidence.keyId ?? null,
      provider: evidence.provider,
      cache_verdict: verdict,
      cache_layer: evidence.cacheLayer ?? null,
      cache_guard: evidence.cacheGuard ?? null,
      cache_hash: evidence.cacheHash,
      latency_ms: evidence.latencyMs,
      ttft_ms: stream ? (evidence.ttftMs ?? evidence.latencyMs) : (evidence.ttftMs ?? null),
      coalesced: evidence.coalesced ?? null,
      fallback: evidence.fallback ?? null,
      fallback_from: evidence.fallbackFrom ?? null,
      fallback_model: evidence.fallbackModel ?? null,
      semantic_similarity: evidence.semanticSimilarity ?? null,
    },
    null,
    2,
  );

  const responseMetaJson = JSON.stringify(
    {
      mode: entry.mode,
      chunks: stream ? chunks : null,
      usage: entry.usage ?? null,
      reasoning_chars: entry.reasoning ? entry.reasoning.length : 0,
      error: entry.error ?? null,
    },
    null,
    2,
  );

  const finalText = entry.text.trim().length > 0 ? entry.text : (entry.error ?? "(empty response)");

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Request inspector views"
        className="inline-flex flex-wrap gap-1 rounded-control border border-line bg-surface p-1"
      >
        {(
          [
            { id: "overview", label: "Overview" },
            { id: "request", label: "Request & Canonical" },
            { id: "response", label: "Response & Trace" },
            { id: "curl", label: "cURL" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "rounded-[6px] px-3 py-1 text-[12px] transition-colors duration-150",
              tab === item.id ? "bg-active font-medium text-ink" : "text-ink-3 hover:text-ink",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "overview" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <InspectorPanel
            title="Evidence Headers"
            badge={
              <span className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-ink-3">{evidence.provider ?? "—"}</span>
                <Badge tone={verdictTone(verdict)}>{verdict ?? "no verdict"}</Badge>
              </span>
            }
            caption="Verdict, cache layer, guard, failover and similarity headers returned by Relay."
          >
            <CopyableBlock label="headers & routing evidence" text={evidenceJson} />
          </InspectorPanel>

          <InspectorPanel title="Final Delivery Body" caption="Normalized response sent back to client">
            <CopyableBlock label="response text" text={finalText} />
          </InspectorPanel>
        </div>
      ) : null}

      {tab === "request" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <InspectorPanel title="Incoming Request" caption="Body as sent by the client">
            <CopyableBlock label="POST /v1/chat/completions" text={incoming} />
          </InspectorPanel>
          <InspectorPanel
            title="Canonical Request"
            caption="Trimmed, normalized & sorted — hashed into x-cache-hash"
          >
            <CopyableBlock label="canonical JSON" text={canonical} />
          </InspectorPanel>
        </div>
      ) : null}

      {tab === "response" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <InspectorPanel title="Provider Response Meta" caption="Mode, stream chunks and token usage">
            <CopyableBlock label="usage · metadata" text={responseMetaJson} />
          </InspectorPanel>
          {entry.reasoning ? (
            <InspectorPanel
              title="Reasoning Trace"
              badge={<Badge tone="accent">process</Badge>}
              caption="Provider thinking trace kept separate from answer text"
            >
              <CopyableBlock label="reasoning_content" text={entry.reasoning}>
                <p className="max-h-72 overflow-y-auto rounded-control border border-line bg-sunken p-3 text-[12px] leading-5 break-words whitespace-pre-wrap text-ink-2">
                  {entry.reasoning}
                </p>
              </CopyableBlock>
            </InspectorPanel>
          ) : (
            <InspectorPanel title="Delivery Output" caption="Verbatim response content">
              <CopyableBlock label="delivery body" text={finalText} />
            </InspectorPanel>
          )}
        </div>
      ) : null}

      {tab === "curl" ? (
        <InspectorPanel
          title="Reproduce with cURL"
          caption="Set $RELAY_GATEWAY_KEY to your registered lg_… key or swap for x-provider-key."
        >
          <CopyableBlock label="shell command" text={curlCmd} />
        </InspectorPanel>
      ) : null}
    </div>
  );
}

function HistoryList({
  items,
  selectedId,
  onSelect,
  onClear,
}: {
  items: RequestHistoryEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <Card padded={false} className="overflow-hidden lg:sticky lg:top-16">
      <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-3.5 py-2.5">
        <span className="text-[12px] font-semibold text-ink">
          History <span className="font-mono text-[11px] font-normal text-ink-3">({items.length})</span>
        </span>
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      </div>
      <ul className="max-h-[65dvh] divide-y divide-line-subtle overflow-y-auto">
        {items.map((item) => {
          const active = item.id === selectedId;
          const verdict = item.evidence.cache;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                className={cn(
                  "flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition-colors duration-100",
                  active ? "bg-active" : "hover:bg-wash",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={verdictTone(verdict)}>{verdict ?? "ERR"}</Badge>
                  <span className="font-mono text-[11px] text-ink-3 tabular-nums">
                    {typeof item.evidence.latencyMs === "number"
                      ? formatLatency(item.evidence.latencyMs)
                      : "—"}
                  </span>
                </div>
                <div className="truncate font-mono text-[11.5px] font-medium text-ink">
                  {item.payload.model}
                </div>
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-ink-3">
                  <span className="truncate">{item.evidence.provider ?? "—"}</span>
                  <span className="shrink-0 tabular-nums">{timeShort(item.at)}</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export default RequestInspector;

export function RequestInspector() {
  const { lastIO, requestHistory, selectedRequestId, selectRequest, clearHistory, connection } =
    useAppStore();

  const selected: LastIO | null = useMemo(() => {
    if (requestHistory.length === 0) return lastIO;
    return (
      requestHistory.find((r) => r.id === selectedRequestId) ??
      requestHistory[0] ??
      lastIO
    );
  }, [lastIO, requestHistory, selectedRequestId]);

  const clock = useClock(selected);
  const { at, chunks } = useMatchedMeta(selected);
  const clockMatches = clock !== null && clock.anchor === selected;
  const capturedAt = at ?? (clockMatches ? clock.capturedAt : null);
  const age = capturedAt !== null && clock !== null ? ageLabel(capturedAt, clock.now) : null;

  return (
    <PageShell
      title="Request Inspector"
      sub={`Incoming → Canonical → L1/L2 + Guard → Single-Flight → Adapter · ${
        selected ? `${requestHistory.length || 1} captured` : "no live request yet"
      }`}
      actions={age ? <span className="text-[12px] text-ink-3 tabular-nums">{age}</span> : undefined}
    >
      <StageStepper activeIO={selected} />
      {selected ? (
        <div
          className={cn(
            "grid items-start gap-4",
            requestHistory.length > 0 && "lg:grid-cols-[260px_minmax(0,1fr)]",
          )}
        >
          {requestHistory.length > 0 ? (
            <HistoryList
              items={requestHistory}
              selectedId={selectedRequestId ?? requestHistory[0]?.id ?? null}
              onSelect={selectRequest}
              onClear={clearHistory}
            />
          ) : null}
          <div className="min-w-0">
            <InspectorTabs entry={selected} chunks={chunks} baseUrl={connection.baseUrl} />
          </div>
        </div>
      ) : (
        <EmptyState
          icon={<IconRequests size={20} />}
          title={EMPTY_COPY}
          detail="Every exchange this tab sends appears in the request history feed with canonical payloads, guard verdicts and copyable cURL."
          action={
            <Link href="/playground" className={buttonClasses("primary", "md")}>
              Open Playground
            </Link>
          }
        />
      )}
    </PageShell>
  );
}
