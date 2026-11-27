import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * White surface on the warm canvas: hairline border, 14px radius and a very
 * low-opacity shadow in light mode (dark mode carries structure with borders).
 *
 * `padded={false}` keeps the card chrome while letting the caller own spacing —
 * used by tables, metric strips and cards with a full-bleed header.
 */
export function Card({
  children,
  className,
  padded = true,
  interactive = false,
  as: Tag = "section",
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  /** Adds hover elevation for cards that are themselves a link/button. */
  interactive?: boolean;
  as?: "section" | "div" | "article" | "li";
}) {
  return (
    <Tag
      className={cn(
        "rounded-card border border-line bg-surface shadow-card",
        padded && "p-5",
        interactive &&
          "transition-[border-color,box-shadow,transform] duration-150 hover:border-line-strong hover:shadow-raised",
        className,
      )}
    >
      {children}
    </Tag>
  );
}

/** Card header: title (+ optional description) on the left, actions on the right. */
export function CardHeader({
  title,
  description,
  actions,
  icon,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-3 flex items-start justify-between gap-3", className)}>
      <div className="flex min-w-0 items-start gap-2">
        {icon ? <span className="mt-px shrink-0 text-ink-3">{icon}</span> : null}
        <div className="min-w-0">
          <h2 className="text-[13px] leading-5 font-semibold text-ink">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-[11px] leading-4 text-ink-3">{description}</p>
          ) : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Back-compat title row used across the existing pages. */
export function CardTitle({
  children,
  actions,
  className,
}: {
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-3 flex items-center justify-between gap-2", className)}>
      <h2 className="text-[13px] leading-5 font-semibold text-ink">{children}</h2>
      {actions}
    </div>
  );
}

/** Body wrapper for padded={false} cards. */
export function CardBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("px-5 py-4", className)}>{children}</div>;
}

/** Footer strip: hairline separator, muted background. */
export function CardFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 border-t border-line-subtle px-5 py-3",
        className,
      )}
    >
      {children}
    </div>
  );
}
