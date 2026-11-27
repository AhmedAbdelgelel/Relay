import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "icon";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border border-transparent bg-btn text-btn-text shadow-card hover:bg-btn-hover active:translate-y-px",
  secondary: "border border-line bg-surface text-ink hover:bg-wash hover:border-line-strong",
  ghost: "border border-transparent text-ink-2 hover:bg-wash hover:text-ink",
  danger: "border border-line bg-surface text-err hover:bg-err-soft hover:border-err/30",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-control px-2.5 text-[12px]",
  md: "h-9 gap-2 rounded-pill px-4 text-[13px]",
  icon: "size-8 rounded-control",
};

/** Compose with <Link> etc.: `className={buttonClasses("primary")}`. */
export function buttonClasses(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "md",
  className?: string,
): string {
  return cn(
    "inline-flex shrink-0 select-none items-center justify-center font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150",
    "disabled:pointer-events-none disabled:opacity-50",
    VARIANTS[variant],
    SIZES[size],
    className,
  );
}

function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-current border-t-transparent opacity-70",
        className,
      )}
    />
  );
}

export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  loading = false,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks the action while true. */
  loading?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type={type}
      className={buttonClasses(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner /> : null}
      {children}
    </button>
  );
}
