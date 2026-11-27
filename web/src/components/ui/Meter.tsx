import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const TONES = {
  ok: "bg-ok",
  accent: "bg-accent",
  warn: "bg-warn",
  err: "bg-err",
  neutral: "bg-ink-3",
} as const;

export type MeterTone = keyof typeof TONES;

/**
 * Horizontal ratio bar with a label/value row and an accessible progressbar.
 * `value` is a ratio in [0, 1]; null renders an empty track ("no data yet").
 */
export function Meter({
  value,
  label,
  detail,
  tone = "accent",
  className,
  format,
}: {
  value: number | null;
  label: ReactNode;
  detail?: ReactNode;
  tone?: MeterTone;
  className?: string;
  format?: (value: number) => string;
}) {
  const pct = value === null ? 0 : Math.max(0, Math.min(1, value)) * 100;
  const text = value === null ? "—" : (format ?? ((v: number) => `${Math.round(v * 100)}%`))(value);
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 text-[11px] leading-4 break-words text-ink-2">{label}</span>
        <span className="shrink-0 text-[12px] font-semibold text-ink tabular-nums">{text}</span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={text}
        className="mt-1.5 h-1.5 w-full overflow-hidden rounded-pill bg-sunken"
      >
        <div
          className={cn("h-full rounded-pill transition-[width] duration-500 ease-out", TONES[tone])}
          style={{ width: `${pct}%` }}
        />
      </div>
      {detail ? <div className="mt-1 text-[11px] text-ink-3 tabular-nums">{detail}</div> : null}
    </div>
  );
}
