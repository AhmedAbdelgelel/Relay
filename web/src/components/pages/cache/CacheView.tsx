"use client";

/**
 * Cache (inventory §2.4): six humanized cards from GET /metrics, the accepted
 * similarity distribution as proportional bars, and the configuration
 * inspectors. All values are real — zeroes before any traffic, never demo
 * numbers.
 */

import type { ReactNode } from "react";
import {
  Badge,
  Card,
  CardHeader,
  Meter,
  Sparkline,
  StatCard,
} from "@/components/ui";
import { CacheInspectors } from "@/components/pages/cache/CacheInspectors";
import { InspectorDisclosure } from "@/components/pages/shared/InspectorDisclosure";
import { PageShell } from "@/components/pages/shared/PageShell";
import {
  IconAlert,
  IconBolt,
  IconCache,
  IconClock,
  IconSparkles,
} from "@/components/ui/icons";
import { formatCost, formatCount, formatRate } from "@/lib/format";
import { useAppStore } from "@/lib/store";
import { EMPTY_METRICS, type MetricsSnapshot } from "@/lib/types";

/** Ratio in [0, 1] or null when there is no data — never a fabricated 0. */
function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/* ── six headline cards ──────────────────────────────────────────────────── */

interface StatEntry {
  label: string;
  value: string;
  detail: string;
  warn?: boolean;
  icon?: ReactNode;
  visual?: ReactNode;
}

/** The six legacy cacheCards(), in order (public/js/app.js cacheCards). */
function cacheStats(m: MetricsSnapshot, history: MetricsSnapshot[]): StatEntry[] {
  const exactDecided = m.exact_hits + m.exact_misses;
  const semDecided = m.semantic_hits + m.semantic_misses;
  const errors = m.cache_lookup_failed + m.cache_write_failed + m.semantic_errors;
  const exactRate = ratio(m.exact_hits, exactDecided);
  const semanticRate = ratio(m.semantic_hits, semDecided);
  const similarity = m.avg_semantic_score > 0 ? m.avg_semantic_score : null;
  // A dashed placeholder reads as a rendering artifact: only draw a trend once
  // two real samples exist.
  const avoidedSeries = history.map((snapshot) => snapshot.provider_calls_avoided);
  const avoidedSpark =
    avoidedSeries.length >= 2 ? (
      <Sparkline values={avoidedSeries} className="h-6 text-accent" />
    ) : undefined;

  return [
    {
      label: "Exact Hit Rate",
      value: exactRate === null ? "--" : formatRate(exactRate * 100),
      detail: `${formatCount(m.exact_hits)} hit / ${formatCount(m.exact_misses)} miss`,
      icon: <IconCache size={13} />,
      visual: <Meter value={exactRate} label="of exact lookups" tone="ok" />,
    },
    {
      label: "Semantic Hit Rate",
      value: semanticRate === null ? "--" : formatRate(semanticRate * 100),
      detail: `${formatCount(m.semantic_hits)} hit / ${formatCount(m.semantic_misses)} miss`,
      icon: <IconSparkles size={13} />,
      visual: <Meter value={semanticRate} label="of semantic lookups" tone="accent" />,
    },
    {
      label: "Calls avoided",
      value: formatCount(m.provider_calls_avoided),
      detail: `${formatCount(m.exact_hits)} exact + ${formatCount(m.singleflight_coalesced)} coalesced`,
      icon: <IconBolt size={13} className="text-accent" />,
      visual: avoidedSpark,
    },
    {
      label: "Mean Similarity",
      value: similarity === null ? "--" : String(Number(similarity.toFixed(4))),
      detail: "cosine of accepted hits",
      icon: <IconSparkles size={13} />,
      visual: <Meter value={similarity} label="accepted-hit cosine" tone="accent" />,
    },
    {
      label: "Exact Lookup",
      value: m.cache_lookups > 0 ? `${Math.round(m.avg_cache_lookup_ms)}ms` : "--",
      detail: "avg get() latency",
      icon: <IconClock size={13} />,
    },
    {
      label: "Cache Errors",
      value: formatCount(errors),
      detail: `${formatCount(m.cache_lookup_failed)} read / ${formatCount(m.cache_write_failed)} write / ${formatCount(
        m.semantic_errors,
      )} semantic`,
      icon: <IconAlert size={13} />,
      warn: errors > 0,
    },
  ];
}

