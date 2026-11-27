"use client";

/**
 * Overview — the product's landing page.
 *
 * Every figure comes from GET /metrics or is measured in this browser session.
 * A cold gateway honestly reports zeros, so "no traffic yet" reads as an
 * invitation (the Get started checklist) instead of broken numbers, and raw
 * snake_case counters are demoted behind a disclosure.
 */

import Link from "next/link";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { GatewayClient } from "@/lib/gateway";
import {
  Badge,
  buttonClasses,
  Card,
  CardHeader,
  Meter,
  Sparkline,
  StatCard,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@/components/ui";
import { InspectorDisclosure } from "@/components/pages/shared/InspectorDisclosure";
import { PageShell } from "@/components/pages/shared/PageShell";
import {
  IconArrowRight,
  IconBolt,
  IconCache,
  IconCheck,
  IconClock,
  IconProviders,
  IconRequests,
  IconShield,
  IconSparkles,
} from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { formatCount, formatLatency, formatRate } from "@/lib/format";
import { sessionHitRate, sessionTotalTokens, useAppStore } from "@/lib/store";
import {
  type Connection,
  EMPTY_METRICS,
  type MetricsSnapshot,
  type TenantUsage,
} from "@/lib/types";

/** Ratio in [0, 1] or null when there is no data — never a fabricated 0. */
function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/** Derived rate as the legacy two-decimal percentage, or "--" before traffic. */
function passedRate(value: number | null): string {
  return value === null ? "--" : formatRate(value * 100);
}

/** The 17 rows of the legacy metricRows() table, in order. */
function metricRows(m: MetricsSnapshot): Array<[string, string]> {
  const int = (n: number) => n.toLocaleString("en-US");
  const trimmed = (n: number, digits: number) => String(Number(n.toFixed(digits)));
  return [
    ["requests_total", int(m.requests_total)],
    ["provider_requests", int(m.provider_requests)],
    ["provider_errors", int(m.provider_errors)],
    ["exact_hits", int(m.exact_hits)],
    ["exact_misses", int(m.exact_misses)],
    ["semantic_hits", int(m.semantic_hits)],
    ["semantic_misses", int(m.semantic_misses)],
    ["semantic_errors", int(m.semantic_errors)],
    ["semantic_lookups", int(m.semantic_lookups)],
    ["avg_semantic_score", trimmed(m.avg_semantic_score, 4)],
    ["provider_calls_avoided", int(m.provider_calls_avoided)],
    ["singleflight_coalesced", int(m.singleflight_coalesced)],
    ["singleflight_leaders", int(m.singleflight_leaders)],
    ["cache_lookup_failed", int(m.cache_lookup_failed)],
    ["cache_write_failed", int(m.cache_write_failed)],
    ["avg_cache_lookup_ms", trimmed(m.avg_cache_lookup_ms, 2)],
    ["avg_provider_ms", trimmed(m.avg_provider_ms, 2)],
  ];
}

/* ── small display atoms ─────────────────────────────────────────────────── */

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-4 text-ink-3">{label}</dt>
      <dd
        className={cn("mt-0.5 max-w-[18ch] truncate text-[12px] text-ink-2", mono && "font-mono")}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

function StatCell({
  value,
  label,
  detail,
  warn = false,
}: {
  value: ReactNode;
  label: ReactNode;
  detail?: ReactNode;
  warn?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div
        className={cn(
          "truncate text-[16px] leading-6 font-semibold tabular-nums",
          warn ? "text-warn" : "text-ink",
        )}
      >
        {value}
      </div>
      <div className="truncate text-[11px] leading-4 text-ink-2">{label}</div>
      {detail ? (
        <div className="truncate text-[11px] leading-4 text-ink-3 tabular-nums">{detail}</div>
      ) : null}
    </div>
  );
}

/* ── hero strip ──────────────────────────────────────────────────────────── */

/** One glance at the connection: status, provider/cache backends and lane,
 * plus the page's primary action. */
function HeroStrip() {
  const { status, health, connection, offline } = useAppStore();
  const lane = connection.apiKey ? "registered" : "anonymous";
  const checking = status === "checking";
  const online = status === "online";

  return (
    <Card className="bg-halo relative overflow-hidden">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-x-6">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                online ? "bg-ok" : checking ? "bg-ink-3" : "bg-warn",
                checking && "animate-pulse",
              )}
            />
            <span className="text-[13px] font-semibold text-ink">
              {checking ? "Connecting to the gateway…" : online ? "Gateway online" : "Gateway unreachable"}
            </span>
            {offline ? (
              <Badge tone="bypass" title="Health polling failed — showing the last known snapshot">
                offline · last snapshot
              </Badge>
            ) : null}
            <Badge
              tone={lane === "registered" ? "accent" : "neutral"}
              title={
                lane === "registered"
                  ? "Requests are attributed to your registered gateway key"
                  : "Anonymous try-out lane — register a gateway key for per-tenant usage"
              }
            >
              {lane} lane
            </Badge>
          </div>
          <p className="mt-1.5 max-w-[68ch] text-[12.5px] leading-5 text-ink-2">
            {online
              ? "Health and metrics refresh every 30 s. Headline figures are gateway-wide; per-tenant numbers live under Your usage."
              : offline
                ? "Health polling failed. Figures below keep the last successful snapshot instead of dropping to zero."
                : "Reading /health and /metrics from your gateway…"}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 sm:flex sm:flex-wrap">
            <Fact label="Provider" value={health?.provider ?? "—"} mono />
            <Fact label="Cache" value={health?.cache ?? "—"} mono />
            <Fact label="Semantic" value={health?.semantic ?? "—"} mono />
            <Fact label="Embedder" value={health?.embedder ?? "—"} mono />
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          {connection.apiKey ? null : (
            <Link href="/providers" className={buttonClasses("secondary", "md")}>
              Register a key
            </Link>
          )}
          <Link href="/playground" className={buttonClasses("primary", "md")}>
            Open Playground
          </Link>
        </div>
      </div>
    </Card>
  );
}

