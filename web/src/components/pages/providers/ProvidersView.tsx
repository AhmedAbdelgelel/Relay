"use client";

/**
 * Providers (inventory §2.5): live cards from GET /providers with an
 * offline-safe static catalog fallback (rough edge #15 — the fallback uses the
 * live provider ids, labels and endpoints), plus the routing explainer.
 *
 * With a registered gateway key the view also fetches GET /v1/connections:
 * each card shows the tenant's own credential ("your key") or a Connect
 * button that preselects the connect form, which stores the key with POST
 * /v1/connections.
 *
 * Both fetches are cancelled on unmount / connection change, and a failed
 * poll keeps the last successful list rather than clearing it.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Badge, Button, Card, CardTitle, type BadgeTone } from "@/components/ui";
import { IconBolt, IconCache, IconRefresh, IconShield } from "@/components/ui/icons";
import { PageShell } from "@/components/pages/shared/PageShell";
import { GatewayClient } from "@/lib/gateway";
import { useAppStore, type ConnectionStatus } from "@/lib/store";
import type { ConnectionsResult, ProviderStatus } from "@/lib/types";
import { AddProviderCard } from "./AddProviderCard";
import { PROVIDER_CATALOG } from "./catalog";
import { ProviderCard, type ProviderCardData, type ProviderRenderState } from "./ProviderCard";

function Mono({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-[5px] border border-line-subtle bg-canvas px-1 py-px font-mono text-[11.5px] text-ink-2">
      {children}
    </code>
  );
}

/** The three routing guarantees, presented as one row of explainers. */
const ROUTING_EXPLAINERS: { title: string; icon: ReactNode; body: ReactNode }[] = [
  {
    title: "Model-prefix routing",
    icon: <IconBolt size={13} />,
    body: (
      <>
        <Mono>gpt-* → openai</Mono> · <Mono>claude-* → anthropic</Mono> ·{" "}
        <Mono>gemini-* → gemini</Mono> · <Mono>groq/* → groq</Mono> · <Mono>deepseek-* / *-free → opencode</Mono>.
      </>
    ),
  },
  {
    title: "Outage failover & breakers",
    icon: <IconCache size={13} />,
    body: (
      <>
        A shared circuit breaker opens after transient 429/5xx failures, honors{" "}
        <Mono>Retry-After</Mono>, and fails over across <Mono>x-fallback-providers</Mono> with
        automatic model remapping — leaving 400/404 validation errors un-tripped.
      </>
    ),
  },
  {
    title: "Mid-session provider switch",
    icon: <IconShield size={13} />,
    body: (
      <>
        Switching models mid-conversation normalizes multi-turn message roles, merges multiple
        system messages cleanly, and adapts temperature/sampling quirks per vendor without breaking
        the thread.
      </>
    ),
  },
];

/** Gateway health chip for the stat strip (shared store, no extra fetch). */
const GATEWAY: Record<ConnectionStatus, { tone: BadgeTone; label: string }> = {
  checking: { tone: "neutral", label: "gateway checking" },
  online: { tone: "hit", label: "gateway online" },
  offline: { tone: "miss", label: "gateway offline" },
  error: { tone: "err", label: "gateway error" },
};

export function ProvidersView() {
  const { connection, offline, status } = useAppStore();
  const [live, setLive] = useState<ProviderStatus[] | null>(null);
  const [connections, setConnections] = useState<ConnectionsResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [connectTarget, setConnectTarget] = useState<{ provider: string; token: number } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const client = new GatewayClient(connection);
    client
      .providers(controller.signal)
      .then((next) => {
        if (cancelled) return;
        setLive(Array.isArray(next) ? next : null);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [connection, reload]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const client = new GatewayClient(connection);
    client
      .connections(controller.signal)
      .then((next) => {
        if (!cancelled) setConnections(next);
      })
      .catch(() => {
        if (!cancelled) setConnections(null);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [connection, reload]);

  const refresh = useCallback(() => setReload((tick) => tick + 1), []);

  const handleConnect = useCallback((providerId: string) => {
    setConnectTarget((prev) => ({ provider: providerId, token: (prev?.token ?? 0) + 1 }));
    document
      .getElementById("connect-provider-card")
      ?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, []);

  const connectionFor = (providerId: string) =>
    connections?.connections.find((entry) => entry.provider === providerId) ?? null;

  const unreachable = failed || offline;
  const entries: ProviderCardData[] =
    live ?? PROVIDER_CATALOG.map((entry) => ({ ...entry, configured: false, active: false }));
  const state: ProviderRenderState =
    live !== null ? "live" : unreachable ? "offline" : "checking";
  const activeId = live?.find((provider) => provider.active)?.id ?? null;
  const liveLine =
    live !== null
      ? `live · ${live.filter((provider) => provider.configured).length}/${live.length} configured${
          activeId ? ` · default ${activeId}` : ""
        }`
      : unreachable
        ? "offline · showing static catalog"
        : "checking /providers…";
  const gateway = GATEWAY[status];

  return (
    <PageShell
      title="Providers"
      sub="One unified interface — Gateway → Router → Adapter — with canonical translation at the edge."
      actions={
        <Button size="sm" onClick={refresh} disabled={live === null && !unreachable}>
          <IconRefresh size={12} />
          Refresh
        </Button>
      }
    >
      <Card
        padded={false}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="shrink-0 text-[12px] font-medium text-ink">
            {entries.length} providers
          </span>
          <span aria-hidden="true" className="shrink-0 text-[12px] leading-5 text-ink-3">
            ·
          </span>
          <span
            aria-live="polite"
            className="min-w-0 font-mono text-[11.5px] leading-5 text-ink-2"
          >
            {liveLine}
          </span>
        </div>
        <Badge tone={gateway.tone} dot className="shrink-0">
          {gateway.label}
        </Badge>
      </Card>

      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {entries.map((provider) => (
          <li key={provider.id} data-provider={provider.id} className="min-w-0">
            <ProviderCard
              provider={provider}
              state={state}
              connection={connectionFor(provider.id)}
              onConnect={connection.apiKey ? handleConnect : undefined}
            />
          </li>
        ))}
      </ul>

      <div id="connect-provider-card" className="scroll-mt-16">
        <AddProviderCard
          key={`connect-${connectTarget?.provider ?? "none"}-${connectTarget?.token ?? 0}`}
          live={live}
          onRegistered={refresh}
          initialProvider={connectTarget?.provider}
        />
      </div>

      <Card>
        <CardTitle>How routing works</CardTitle>
        <div className="grid gap-3 sm:grid-cols-3">
          {ROUTING_EXPLAINERS.map(({ title, icon, body }) => (
            <div
              key={title}
              className="min-w-0 rounded-control border border-line-subtle bg-canvas p-3"
            >
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                <span className="grid size-6 shrink-0 place-items-center rounded-[6px] border border-line-subtle bg-surface text-ink-2">
                  {icon}
                </span>
                {title}
              </div>
              <p className="mt-2 text-[12px] leading-5 text-ink-2">{body}</p>
            </div>
          ))}
        </div>
      </Card>
    </PageShell>
  );
}
