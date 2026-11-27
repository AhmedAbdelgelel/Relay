import Link from "next/link";
import { buttonClasses } from "@/components/ui";

function SearchIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

export default function NotFound() {
  return (
    <div className="page-enter mx-auto flex w-full max-w-[640px] flex-col items-start gap-4 px-6 py-16">
      <span className="grid size-11 place-items-center rounded-[12px] border border-line bg-surface-sunken text-ink-3">
        <SearchIcon />
      </span>
      <div>
        <p className="font-mono text-[11px] tracking-wide text-ink-3 uppercase">404</p>
        <h1 className="mt-0.5 text-[22px] leading-7 font-semibold tracking-tight text-ink">
          Page not found
        </h1>
        <p className="mt-1 text-[13px] leading-5 text-ink-2">
          That route does not exist in the control plane. The gateway itself is unaffected.
        </p>
      </div>
      <Link href="/" className={buttonClasses("primary", "md")}>
        Back to overview
      </Link>
    </div>
  );
}
