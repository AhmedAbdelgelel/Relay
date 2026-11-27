"use client";

/**
 * Settings — the home for the connection, playground preferences and the live
 * gateway configuration.
 *
 * Advanced gates the deep technical surfaces: with it off the playground shows
 * the chat plus the compact cache verdict/hint (no metrics lines, evidence
 * cards, trace or session counters). The last captured exchange and the
 * gateway's cache configuration live here so the chat surface stays simple,
 * and each card links to the deep inspector route it belongs to.
 */

import Link from "next/link";
import { useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Switch,
  buttonClasses,
  useToast,
} from "@/components/ui";
import {
  IconArrowUpRight,
  IconCache,
  IconChevronDown,
  IconRequests,
  IconSettings,
  IconShield,
} from "@/components/ui/icons";
import { ConnectionFields } from "@/components/playground/ConnectionFields";
import { PageShell } from "@/components/pages/shared/PageShell";
import { cn } from "@/lib/cn";
import { formatLatency } from "@/lib/format";
import { GatewayClient } from "@/lib/gateway";
import { useAppStore } from "@/lib/store";

/** Accent-ink underlined link used for every in-card deep link. */
const LINK =
  "inline-flex min-h-8 items-center gap-1 rounded-[4px] px-1 -mx-1 text-[12px] font-medium text-accent-ink underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:text-accent";

const STATUS_TONE = {
  checking: "neutral",
  online: "hit",
  offline: "miss",
  error: "err",
} as const;

/** Label/value row with a hairline; the value is truncated, never clipped. */
function InfoRow({
  label,
  mono = false,
  children,
}: {
  label: ReactNode;
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3 border-b border-line-subtle py-1.5 last:border-b-0">
      <span className="min-w-0 text-[12px] leading-5 text-ink-3">{label}</span>
      <span
        className={cn(
          "min-w-0 truncate text-right text-[12px] leading-5 text-ink",
          mono && "font-mono",
        )}
      >
        {children}
      </span>
    </div>
  );
}

/** Raw payload behind a disclosure — technical depth stays one click away. */
function JsonDisclosure({ title, body }: { title: string; body: string }) {
  return (
    <details className="group overflow-hidden rounded-control border border-line bg-canvas">
      <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-medium text-ink-2 transition-colors duration-150 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate">{title}</span>
        <IconChevronDown
          size={12}
          className="shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180"
        />
      </summary>
      <pre className="max-h-56 overflow-auto border-t border-line px-3 py-2 font-mono text-[11px] leading-4 break-all whitespace-pre-wrap text-ink-2">
        {body}
      </pre>
    </details>
  );
}

/**
 * "Test connection": re-poll /health through the store and report back with a
 * toast — success when the poller flips the store online within ~1.5 s, an
 * honest error otherwise. No new API surface: refresh() is the shared poller.
 */
function TestConnectionButton() {
  const { connection, refresh } = useAppStore();
  const { push } = useToast();
  const [testing, setTesting] = useState(false);

  // One direct GET /health through the same client the rest of the app uses:
  // the answer is immediate, and the outcome maps 1:1 to a toast. The shared
  // poller is resynced afterwards, so the header status agrees with the toast.
  const onClick = (): void => {
    setTesting(true);
    void (async () => {
      try {
        const health = await new GatewayClient(connection).health();
        push(
          health.ok
            ? "Gateway reachable — /health answered."
            : "Gateway answered, but /health reports not-ok.",
          health.ok ? "success" : "error",
        );
      } catch {
        push("No /health response — the gateway still looks unreachable.", "error");
      } finally {
        setTesting(false);
        refresh();
      }
    })();
  };

  return (
    <Button size="sm" variant="secondary" loading={testing} onClick={onClick}>
      {testing ? "Testing…" : "Test connection"}
    </Button>
  );
}

