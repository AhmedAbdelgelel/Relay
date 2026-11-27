import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Empty container state: soft icon tile, one-line title, optional detail and a
 * primary action. Dashed border keeps the "nothing here yet" affordance
 * visually distinct from a real card.
 */
export function EmptyState({
  icon,
  title,
  detail,
  body,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** Back-compat alias for `detail`. */
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const description = detail ?? body;
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line-strong px-6 py-12 text-center",
        className,
      )}
    >
      {icon ? (
        <div className="grid size-11 place-items-center rounded-[12px] border border-line-subtle bg-surface text-ink-3 shadow-card">
          {icon}
        </div>
      ) : null}
      <div className="max-w-md">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        {description ? (
          <div className="mt-1 text-[12px] leading-5 text-ink-3">{description}</div>
        ) : null}
      </div>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
