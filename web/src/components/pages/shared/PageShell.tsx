import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Shared page frame for the control-plane routes: one header pattern
 * (title + subtitle, right-aligned actions), a consistent max width and the
 * page-enter animation, so every route opens the same way.
 */
export function PageShell({
  title,
  sub,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "page-enter mx-auto flex w-full max-w-[1240px] flex-col gap-5 px-4 py-5 sm:px-6 sm:py-6 lg:px-8",
        className,
      )}
    >
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-[22px] leading-7 font-semibold tracking-tight text-ink">{title}</h1>
          {sub ? <p className="mt-1 text-[12.5px] leading-5 text-ink-2">{sub}</p> : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </header>
      {children}
    </div>
  );
}
