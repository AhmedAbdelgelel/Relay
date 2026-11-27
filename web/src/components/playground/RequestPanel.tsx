"use client";

/**
 * Left request panel: the unified composer — model (with its routing pill),
 * a collapsible system prompt, the message box with the token estimate and the
 * primary Send/Stop control, the streaming toggle and the keyboard hints.
 *
 * Sampling leaves no UI: temperature/max_tokens are normalized by the gateway
 * (temperature ?? 1.0, no cap) and the cache identity follows that same
 * normalization, so nothing can drift between the wire and the cache key.
 * The gateway connection is edited in Settings (and the sidebar menu); the
 * technical surfaces (metrics, evidence, trace, session counters) only appear
 * when Settings → Advanced is on.
 */

import { useEffect, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { Button, Card, Kbd, Switch } from "@/components/ui";
import { IconChevronDown } from "@/components/ui/icons";
import { estimateTokens } from "@/lib/format";
import { cn } from "@/lib/cn";
import { type PlaygroundDraft } from "./draft";
import { ModelPicker } from "./ModelPicker";
import { IconArrowUp, IconStopSquare } from "./icons";

/** Composer auto-grow cap (legacy autoGrow(): 180px). */
const COMPOSER_MAX_HEIGHT = 180;

export interface RequestPanelProps {
  form: PlaygroundDraft;
  onPatch: (patch: Partial<PlaygroundDraft>) => void;
  running: boolean;
  onSendOrStop: () => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
}

export function RequestPanel({
  form,
  onPatch,
  running,
  onSendOrStop,
  composerRef,
}: RequestPanelProps) {
  const [streamHintOpen, setStreamHintOpen] = useState(false);

  // Auto-grow is imperative sizing (not design styling): measure and cap.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [form.user, composerRef]);

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // An Enter that confirms an IME composition (CJK input) must never send.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onSendOrStop();
    } else if (event.key === "Escape" && running) {
      event.preventDefault();
      onSendOrStop();
    }
  };

  const clear = () => {
    onPatch({ user: "", system: "" });
    composerRef.current?.focus();
  };

  const systemSet = form.system.trim().length > 0;
  const tokens = estimateTokens(form.user);

  return (
    <Card padded={false} className="lg:sticky lg:top-16">
      <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-4 py-2.5">
        <h2 className="text-[13px] leading-5 font-semibold text-ink">Composer</h2>
        <span className="hidden font-mono text-[11px] text-ink-3 sm:inline">
          POST /v1/chat/completions
        </span>
      </div>

      <div className="space-y-3 p-3.5 sm:p-4">
        <ModelPicker model={form.model} onSelect={(model) => onPatch({ model })} />

        {/* Progressive disclosure: the system prompt is optional, so it is one
            quiet row until the user actually needs it. */}
        <details className="group rounded-control border border-line bg-canvas">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-control px-2.5 py-2 select-none [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-2">
              System prompt
            </span>
            <span
              className={cn(
                "shrink-0 rounded-pill px-1.5 py-0.5 text-[10px] leading-4 font-medium",
                systemSet ? "bg-accent-soft text-accent-ink" : "bg-neutral-soft text-ink-3",
              )}
            >
              {systemSet ? "Set" : "Optional"}
            </span>
            <IconChevronDown
              size={12}
              className="shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180"
            />
          </summary>
          <div className="border-t border-line-subtle px-2.5 py-2">
            <label htmlFor="pg-system" className="sr-only">
              System prompt
            </label>
            <textarea
              id="pg-system"
              rows={2}
              value={form.system}
              onChange={(event) => onPatch({ system: event.target.value })}
              placeholder="You are a helpful assistant."
              className="block w-full resize-none bg-transparent px-0.5 py-0.5 text-[12.5px] leading-5 text-ink placeholder:text-placeholder focus-visible:outline-none"
            />
            <p className="mt-1 text-[11px] leading-4 text-ink-3">
              Sent as the first message on every request.
            </p>
          </div>
        </details>

        {/* The message box owns the primary action so Send/Stop sits exactly
            where the eye ends after typing. */}
        <div className="rounded-card border border-line bg-canvas p-2.5 transition-colors duration-150 focus-within:border-line-strong">
          <label htmlFor="pg-composer" className="sr-only">
            Message
          </label>
          <textarea
            id="pg-composer"
            ref={composerRef}
            rows={3}
            value={form.user}
            onChange={(event) => onPatch({ user: event.target.value })}
            onKeyDown={onComposerKeyDown}
            placeholder="Send a prompt through the gateway…"
            className="block max-h-[180px] w-full resize-none overflow-y-auto bg-transparent px-0.5 py-0.5 text-[13px] leading-5 text-ink placeholder:text-placeholder focus-visible:outline-none"
          />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle pt-2">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  id="pg-stream-label"
                  onClick={() => setStreamHintOpen((prev) => !prev)}
                  aria-expanded={streamHintOpen}
                  title="Streaming bypasses the exact cache"
                  className="-my-2 inline-flex items-center rounded-[5px] py-2 text-[11px] text-ink-3 underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:text-ink-2"
                >
                  Streaming
                </button>
                <Switch
                  checked={form.stream}
                  onToggle={() => onPatch({ stream: !form.stream })}
                  labelledBy="pg-stream-label"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  id="pg-multiturn-label"
                  title="Include prior thread messages in messages[]"
                  className="text-[11px] text-ink-3"
                >
                  Multi-turn
                </span>
                <Switch
                  checked={form.multiTurn}
                  onToggle={() => onPatch({ multiTurn: !form.multiTurn })}
                  labelledBy="pg-multiturn-label"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  id="pg-bypass-label"
                  title="Send x-cache-control: no-cache to force a fresh upstream call"
                  className="text-[11px] text-ink-3"
                >
                  Bypass cache
                </span>
                <Switch
                  checked={form.bypassCache}
                  onToggle={() => onPatch({ bypassCache: !form.bypassCache })}
                  labelledBy="pg-bypass-label"
                />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[11px] text-ink-3 tabular-nums">
                ≈ {tokens.toLocaleString("en-US")} tokens
              </span>
              <Button
                variant="primary"
                size="sm"
                onClick={onSendOrStop}
                aria-label={running ? "Stop request" : "Send request"}
                className="min-w-[92px]"
              >
                {running ? <IconStopSquare size={13} /> : <IconArrowUp size={13} />}
                {running ? "Stop" : "Send"}
              </Button>
            </div>
          </div>
        </div>

        {streamHintOpen ? (
          <p className="text-[11px] leading-4 text-ink-3">
            Streamed replies bypass the exact cache — an SSE stream cannot replay a stored blob.
            Toggle it off to exercise HIT / MISS behavior.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-3">
            <span className="flex items-center gap-1">
              <Kbd>Enter</Kbd> send
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Shift</Kbd>
              <span aria-hidden="true">+</span>
              <Kbd>Enter</Kbd> newline
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Esc</Kbd> stop
            </span>
          </div>
          <button
            type="button"
            onClick={clear}
            className="-my-2 inline-flex items-center rounded-[5px] px-1 py-2 text-[11px] text-ink-3 transition-colors duration-150 hover:text-ink"
          >
            Clear
          </button>
        </div>
      </div>
    </Card>
  );
}
