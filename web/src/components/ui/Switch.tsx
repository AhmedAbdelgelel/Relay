"use client";

/**
 * Accessible switch (role="switch") shared by the composer's streaming toggle
 * and Settings → Advanced.
 */

import { cn } from "@/lib/cn";

export function Switch({
  checked,
  onToggle,
  labelledBy,
  label,
  className,
}: {
  checked: boolean;
  onToggle: () => void;
  labelledBy?: string;
  /** Accessible name when no visible label is wired up. */
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-pill border border-line transition-colors duration-150",
        checked ? "border-transparent bg-btn" : "bg-sunken hover:border-line-strong",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "inline-block size-3 rounded-full transition-transform duration-150",
          checked ? "translate-x-[15px] bg-btn-text" : "translate-x-[2px] bg-ink-3",
        )}
      />
    </button>
  );
}
