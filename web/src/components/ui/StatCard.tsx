import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Metric tile: 11px label, 26px/600 tabular value, 11px detail.
 * Optional `icon` (top-right), `visual` (sparkline / meter slot) and
 * `loading` (renders a skeleton instead of a fabricated zero).
 */
export function StatCard({
  label,
  value,
  detail,
  icon,
  visual,
  loading = false,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  icon?: ReactNode;
  visual?: ReactNode;
  loading?: boolean;
  className?: string;
}) {
  return (
    <div
      data-stat-card=""
      className={cn(
        "group relative flex h-full flex-col overflow-hidden rounded-card border border-line bg-surface p-4 shadow-card transition-colors duration-150 hover:border-line-strong",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-h-5 min-w-0 items-center truncate text-[11px] leading-4 font-medium tracking-wide text-ink-2 uppercase">
          {label}
        </div>
        {icon ? (
          <span className="shrink-0 rounded-[6px] bg-surface-sunken p-1 text-ink-3 transition-colors duration-150 group-hover:text-ink-2">
            {icon}
          </span>
        ) : null}
      </div>
      {loading ? (
        <div className="mt-2 h-7 w-16 animate-pulse rounded-[6px] bg-sunken" aria-hidden="true" />
      ) : (
        <div className="mt-2 text-[26px] leading-8 font-semibold text-ink tabular-nums">
          {value}
        </div>
      )}
      {detail ? (
        <div className="mt-1 min-h-4 truncate text-[11px] leading-4 text-ink-3 tabular-nums">
          {detail}
        </div>
      ) : null}
      {visual ? <div className="mt-auto pt-3">{visual}</div> : null}
    </div>
  );
}