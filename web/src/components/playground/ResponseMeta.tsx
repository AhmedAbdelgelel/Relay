"use client";

/**
 * Compact strip for the last exchange: browser latency (plus the gateway's
 * own x-latency-ms), token I/O, estimated client-side cost and the cache
 * verdict + request-id chip. Every figure is dropped in when the reply lands.
 *
 * Advanced surface: rendered only when Settings → Advanced is on.
 */

import type { ReactNode } from "react";
import type { CacheVerdict } from "@/lib/types";
import { Badge, Card, verdictTone } from "@/components/ui";
import { IconActivity } from "@/components/ui/icons";
import { estimateCost, formatCost, formatLatency } from "@/lib/format";

/** Playground-scoped run summary (not persisted; rebuilt per request). */
export interface RunSummary {
  requestId: string;
  model: string;
  provider: string | null;
  verdict: CacheVerdict | null;
  /** Browser-measured latency for the whole call. */
  latencyMs: number;
  /** x-latency-ms: whole request (JSON) or TTFT (stream). */
  gwMs: number | null;
  ttftMs: number | null;
  chunks: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  estimated: boolean;
  /** ISO timestamp of the reply. */
  at: string;
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 bg-surface p-3.5">
      <div className="text-[11px] leading-4 font-medium text-ink-3">{label}</div>
      <div className="mt-0.5 truncate text-[13px] leading-5 font-medium text-ink tabular-nums">
        {children}
      </div>
    </div>
  );
}

export function ResponseMeta({ summary }: { summary: RunSummary | null }) {
  const hasTokens =
    summary !== null && summary.promptTokens !== null && summary.completionTokens !== null;
  const cost =
    summary !== null && hasTokens
      ? formatCost(
          estimateCost(summary.model, {
            prompt: summary.promptTokens ?? 0,
            completion: summary.completionTokens ?? 0,
          }),
        )
      : "—";

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <IconActivity size={14} className="shrink-0 text-ink-3" />
          <h2 className="shrink-0 text-[13px] leading-5 font-semibold text-ink">Last response</h2>
          {summary ? (
            <span
              className="hidden max-w-[180px] truncate font-mono text-[10.5px] text-ink-3 sm:inline"
              title={summary.requestId}
            >
              {summary.requestId}
            </span>
          ) : null}
        </div>
        <span className="min-w-0 truncate text-[11px] text-ink-3">
          {summary ? summary.model : "Send a request to populate this strip"}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-px border-t border-line-subtle bg-line-subtle sm:grid-cols-4">
        <Cell label="Latency">
          {summary
            ? `${formatLatency(summary.latencyMs)}${
                summary.gwMs !== null ? ` · gw ${summary.gwMs}ms` : ""
              }`
            : "—"}
        </Cell>
        <Cell label="Tokens">
          {hasTokens ? `${summary.promptTokens} in · ${summary.completionTokens} out` : "—"}
        </Cell>
        <Cell label="Cost">{cost}</Cell>
        <Cell label="Cache">
          {summary?.verdict ? (
            <span className="flex items-center gap-2">
              <Badge tone={verdictTone(summary.verdict)}>{summary.verdict}</Badge>
            </span>
          ) : (
            "—"
          )}
        </Cell>
      </div>
    </Card>
  );
}
