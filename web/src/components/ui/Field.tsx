import type {
  ComponentPropsWithRef,
  ReactNode,
} from "react";
import { cn } from "@/lib/cn";

const CONTROL =
  "w-full rounded-control border border-line bg-canvas text-[13px] text-ink placeholder:text-placeholder transition-[border-color,box-shadow] duration-150 hover:border-line-strong focus-visible:border-accent disabled:opacity-60";

/**
 * Label + control + hint/error wrapper. Keeps the caption adjacent to its
 * control (labels used to float visually detached from the input they named).
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  className,
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      {label ? (
        <label
          htmlFor={htmlFor}
          className="mb-1 block text-[11px] leading-4 font-medium text-ink-2"
        >
          {label}
        </label>
      ) : null}
      {children}
      {error ? (
        <p className="mt-1 text-[11px] leading-4 text-err">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-[11px] leading-4 text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...rest }: ComponentPropsWithRef<"input">) {
  return <input className={cn(CONTROL, "h-8 px-2.5", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentPropsWithRef<"textarea">) {
  return <textarea className={cn(CONTROL, "px-2.5 py-2 leading-5", className)} {...rest} />;
}

export function Select({ className, children, ...rest }: ComponentPropsWithRef<"select">) {
  return (
    <select className={cn(CONTROL, "h-8 px-2", className)} {...rest}>
      {children}
    </select>
  );
}