/* ── KPI row ─────────────────────────────────────────────────────────────── */

interface KpiCard {
  label: string;
  value: string;
  detail?: ReactNode;
  icon?: ReactNode;
  visual?: ReactNode;
  className?: string;
}

/** Six gateway-wide KPIs. While the first poll is in flight the value slot is
 * a skeleton, never a fabricated zero. */
function KpiGrid() {
  const { metrics, metricsHistory, status } = useAppStore();
  const has = metrics !== null;
  const m = metrics ?? EMPTY_METRICS;
  const loading = status === "checking" && !has;

  const decided = m.exact_hits + m.exact_misses;
  const semDecided = m.semantic_hits + m.semantic_misses;
  const exactRate = ratio(m.exact_hits, decided);
  const semanticRate = ratio(m.semantic_hits, semDecided);
  // No provider call, no success *rate*: a cache-only stretch must not read as 100%.
  const successRate =
    m.provider_requests > 0 ? ratio(m.provider_requests - m.provider_errors, m.provider_requests) : null;
  const avoided = m.provider_calls_avoided;
  const avoidedRate = ratio(avoided, avoided + m.provider_requests);

  const count = (n: number) => (has ? formatCount(n) : "—");
  // A dashed placeholder reads as a rendering artifact: only draw a trend
  // once two real samples exist.
  const used = has ? metricsHistory : [];
  const requestsSeries = used.map((snapshot) => snapshot.requests_total);
  const latencySeries = used.map((snapshot) => Math.round(snapshot.avg_provider_ms));
  const requestsSpark =
    requestsSeries.length >= 2 ? (
      <Sparkline values={requestsSeries} className="h-6 text-accent" />
    ) : undefined;
  const latencySpark =
    latencySeries.length >= 2 ? (
      <Sparkline values={latencySeries} className="h-6 text-accent" />
    ) : undefined;

  const cards: KpiCard[] = [
    {
      label: "Requests",
      value: count(m.requests_total),
      detail: has ? `${formatCount(m.provider_requests)} provider calls` : undefined,
      icon: <IconRequests size={13} />,
      visual: has ? requestsSpark : undefined,
    },
    {
      label: "Success rate",
      value: has ? (successRate === null ? "—" : formatRate(successRate * 100)) : "—",
      detail: has ? `${formatCount(m.provider_errors)} provider errors` : undefined,
      icon: <IconShield size={13} />,
      visual: has ? (
        <Meter
          value={successRate}
          label="successful calls"
          tone={successRate === null || successRate >= 0.95 ? "ok" : "warn"}
        />
      ) : undefined,
    },
    {
      label: "Provider latency",
      value: has ? (m.provider_requests > 0 ? formatLatency(m.avg_provider_ms) : "--") : "—",
      detail: has ? "upstream round trip" : undefined,
      icon: <IconClock size={13} />,
      visual: has ? latencySpark : undefined,
    },
    {
      label: "Calls avoided",
      value: count(avoided),
      detail: has
        ? `${formatCount(m.exact_hits)} exact + ${formatCount(m.singleflight_coalesced)} coalesced`
        : undefined,
      icon: <IconBolt size={13} className="text-accent" />,
      visual: has ? (
        <Meter value={avoidedRate} label="of would-be calls" tone="accent" />
      ) : undefined,
      className: "ring-1 ring-accent/25 bg-halo",
    },
    {
      label: "Exact hit rate",
      value: passedRate(exactRate),
      detail: has
        ? `${formatCount(m.exact_hits)} hit · ${formatCount(m.exact_misses)} miss`
        : undefined,
      icon: <IconCache size={13} />,
      visual: has ? <Meter value={exactRate} label="of exact lookups" tone="ok" /> : undefined,
    },
    {
      label: "Semantic hit rate",
      value: passedRate(semanticRate),
      detail: has
        ? `${formatCount(m.semantic_hits)} hit · ${formatCount(m.semantic_misses)} miss`
        : undefined,
      icon: <IconSparkles size={13} />,
      visual: has ? (
        <Meter value={semanticRate} label="of semantic lookups" tone="accent" />
      ) : undefined,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {cards.map((card) => (
        <StatCard
          key={card.label}
          label={card.label}
          value={loading ? "" : card.value}
          detail={loading ? undefined : card.detail}
          icon={card.icon}
          visual={loading ? undefined : card.visual}
          loading={loading}
          className={card.className}
        />
      ))}
    </div>
  );
}

/* ── cache lookup pipeline ───────────────────────────────────────────────── */

function PipelineStage({
  label,
  value,
  detail,
  icon,
  fill,
  tone = "accent",
}: {
  label: string;
  value: string;
  detail: string;
  icon: ReactNode;
  fill?: number | null;
  tone?: "ok" | "accent";
}) {
  return (
    <div className="min-w-0 flex-1 rounded-control border border-line bg-canvas p-3">
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-2">
        <span className="shrink-0 text-ink-3">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-[20px] leading-7 font-semibold text-ink tabular-nums">{value}</span>
        <span className="min-w-0 text-[11px] leading-4 text-ink-3">{detail}</span>
      </div>
      {fill === undefined ? null : (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-pill bg-sunken">
          <div
            className={cn("h-full rounded-pill", tone === "ok" ? "bg-ok" : "bg-accent")}
            style={{ width: `${Math.round(Math.min(1, Math.max(0, fill ?? 0)) * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** The live cache story: request → exact → semantic → provider, with the
 * policy gate stated once underneath. */
function CachePipeline() {
  const { metrics } = useAppStore();
  const has = metrics !== null;
  const m = metrics ?? EMPTY_METRICS;

  const exactLookups = m.exact_hits + m.exact_misses;
  const semanticLookups = m.semantic_hits + m.semantic_misses;
  const count = (n: number) => (has ? formatCount(n) : "—");
  const lookupDetail = (misses: number) =>
    has ? `hit · ${formatCount(misses)} miss` : "waiting for /metrics";

  const stages: Array<{
    label: string;
    value: string;
    detail: string;
    icon: ReactNode;
    fill?: number | null;
    tone?: "ok" | "accent";
  }> = [
    {
      label: "Request",
      value: count(m.requests_total),
      detail: has ? "entered the gateway" : "waiting for /metrics",
      icon: <IconRequests size={12} />,
    },
    {
      label: "Exact cache",
      value: count(m.exact_hits),
      detail: lookupDetail(m.exact_misses),
      icon: <IconCache size={12} />,
      fill: ratio(m.exact_hits, exactLookups),
      tone: "ok",
    },
    {
      label: "Semantic cache",
      value: count(m.semantic_hits),
      detail: lookupDetail(m.semantic_misses),
      icon: <IconSparkles size={12} />,
      fill: ratio(m.semantic_hits, semanticLookups),
      tone: "accent",
    },
    {
      label: "Provider",
      value: count(m.provider_requests),
      detail: has ? `${formatCount(m.provider_errors)} errors` : "waiting for /metrics",
      icon: <IconProviders size={12} />,
    },
  ];

  return (
    <Card>
      <CardHeader
        title="Cache lookup pipeline"
        description="Live route of every request — a hit leaves before the provider is called."
        actions={
          <span className="text-[11px] text-ink-3 tabular-nums">
            {has ? `${formatCount(m.requests_total)} requests` : "no snapshot yet"}
          </span>
        }
      />
      <div className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
        {stages.map((stage, index) => (
          <Fragment key={stage.label}>
            {index > 0 ? (
              <IconArrowRight
                size={14}
                className="mx-auto shrink-0 rotate-90 self-center text-line-strong lg:rotate-0"
              />
            ) : null}
            <PipelineStage {...stage} />
          </Fragment>
        ))}
      </div>
      <p className="mt-3 flex items-start gap-2 rounded-control border border-line-subtle bg-sunken px-3 py-2 text-[11.5px] leading-5 text-ink-2">
        <IconShield size={14} className="mt-0.5 shrink-0 text-ink-3" />
        <span>
          <strong>How Relay works:</strong> Requests canonicalize (SHA-256), check{" "}
          <span className="font-mono text-ink">L1 Exact</span> first, then embed the latest turn (capped at 2.4K chars) for{" "}
          <span className="font-mono text-ink">L2 Semantic</span> lookup guarded by tenant/model/sampling, history-fingerprint, and lexical invariants (numbers, dates, negation, constraints){" "}
          {has && (m.semantic_guard_rejects ?? 0) > 0
            ? `(${formatCount(m.semantic_guard_rejects ?? 0)} guarded this session)`
            : ""}
          . Cache misses coalesce via single-flight and fail over across healthy providers with mid-session context adaptation.
        </span>
      </p>
    </Card>
  );
}

/* ── "Your usage" ────────────────────────────────────────────────────────── */

type UsageFetch = { kind: "ok"; data: TenantUsage } | { kind: "unavailable" };
type UsageState = { kind: "anonymous" } | UsageFetch;

/** "Your usage" — the registered-lane tenant slice from GET /v1/usage (the
 * product's own per-tenant contract). Anonymous traffic has no tenant slice:
 * the card says so instead of showing another set of gateway-wide zeros. */
function UsagePanel({ connection }: { connection: Connection }) {
  const registered = Boolean(connection.apiKey);
  // Annotated with the connection it came from so a key swap never flashes
  // the previous tenant's numbers.
  const [fetched, setFetched] = useState<{ key: string; result: UsageFetch } | null>(null);
  const connectionKey = `${connection.baseUrl}\u0000${connection.apiKey}`;

  useEffect(() => {
    const { baseUrl, apiKey } = connection;
    if (!apiKey) return; // anonymous lane: no tenant slice, no request
    const client = new GatewayClient({ baseUrl, apiKey });
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const data = await client.usage();
        if (alive)
          setFetched({
            key: `${baseUrl}\u0000${apiKey}`,
            result: data ? { kind: "ok", data } : { kind: "unavailable" },
          });
      } catch {
        if (alive) setFetched({ key: `${baseUrl}\u0000${apiKey}`, result: { kind: "unavailable" } });
      }
    };
    void load();
    // Same cadence as the store's /health + /metrics poll so the data
    // surfaces move together.
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [connection]);

  // Display state is fully derived at render: a derivable fact never needs an
  // effect-side setState (react-hooks/set-state-in-effect).
  const state: UsageState = !registered
    ? { kind: "anonymous" }
    : fetched && fetched.key === connectionKey
      ? fetched.result
      : { kind: "unavailable" };

  const usage = state.kind === "ok" ? state.data : null;
  const hitRate = usage
    ? ratio(
        usage.exact_hits + usage.semantic_hits,
        usage.exact_hits + usage.semantic_hits + usage.misses,
      )
    : null;

  return (
    <Card>
      <CardHeader
        title="Your usage"
        description="This gateway key's tenant slice — separate from the gateway-wide counters above."
      />
      {usage ? (
        <div aria-live="polite">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 xl:grid-cols-8">
            <StatCell value={formatCount(usage.requests)} label="requests" detail="under this key" />
            <StatCell value={formatCount(usage.exact_hits)} label="exact hits" detail="no provider call" />
            <StatCell
              value={formatCount(usage.semantic_hits)}
              label="semantic hits"
              detail="paraphrase reuse"
            />
            <StatCell value={formatCount(usage.misses)} label="misses" detail="reached a provider" />
            <StatCell value={passedRate(hitRate)} label="hit rate" detail="hits / decided" />
            <StatCell
              value={formatCount(usage.provider_calls_avoided)}
              label="calls avoided"
              detail="incl. coalesced"
            />
            <StatCell
              value={usage.requests > 0 ? formatLatency(usage.avg_latency_ms) : "--"}
              label="avg latency"
              detail="gateway round trip"
            />
            <StatCell value={formatCount(usage.coalesced)} label="coalesced" detail="single-flight joins" />
          </div>
          <p className="mt-3 text-[11px] leading-4 text-ink-3">
            <span className="font-mono">GET /v1/usage</span> · tenant{" "}
            <span className="font-mono" title={usage.tenant}>
              {usage.tenant.slice(0, 8)}…
            </span>
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="max-w-[80ch] text-[12.5px] leading-5 text-ink-2">
            {state.kind === "anonymous"
              ? "Anonymous try-out lane — per-tenant usage appears once a gateway key is registered and set in the connection menu."
              : "Usage unavailable — the gateway key was rejected (a gateway restart clears in-memory keys) or the gateway is unreachable."}
          </p>
          {state.kind === "anonymous" ? (
            <Link
              href="/providers"
              className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-accent-ink hover:underline"
            >
              Register a key
              <IconArrowRight size={12} />
            </Link>
          ) : null}
        </div>
      )}
    </Card>
  );
}

/* ── this browser session ────────────────────────────────────────────────── */

/** Counters measured from the replies this tab received. Hidden entirely while
 * it is all dead zeros — the rest of the page carries the real story. */
function SessionCard() {
  const { stats } = useAppStore();
  if (stats.requests === 0) return null;

  const tokens = sessionTotalTokens(stats);
  const hitRate = sessionHitRate(stats);

  return (
    <Card>
      <CardHeader
        title="This browser session"
        description="Measured from the replies this tab received — never gateway-wide."
        actions={
          stats.estimated ? (
            <Badge tone="neutral" title="Some provider replies reported no usage; ≈ marks estimates">
              ≈ estimated tokens
            </Badge>
          ) : undefined
        }
      />
      <div aria-live="polite" className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Meter
          value={hitRate}
          label="hit rate"
          detail={`${formatCount(stats.hits)} hit · ${formatCount(stats.misses)} miss`}
          tone="ok"
        />
        <StatCell
          value={formatCount(tokens)}
          label="tokens"
          detail={`${formatCount(stats.promptTokens)} in · ${formatCount(stats.completionTokens)} out`}
        />
        <StatCell
          value={formatCount(stats.hits)}
          label="provider calls avoided"
          detail={`${formatCount(stats.semanticHits)} semantic`}
        />
        <StatCell
          value={formatCount(stats.errors)}
          label="errors"
          detail={stats.errors > 0 ? "failed replies" : "none"}
          warn={stats.errors > 0}
        />
      </div>
    </Card>
  );
}

/* ── get started checklist ───────────────────────────────────────────────── */

interface Step {
  title: string;
  description: string;
  done: boolean;
  href: string;
  linkLabel: string;
}

/** Three-step onboarding, shown only while the gateway is cold or the lane is
 * anonymous. Every done/pending state is derived from real store state. */
function GetStarted() {
  const { status, connection, metrics, stats } = useAppStore();
  const m = metrics ?? EMPTY_METRICS;
  const registered = Boolean(connection.apiKey);
  const online = status === "online";
  // A cache HIT is only "done" on real evidence — traffic alone may be all misses.
  const sawHit = m.exact_hits + m.semantic_hits > 0 || stats.hits > 0;

  if (registered && m.requests_total > 0) return null;

  const steps: Step[] = [
    {
      title: "Gateway connected",
      description: online
        ? "The control plane is polling /health and /metrics every 30 s."
        : "Set the gateway URL and API key, then let the status pill turn green.",
      done: online,
      href: "/settings",
      linkLabel: "Connection settings",
    },
    {
      title: "Register a gateway key",
      description:
        "Providers → register a key to leave the anonymous try-out lane and get per-tenant usage.",
      done: registered,
      href: "/providers",
      linkLabel: "Open Providers",
    },
    {
      title: "See a cache HIT",
      description:
        "Send a prompt in the Playground, then send it again — the repeat should come back as a cache HIT.",
      done: sawHit,
      href: "/playground",
      linkLabel: "Open Playground",
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;

  return (
    <Card>
      <CardHeader
        title="Get started"
        description="Three steps from a cold gateway to your first cache HIT."
        actions={
          <span className="text-[11px] text-ink-3 tabular-nums">
            {doneCount} of {steps.length} done
          </span>
        }
      />
      <ol className="grid gap-2 md:grid-cols-3">
        {steps.map((step, index) => (
          <li
            key={step.title}
            className={cn(
              "flex min-w-0 items-start gap-3 rounded-control border p-3",
              step.done ? "border-line bg-sunken" : "border-line bg-canvas",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums",
                step.done ? "bg-ok-soft text-ok" : "bg-neutral-soft text-ink-3",
              )}
            >
              {step.done ? <IconCheck size={12} /> : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "text-[12.5px] leading-5 font-medium",
                    step.done ? "text-ink-2" : "text-ink",
                  )}
                >
                  {step.title}
                </span>
                <span className="sr-only">{step.done ? "(complete)" : "(pending)"}</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-4 text-ink-3">{step.description}</p>
              <Link
                href={step.href}
                className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-accent-ink hover:underline"
              >
                {step.linkLabel}
                <IconArrowRight size={11} />
              </Link>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/* ── raw metrics disclosure ──────────────────────────────────────────────── */

/** The 17 snake_case counters, demoted: collapsed by default so they never
 * dominate the landing page. */
function RawMetrics() {
  const { metrics } = useAppStore();
  const rows = metrics
    ? metricRows(metrics)
    : metricRows(EMPTY_METRICS).map(([key]) => [key, "—"] as [string, string]);

  return (
    <InspectorDisclosure title={`Raw metrics (${rows.length})`} defaultOpen={false}>
      <p className="mb-2 text-[11px] leading-4 text-ink-3">
        Every counter and derived average this view reads from{" "}
        <span className="font-mono">GET /metrics</span>. Values stay snake_case on purpose — this is
        the wire contract, demoted for debugging.
      </p>
      <Table>
        <THead>
          <TR>
            <TH>Metric</TH>
            <TH className="text-right">Value</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map(([key, value]) => (
            <TR key={key}>
              <TD className="font-mono text-[12px] text-ink-2">{key}</TD>
              <TD className="text-right font-mono text-[12px] text-ink tabular-nums">{value}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </InspectorDisclosure>
  );
}

/* ── page ────────────────────────────────────────────────────────────────── */

export default function OverviewPage() {
  const { connection } = useAppStore();

  return (
    <PageShell title="LLM Gateway" sub="Unified interface for multiple LLM providers">
      <HeroStrip />
      <GetStarted />
      <KpiGrid />
      <CachePipeline />
      <UsagePanel connection={connection} />
      <SessionCard />
      <RawMetrics />
    </PageShell>
  );
}