export function SettingsView() {
  const { connection, advanced, setAdvanced, health, status, lastIO } = useAppStore();
  const config = health?.config;
  const registered = connection.apiKey.trim() !== "";

  return (
    <PageShell
      title="Settings"
      sub="Gateway connection, playground preferences and the live cache configuration."
    >
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card className="flex min-w-0 flex-col">
          <CardHeader
            title="Gateway"
            description="Where this control plane sends requests."
            icon={<IconSettings size={14} />}
            actions={<TestConnectionButton />}
          />
          <ConnectionFields />
          <div className="mt-3 border-t border-line-subtle pt-1">
            <InfoRow label="Gateway status">
              <Badge tone={STATUS_TONE[status]} dot>
                {status}
              </Badge>
            </InfoRow>
            <InfoRow label="Lane">
              <Badge tone={registered ? "accent" : "bypass"}>
                {registered ? "registered key" : "try-out — anonymous"}
              </Badge>
            </InfoRow>
            <InfoRow label="Default provider" mono>
              {health?.provider ?? "—"}
            </InfoRow>
            <InfoRow label="Cache backend" mono>
              {health?.cache ?? "—"}
            </InfoRow>
          </div>
        </Card>

        <Card className="flex min-w-0 flex-col">
          <CardHeader
            title="Preferences"
            description="What the playground shows by default."
            icon={<IconShield size={14} />}
          />
          <div className="flex items-start justify-between gap-4 border-b border-line-subtle py-2">
            <div className="min-w-0">
              <p id="advanced-label" className="text-[12px] leading-5 font-medium text-ink">
                Show technical details
              </p>
              <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
                In the playground: per-reply metrics, the full cache-evidence card, the request
                trace and the session counters. Off, the playground keeps the chat plus the
                compact cache verdict and hint.
              </p>
            </div>
            <Switch
              checked={advanced}
              onToggle={() => setAdvanced(!advanced)}
              labelledBy="advanced-label"
              className="mt-0.5"
            />
          </div>
          <InfoRow label="Playground detail">
            <Badge tone={advanced ? "accent" : "disabled"}>
              {advanced ? "advanced" : "compact"}
            </Badge>
          </InfoRow>
        </Card>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card className="flex min-w-0 flex-col">
          <CardHeader
            title="Cache configuration"
            description={
              <>
                Live from <span className="font-mono">GET /health</span>.
              </>
            }
            icon={<IconCache size={14} />}
            actions={
              <Link href="/cache" className={LINK}>
                Cache
                <IconArrowUpRight size={11} />
              </Link>
            }
          />
          {config ? (
            <div className="grid gap-x-6 xl:grid-cols-2">
              <div className="min-w-0">
                <InfoRow label="Exact cache">
                  <Badge tone={config.cacheEnabled ? "hit" : "disabled"}>
                    {config.cacheEnabled ? "enabled" : "disabled"}
                  </Badge>
                </InfoRow>
                <InfoRow label="Exact TTL" mono>
                  {config.cacheTtlSec}s
                </InfoRow>
                <InfoRow label="Upstream timeout" mono>
                  {config.upstreamTimeoutMs} ms
                </InfoRow>
              </div>
              <div className="min-w-0">
                <InfoRow label="Semantic cache">
                  <Badge tone={config.semanticEnabled ? "semantic" : "disabled"}>
                    {config.semanticEnabled ? "enabled" : "disabled"}
                  </Badge>
                </InfoRow>
                <InfoRow label="Similarity threshold" mono>
                  {config.semanticThreshold}
                </InfoRow>
                <InfoRow label="Top-K lookups" mono>
                  {config.semanticTopK}
                </InfoRow>
                <InfoRow label="Semantic TTL" mono>
                  {config.semanticTtlSec}s
                </InfoRow>
                <InfoRow label="Lexical guard">
                  <Badge tone={config.semanticLexicalGuard !== false ? "ok" : "disabled"}>
                    {config.semanticLexicalGuard !== false ? "active" : "off"}
                  </Badge>
                </InfoRow>
                {config.fallbackProviders?.length ? (
                  <InfoRow label="Failover chain" mono>
                    {config.fallbackProviders.join(" -> ")}
                  </InfoRow>
                ) : null}
              </div>
            </div>
          ) : (
            <p className="text-[12px] leading-5 text-ink-3">
              Gateway offline — configuration appears once{" "}
              <span className="font-mono">/health</span> responds.
            </p>
          )}
        </Card>

        <Card className="flex min-w-0 flex-col">
          <CardHeader
            title="Last exchange"
            description="The most recent chat this browser sent through the gateway."
            icon={<IconRequests size={14} />}
            actions={
              <Link href="/requests" className={LINK}>
                Requests
                <IconArrowUpRight size={11} />
              </Link>
            }
          />
          {lastIO ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-ink-2">
                <Badge
                  tone={
                    lastIO.evidence.cache === "HIT"
                      ? "hit"
                      : lastIO.evidence.cache === "SEMANTIC_HIT"
                        ? "semantic"
                        : lastIO.evidence.cache === "MISS"
                          ? "miss"
                          : "bypass"
                  }
                >
                  {lastIO.evidence.cache ?? "—"}
                </Badge>
                <span>
                  model <span className="font-mono text-ink">{lastIO.payload.model}</span>
                </span>
                <span>
                  mode <span className="font-mono text-ink">{lastIO.mode}</span>
                </span>
                {lastIO.usage ? (
                  <span className="tabular-nums">
                    tokens{" "}
                    <span className="font-mono text-ink">{lastIO.usage.prompt_tokens}</span>+
                    <span className="font-mono text-ink">{lastIO.usage.completion_tokens}</span>
                  </span>
                ) : null}
                {typeof lastIO.evidence.latencyMs === "number" ? (
                  <span className="tabular-nums">
                    gateway{" "}
                    <span className="font-mono text-ink">
                      {formatLatency(lastIO.evidence.latencyMs)}
                    </span>
                  </span>
                ) : null}
                {lastIO.evidence.requestId ? (
                  <span
                    className="font-mono text-[11px] text-ink-3"
                    title={lastIO.evidence.requestId}
                  >
                    {lastIO.evidence.requestId.slice(0, 8)}
                  </span>
                ) : null}
              </div>
              <div className="space-y-2">
                <JsonDisclosure
                  title="Request payload"
                  body={JSON.stringify(lastIO.payload, null, 2)}
                />
                <JsonDisclosure
                  title="Canonical form (cache identity)"
                  body={lastIO.canonical}
                />
                <JsonDisclosure
                  title={lastIO.error ? "Error" : "Response"}
                  body={lastIO.error ?? lastIO.text}
                />
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<IconRequests size={18} />}
              title="No exchange yet"
              detail="No exchange captured yet — send one from the Playground and it lands here."
              action={
                <Link href="/playground" className={buttonClasses("primary", "sm")}>
                  Open Playground
                </Link>
              }
            />
          )}
        </Card>
      </div>
    </PageShell>
  );
}