/* ── similarity distribution ─────────────────────────────────────────────── */

interface Bucket {
  label: string;
  count: number;
  tone: "neutral" | "accent" | "ok";
}

function similarityBuckets(m: MetricsSnapshot): Bucket[] {
  return [
    { label: "< 0.90", count: m.semantic_hist_lt_090, tone: "neutral" },
    { label: "0.90 – 0.92", count: m.semantic_hist_090_092, tone: "neutral" },
    { label: "0.92 – 0.95", count: m.semantic_hist_092_095, tone: "accent" },
    { label: "≥ 0.95", count: m.semantic_hist_gte_095, tone: "ok" },
  ];
}

/** Four cosine buckets as proportional bars; each bar keeps its raw count. */
function SimilarityDistribution({ metrics }: { metrics: MetricsSnapshot }) {
  const buckets = similarityBuckets(metrics);
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);

  return (
    <Card>
      <CardHeader
        title="Similarity distribution"
        description="Accepted semantic hits by cosine bucket — bars are share of all scored hits."
        actions={
          <span className="text-[11px] text-ink-3 tabular-nums">
            {formatCount(total)} scored
          </span>
        }
      />
      <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {buckets.map((bucket) => (
          <Meter
            key={bucket.label}
            value={ratio(bucket.count, total)}
            label={bucket.label}
            tone={bucket.tone}
            format={() => formatCount(bucket.count)}
          />
        ))}
      </div>
      {total === 0 ? (
        <p className="mt-3 text-[11px] leading-4 text-ink-3">
          Nothing accepted yet — the distribution fills the first time the semantic layer reuses an
          answer.
        </p>
      ) : null}
    </Card>
  );
}

/* ── all /metrics fields (demoted) ───────────────────────────────────────── */

const METRIC_FIELDS = [
  "requests_total",
  "exact_hits",
  "exact_misses",
  "semantic_hits",
  "semantic_misses",
  "semantic_guard_rejects",
  "semantic_lookups",
  "semantic_errors",
  "exact_cache_bypasses",
  "cache_lookups",
  "cache_lookup_failed",
  "cache_write_failed",
  "singleflight_coalesced",
  "singleflight_leaders",
  "provider_requests",
  "provider_errors",
  "fallback_count",
  "breaker_open",
  "auth_rejects_total",
  "tokens_in",
  "tokens_out",
  "estimated_cost_saved",
  "semantic_hist_lt_090",
  "semantic_hist_090_092",
  "semantic_hist_092_095",
  "semantic_hist_gte_095",
  "avg_semantic_score",
  "avg_cache_lookup_ms",
  "avg_provider_ms",
  "cache_latency_ms_total",
  "provider_latency_ms_total",
  "hit_rate",
  "provider_calls_avoided",
  "total_calls_avoided",
] as const satisfies ReadonlyArray<keyof MetricsSnapshot>;

type NumericMetricKey = Exclude<(typeof METRIC_FIELDS)[number], never>;

function fieldText(key: NumericMetricKey, raw: number | undefined): string {
  const value = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  if (key === "estimated_cost_saved") return formatCost(value);
  if (key === "avg_semantic_score") return String(Number(value.toFixed(4)));
  if (key === "avg_cache_lookup_ms" || key === "avg_provider_ms") {
    return String(Number(value.toFixed(2)));
  }
  if (key === "hit_rate") return formatRate(value * 100);
  if (key === "cache_latency_ms_total" || key === "provider_latency_ms_total") {
    return String(Number(value.toFixed(1)));
  }
  return formatCount(value);
}

