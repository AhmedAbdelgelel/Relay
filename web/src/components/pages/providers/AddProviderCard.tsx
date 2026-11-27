"use client";

/**
 * Connect a provider (Providers page). Two modes, one card:
 *
 * - A registered gateway key is adopted (connection.apiKey): POST
 *   /v1/connections — attach your own upstream key and optional base URL for
 *   one provider on that gateway key. A provider card's Connect button
 *   remounts this card with initialProvider preselected.
 * - No gateway key yet: POST /v1/register — store the upstream key, issue a
 *   gateway key (shown exactly once) and adopt it. The register form also
 *   takes an optional upstream URL (stored as the credential's base_url) and
 *   the GATEWAY address (empty = same origin).
 *
 * Free tier: OpenRouter's :free models are billed $0 — pick one in the
 * Playground's model picker.
 */

import { useState, type FormEvent } from "react";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { IconAlert, IconCheck, IconPlus } from "@/components/ui/icons";
import { GatewayClient } from "@/lib/gateway";
import { useAppStore } from "@/lib/store";
import type { ConnectResult, ProviderStatus, RegisterResult } from "@/lib/types";
import { PROVIDER_CATALOG } from "./catalog";

interface ProviderOption {
  id: string;
  label: string;
  endpoint: string;
  models: string[];
  configured: boolean;
}

function optionsFrom(live: ProviderStatus[] | null): ProviderOption[] {
  if (live !== null) return live;
  return PROVIDER_CATALOG.map((entry) => ({ ...entry, configured: false }));
}

function ProviderOptions({ options }: { options: ProviderOption[] }) {
  return (
    <>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
          {option.configured ? " · server key" : ""}
        </option>
      ))}
    </>
  );
}

/** One-line routing/upstream note shared by both forms. */
function RoutingNote({
  mode,
  provider,
  providerId,
  freeCount,
}: {
  mode: "register" | "connect";
  provider: ProviderOption | undefined;
  providerId: string;
  freeCount: number;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-control border border-line-subtle bg-canvas px-3 py-2 text-[11px] leading-4 text-ink-3 sm:col-span-2">
      <span className="min-w-0">
        {mode === "connect" ? "Routing: " : "Upstream: "}
        <span className="font-mono break-all">
          {mode === "connect"
            ? `${provider?.models[0] ?? "*"} → ${providerId}`
            : (provider?.endpoint ?? "—")}
        </span>{" "}
        <span className="text-placeholder">
          {mode === "connect"
            ? "(this gateway key only)"
            : "(gateway default — override with your own URL)"}
        </span>
      </span>
      {freeCount > 0 ? (
        <span className="shrink-0 text-ok">
          $0 tier · {freeCount} free models — pick one in the Playground
        </span>
      ) : null}
    </div>
  );
}

/** Sticky action row: the submit of the form stays in reach while scrolling. */
function ActionRow({
  busy,
  idleLabel,
  busyLabel,
  hint,
}: {
  busy: boolean;
  idleLabel: string;
  busyLabel: string;
  hint: string;
}) {
  return (
    <div className="sticky bottom-0 z-10 -mx-5 -mb-5 mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-b-card border-t border-line bg-surface px-5 py-3 sm:col-span-2">
      <Button variant="primary" type="submit" disabled={busy} loading={busy}>
        {busy ? busyLabel : idleLabel}
      </Button>
      <span className="min-w-0 text-[11px] leading-4 text-ink-3">{hint}</span>
    </div>
  );
}

