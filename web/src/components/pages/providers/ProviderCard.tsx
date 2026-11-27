"use client";

import { useState } from "react";
import { Badge, Button, Card, CardFooter } from "@/components/ui";
import { IconShield } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { BreakerStatus } from "@/lib/types";

export interface ProviderCardData {
  id: string;
  label: string;
  endpoint: string;
  models: string[];
  configured: boolean;
  active: boolean;
  health?: BreakerStatus;
}

export type ProviderRenderState = "live" | "offline" | "checking";

/** The tenant's own credential for one provider (GET /v1/connections). */
export interface ProviderKeyConnection {
  /** Effective upstream URL: the tenant's base_url or the gateway default. */
  endpoint: string;
}

/** Show up to 6 models; the rest stay behind an aria-expanded "+N more". */
const MAX_VISIBLE_MODELS = 6;

const CHIP =
  "max-w-full truncate rounded-[6px] border border-line-subtle bg-canvas px-1.5 py-0.5 font-mono text-[11px] leading-4 text-ink-2";

/**
 * Model ids as chips. All ids stay reachable: the first six render, the
 * overflow sits behind "+N more" (the hidden ids are also listed in the
 * button title), so a provider with a long catalog never bloats the card.
 */
function ModelChips({ models }: { models: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const overflow = models.length - MAX_VISIBLE_MODELS;
  const visible = expanded || overflow <= 0 ? models : models.slice(0, MAX_VISIBLE_MODELS);
  const hidden = models.slice(MAX_VISIBLE_MODELS);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((model) => (
        <span key={model} title={model} className={CHIP}>
          {model}
        </span>
      ))}
      {overflow > 0 ? (
        <button
          type="button"
          aria-expanded={expanded}
          title={hidden.join(", ")}
          onClick={() => setExpanded((value) => !value)}
          className="h-8 rounded-[6px] border border-line px-2.5 text-[11px] leading-4 text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink"
        >
          {expanded ? "Show less" : `+${overflow} more`}
        </button>
      ) : null}
    </div>
  );
}

/** First-letter tile; the brand gradient marks the active/default provider. */
function Monogram({ label, id, active }: { label: string; id: string; active: boolean }) {
  const letter = (label.trim() || id.trim() || "?").charAt(0).toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-control text-[13px] font-semibold shadow-card",
        active ? "bg-brand text-white" : "border border-line bg-sunken text-ink-2",
      )}
    >
      {letter}
    </span>
  );
}

/** Single source of truth for the status dot + label (no duplicated badge row). */
function statusView(
  state: ProviderRenderState,
  configured: boolean,
): { dot: string; label: string } {
  if (state === "offline") return { dot: "bg-ink-3", label: "Unknown (offline)" };
  if (state === "checking") return { dot: "bg-warn animate-pulse", label: "Checking…" };
  return configured
    ? { dot: "bg-ok", label: "Connected" }
    : { dot: "bg-ink-3", label: "Not configured" };
}

/**
 * One provider card: monogram + name + a single status line (+ "default"
 * badge for the active provider), then endpoint and model chips, and a footer
 * for the tenant credential ("your key" / Connect). The footer sits on
 * mt-auto so cards in a row share the same height and bottom line.
 */
export function ProviderCard({
  provider,
  state,
  connection,
  onConnect,
}: {
  provider: ProviderCardData;
  state: ProviderRenderState;
  connection?: ProviderKeyConnection | null;
  /** Present when a gateway key is adopted: preselects the connect form. */
  onConnect?: (providerId: string) => void;
}) {
  const status = statusView(state, provider.configured);
  const live = state === "live";
  const models = provider.models ?? [];

  return (
    <Card padded={false} className="flex h-full min-w-0 flex-col">
      <div className="flex items-start gap-2.5 px-4 pt-4 pb-3">
        <Monogram label={provider.label} id={provider.id} active={provider.active} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <h3 className="min-w-0 truncate text-[13px] leading-5 font-semibold text-ink">
              {provider.label}
            </h3>
            {provider.active ? <Badge tone="accent">default</Badge> : null}
            {provider.health ? (
              <Badge
                tone={
                  provider.health.state === "open"
                    ? "err"
                    : provider.health.state === "half_open"
                      ? "miss"
                      : "neutral"
                }
              >
                {provider.health.state === "open"
                  ? `breaker open (${Math.ceil(provider.health.cooldownRemainingMs / 1000)}s)`
                  : provider.health.state === "half_open"
                    ? "half-open"
                    : "breaker closed"}
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-ink-3">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", status.dot)} />
            <span className="min-w-0 truncate">{status.label}</span>
          </p>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4">
        <div className="min-w-0">
          <div className="text-[11px] leading-4 text-ink-3">Endpoint</div>
          <p
            className="mt-1 font-mono text-[11px] leading-4 break-all text-ink-2"
            title={provider.endpoint || undefined}
          >
            {provider.endpoint || "—"}
          </p>
        </div>
        <div className="min-w-0">
          <div className="text-[11px] leading-4 text-ink-3">
            Models <span className="tabular-nums">({models.length})</span>
          </div>
          <div className="mt-1">
            <ModelChips models={models} />
          </div>
        </div>
      </div>

      {live ? (
        connection ? (
          <CardFooter className="mt-auto flex-wrap gap-x-2 gap-y-1">
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-ink-3">
              <IconShield size={12} className="shrink-0" />
              your key
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
              <span className="min-w-0 max-w-full break-all font-mono text-[11px] leading-4 text-ink-2">
                {connection.endpoint}
              </span>
              <Badge tone="hit">connected</Badge>
            </span>
          </CardFooter>
        ) : onConnect != null ? (
          <CardFooter className="mt-auto">
            <span className="min-w-0 truncate text-[11px] text-ink-3">
              your key · not connected
            </span>
            <Button size="sm" variant="secondary" onClick={() => onConnect(provider.id)}>
              Connect
            </Button>
          </CardFooter>
        ) : (
          <CardFooter className="mt-auto">
            <span className="min-w-0 truncate text-[11px] text-ink-3">
              {provider.configured ? "server key" : "no upstream key"}
            </span>
          </CardFooter>
        )
      ) : null}
    </Card>
  );
}
