import { cn } from "@/lib/cn";

/**
 * Tiny area sparkline for a series of counts. Pure SVG: the caller owns the
 * series (the store keeps a short rolling history), so nothing here reads the
 * clock and the shape is identical across SSR/CSR.
 *
 * Fewer than two samples renders nothing rather than an invented trend.
 */
export function Sparkline({
  values,
  width = 120,
  height = 28,
  className,
  strokeWidth = 1.5,
  showArea = true,
}: {
  values: number[];
  width?: number;
  height?: number;
  className?: string;
  strokeWidth?: number;
  showArea?: boolean;
}) {
  const series = values.filter((value) => Number.isFinite(value)).map((value) => Math.max(0, value));
  if (series.length < 2) return null;

  const max = Math.max(...series);
  const min = Math.min(...series);
  const span = max - min || 1;
  const stepX = width / (series.length - 1);
  const pad = strokeWidth;
  const usable = height - pad * 2;

  const points = series.map((value, index) => {
    const x = index * stepX;
    const y = pad + usable - ((value - min) / span) * usable;
    return [x, y] as const;
  });

  const line = points
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`)
    .join("");
  const area = `${line}L${width} ${height}L0 ${height}Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("w-full overflow-visible", className)}
      role="img"
      aria-label={`Trend: ${series.length} samples, latest ${series[series.length - 1]}`}
      preserveAspectRatio="none"
    >
      {showArea ? <path d={area} fill="currentColor" opacity={0.12} /> : null}
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