/** Inline form-level error (role="alert", announced). */
function ErrorLine({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-1.5 rounded-control border border-err/25 bg-err-soft px-3 py-2 text-[12px] leading-5 text-err sm:col-span-2"
    >
      <IconAlert size={13} className="mt-1 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}

export function AddProviderCard({
  live,
  onRegistered,
  initialProvider,
}: {
  live: ProviderStatus[] | null;
  onRegistered?: () => void;
  /** Preselected provider when the card is remounted from a card's Connect. */
  initialProvider?: string;
}) {
  const { connection, setConnection } = useAppStore();
  const options = optionsFrom(live);
  const hasGatewayKey = connection.apiKey !== "";

  const [provider, setProvider] = useState(initialProvider ?? "openrouter");
  const [name, setName] = useState("playground");
  const [providerKey, setProviderKey] = useState("");
  const [upstreamUrl, setUpstreamUrl] = useState("");
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegisterResult | null>(null);
  const [connected, setConnected] = useState<ConnectResult | null>(null);

  const selected = options.find((option) => option.id === provider) ?? options[0];
  // The live list can arrive after mount: derive the effective id instead of
  // syncing state in an effect, so the picker and the submitted value agree.
  const effectiveProvider = options.some((option) => option.id === provider)
    ? provider
    : (options[0]?.id ?? provider);
  const freeCount = selected ? selected.models.filter((model) => model.endsWith(":free")).length : 0;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!providerKey.trim()) {
      setError("Paste the provider API key to register.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Register against exactly the entered gateway; the returned key is the
      // only secret this browser will ever hold.
      const client = new GatewayClient({ baseUrl: baseUrl.trim(), apiKey: "" });
      const issued = await client.register({
        name: name.trim() || "playground",
        provider: effectiveProvider,
        providerKey: providerKey.trim(),
        baseUrl: upstreamUrl.trim(),
      });
      setResult(issued);
      setProviderKey("");
      setUpstreamUrl("");
      onRegistered?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onConnect = async (event: FormEvent) => {
    event.preventDefault();
    if (!providerKey.trim()) {
      setError("Paste the provider API key to connect.");
      return;
    }
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      const client = new GatewayClient(connection);
      const result = await client.connectProvider({
        provider: effectiveProvider,
        providerKey: providerKey.trim(),
        baseUrl: upstreamUrl.trim(),
      });
      setConnected(result);
      setProviderKey("");
      setUpstreamUrl("");
      onRegistered?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const useKey = () => {
    if (!result) return;
    setConnection({ baseUrl: baseUrl.trim(), apiKey: result.key });
    setResult(null);
    setConnected(null);
    onRegistered?.();
  };

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-control border border-line-subtle bg-sunken text-ink-2"
          >
            <IconPlus size={14} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[13px] leading-5 font-semibold text-ink">
              {hasGatewayKey ? "Connect a provider" : "Add a provider"}
            </h2>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
              {hasGatewayKey
                ? "Attach your own upstream key on this gateway key — caching and usage stay scoped to your tenant."
                : "Register your upstream key and the gateway issues a key that unlocks caching and account-scoped usage."}
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded-pill border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-3">
          {hasGatewayKey ? "POST /v1/connections" : "POST /v1/register"}
        </span>
      </div>

      {result ? (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-control border border-line-subtle bg-ok-soft px-3 py-2">
            <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-ok-soft text-ok">
              <IconCheck size={12} />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] leading-5 font-medium text-ink">
                Registered with <span className="font-mono">{result.provider}</span>
              </p>
              <p className="text-[11px] leading-4 text-ink-3">
                Tenant <span className="font-mono">{result.tenant_id.slice(0, 8)}…</span> — the
                gateway key below is shown exactly once.
              </p>
            </div>
          </div>
          <div className="rounded-control border border-line bg-canvas px-3 py-2">
            <div className="text-[11px] text-ink-3">
              Gateway key — shown exactly once, stored nowhere in this browser until you use it
            </div>
            <div className="mt-1 font-mono text-[12px] break-all text-ink">{result.key}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={useKey}>
              Use this key
            </Button>
            <Button variant="secondary" onClick={() => setResult(null)}>
              Register another
            </Button>
          </div>
        </div>
      ) : hasGatewayKey ? (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => void onConnect(event)}>
          <Field label="Provider" htmlFor="cp-provider">
            <Select
              id="cp-provider"
              value={effectiveProvider}
              onChange={(event) => setProvider(event.target.value)}
            >
              <ProviderOptions options={options} />
            </Select>
          </Field>
          <Field
            label="Upstream URL (optional)"
            htmlFor="cp-upstream"
            hint={`Gateway default: ${selected?.endpoint ?? "—"}`}
          >
            <Input
              id="cp-upstream"
              type="text"
              value={upstreamUrl}
              onChange={(event) => setUpstreamUrl(event.target.value)}
              placeholder="gateway default"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Provider API key" htmlFor="cp-key" className="sm:col-span-2">
            <Input
              id="cp-key"
              type="password"
              value={providerKey}
              onChange={(event) => setProviderKey(event.target.value)}
              placeholder="stored encrypted on the gateway for this gateway key's tenant"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <RoutingNote
            mode="connect"
            provider={selected}
            providerId={effectiveProvider}
            freeCount={freeCount}
          />
          {connected ? (
            <p
              role="status"
              className="flex items-start gap-1.5 rounded-control border border-line-subtle bg-ok-soft px-3 py-2 text-[12px] leading-5 text-ok sm:col-span-2"
            >
              <IconCheck size={13} className="mt-1 shrink-0" />
              <span className="min-w-0 break-words">
                Connected <span className="font-mono">{connected.provider}</span> →{" "}
                <span className="font-mono break-all">{connected.endpoint}</span> — chats for this
                provider now use your key.
              </span>
            </p>
          ) : null}
          {error ? <ErrorLine message={error} /> : null}
          <ActionRow
            busy={busy}
            idleLabel="Connect provider"
            busyLabel="Connecting…"
            hint="Replaces any existing key for this provider · shown nowhere after saving."
          />
        </form>
      ) : (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => void onSubmit(event)}>
          <Field label="Provider" htmlFor="ap-provider">
            <Select
              id="ap-provider"
              value={effectiveProvider}
              onChange={(event) => setProvider(event.target.value)}
            >
              <ProviderOptions options={options} />
            </Select>
          </Field>
          <Field label="Workspace name" htmlFor="ap-name">
            <Input
              id="ap-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Provider API key" htmlFor="ap-key" className="sm:col-span-2">
            <Input
              id="ap-key"
              type="password"
              value={providerKey}
              onChange={(event) => setProviderKey(event.target.value)}
              placeholder="stored encrypted on the gateway"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field
            label="Upstream URL (optional)"
            htmlFor="ap-upstream"
            hint={`Gateway default: ${selected?.endpoint ?? "—"}`}
          >
            <Input
              id="ap-upstream"
              type="text"
              value={upstreamUrl}
              onChange={(event) => setUpstreamUrl(event.target.value)}
              placeholder="gateway default"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Gateway URL" htmlFor="ap-base">
            <Input
              id="ap-base"
              type="text"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="same origin (leave empty)"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <RoutingNote
            mode="register"
            provider={selected}
            providerId={effectiveProvider}
            freeCount={freeCount}
          />
          {error ? <ErrorLine message={error} /> : null}
          <ActionRow
            busy={busy}
            idleLabel="Register key"
            busyLabel="Registering…"
            hint="Issues a gateway key for the registered lane — caching and scoped usage included."
          />
        </form>
      )}
    </Card>
  );
}