/** Semantic + lexical guard architecture strip + guard rejection reasons. */
function CacheFlowSummary({ metrics }: { metrics: MetricsSnapshot }) {
  const rejects = metrics.semantic_guard_rejects ?? 0;
  const reasons = Object.entries(metrics.semantic_guard_reasons ?? {});
  const layers = [
    { step: "1. Canonicalize", desc: "Trim whitespace, normalize temp, compute SHA-256" },
    { step: "2. L1 Exact", desc: "Sub-ms lookup via Redis / memory key (l1-exact)" },
    { step: "3. L2 Semantic + Guards", desc: "Bounded ONNX embed + lexical/history/sampling checks" },
    { step: "4. Single-Flight", desc: "Coalesce concurrent cold misses into 1 upstream call" },
  ];
  return (
    <Card>
      <CardHeader
        title="Caching & Safety Flow"
        description="Every request traverses two cache layers and strict safety guards before touching a provider."
        actions={
          <Badge tone={rejects > 0 ? "miss" : "neutral"}>
            {formatCount(rejects)} guard blocks
          </Badge>
        }
      />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {layers.map((layer) => (
          <div key={layer.step} className="rounded-control border border-line bg-canvas p-3">
            <p className="text-[12px] font-medium text-ink">{layer.step}</p>
            <p className="mt-1 text-[11px] leading-4 text-ink-3">{layer.desc}</p>
          </div>
        ))}
      </div>
      {reasons.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line-subtle pt-2.5 text-[11px]">
          <span className="font-medium text-ink-3">Guard blocks by reason:</span>
          {reasons.map(([reason, n]) => (
            <Badge key={reason} tone="neutral">
              {reason}: {formatCount(n)}
            </Badge>
          ))}
        </div>
      ) : null}
    </Card>
  );
}

/** Every field the UI reads off GET /metrics, kept snake_case on purpose and
 * collapsed by default so it never competes with the story above. */
function AllMetricFields({ metrics }: { metrics: MetricsSnapshot }) {
  return (
    <InspectorDisclosure title="All /metrics fields" defaultOpen={false}>
      <p className="mb-3 text-[11px] leading-4 text-ink-3">
        The raw wire contract behind every card on this page.{" "}
        <span className="font-mono">GET /metrics</span> · refreshed with the same 30 s poll.
      </p>
      <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
        {METRIC_FIELDS.map((key) => (
          <div
            key={key}
            className="flex items-baseline justify-between gap-3 border-b border-line-subtle py-1.5 last:border-0"
          >
            <span className="min-w-0 truncate font-mono text-[11px] text-ink-3">{key}</span>
            <span className="shrink-0 font-mono text-[12px] text-ink tabular-nums">
              {fieldText(key, metrics[key])}
            </span>
          </div>
        ))}
      </div>
    </InspectorDisclosure>
  );
}

/* ── page ────────────────────────────────────────────────────────────────── */

export function CacheView() {
  const { health, metrics, metricsHistory, offline } = useAppStore();
  const m = metrics ?? EMPTY_METRICS;
  const cfg = health?.config ?? null;

  return (
    <PageShell
      title="Cache"
      sub="Exact first, semantic on MISS, policy gate before every reuse"
      actions={
        <Badge
          tone={offline ? "warn" : "ok"}
          dot
          title={
            offline
              ? "Polling failed — showing the last known snapshot"
              : "Refreshing from /metrics every 30 s"
          }
        >
          {offline ? "offline · last snapshot" : "live /metrics"}
        </Badge>
      }
    >
      <div aria-live="polite" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {cacheStats(m, metricsHistory).map((card) => (
          <StatCard
            key={card.label}
            label={card.label}
            value={card.warn ? <span className="text-warn">{card.value}</span> : card.value}
            detail={card.detail}
            icon={card.icon}
            visual={card.visual}
          />
        ))}
      </div>

      <CacheFlowSummary metrics={m} />

      <SimilarityDistribution metrics={m} />

      <AllMetricFields metrics={m} />

      <CacheInspectors health={health} />

      <div className="flex flex-col gap-2">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-4 text-ink-3">
          <span>
            Exact store <span className="font-mono text-ink-2">{health?.cache ?? "—"}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Semantic store <span className="font-mono text-ink-2">{health?.semantic ?? "—"}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Embedder <span className="font-mono text-ink-2">{health?.embedder ?? "—"}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Threshold{" "}
            <span className="font-mono text-ink-2">
              {cfg ? cfg.semanticThreshold : "server configured"}
            </span>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Exact TTL{" "}
            <span className="font-mono text-ink-2">
              {cfg ? `${cfg.cacheTtlSec}s` : "server configured"}
            </span>
          </span>
        </p>
        <p className="text-[12px] leading-5 text-ink-3">
          Every verdict is returned on the response as{" "}
          <span className="font-mono">x-cache</span>, so a client can always prove why it hit or
          missed. Tuning is server-side (<span className="font-mono">CACHE_TTL_S</span>,{" "}
          <span className="font-mono">SEMANTIC_THRESHOLD</span>) and never reaches the browser.
        </p>
      </div>
    </PageShell>
  );
}
