import { cn } from "@/lib/cn";

/** Loading placeholder block. Never renders fabricated numbers. */
export function Skeleton({ className, rounded = "rounded-[6px]" }: { className?: string; rounded?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block animate-pulse bg-sunken", rounded, className)}
    />
  );
}
