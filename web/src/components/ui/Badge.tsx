import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type BadgeTone =
  | "hit"
  | "semantic"
  | "miss"
  | "bypass"
  | "disabled"
  | "neutral"
  | "accent"
  | "ok"
  | "warn"
  | "err"
  | "info";

const TONES: Record<BadgeTone, string> = {
  hit: "bg-ok-soft text-ok",
  semantic: "bg-accent-soft text-accent-ink",
  miss: "bg-warn-soft text-warn",
  bypass: "bg-neutral-soft text-ink-2",
  disabled: "bg-neutral-soft text-ink-3",
  neutral: "bg-neutral-soft text-ink-2",
  accent: "bg-accent-soft text-accent-ink",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  err: "bg-err-soft text-err",
  info: "bg-accent-soft text-accent-ink",
};

const DOTS: Record<BadgeTone, string> = {
  hit: "bg-ok",
  semantic: "bg-accent",
  miss: "bg-warn",
  bypass: "bg-ink-3",
  disabled: "bg-ink-3",
  neutral: "bg-ink-3",
  accent: "bg-accent",
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
  info: "bg-accent",
};

/**
 * Verdict / status pill: hit=green, semantic=blue, miss=amber, bypass/disabled=gray,
 * plus status tones (ok / warn / err / info). \`dot\` prefixes a small status dot for
 * live states (online, connected, running).
 */
export function Badge({
  tone = "neutral",
  children,
  className,
  title,
  dot = false,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  title?: string;
  dot?: boolean;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-pill px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap",
        TONES[tone],
        className,
      )}
    >
      {dot ? (
        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", DOTS[tone])} />
      ) : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

export const Pill = Badge;

export function verdictTone(verdict: string | null | undefined): BadgeTone {
  switch (verdict) {
    case "HIT":
      return "hit";
    case "SEMANTIC_HIT":
      return "semantic";
    case "MISS":
      return "miss";
    case "BYPASS":
      return "bypass";
    case "DISABLED":
      return "disabled";
    default:
      return "neutral";
  }
}
