import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** Keyboard hint chip, e.g. <Kbd>↵</Kbd> or <Kbd>Esc</Kbd>. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-subtle bg-surface px-1.5 font-sans text-[10.5px] leading-none font-medium text-ink-2 shadow-card",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
