"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui";
import { IconAlert } from "@/components/ui/icons";

/**
 * Route-level error boundary (App Router). `retry` re-fetches and re-renders
 * the segment; `reset` would only clear the boundary state, so retry is the
 * primary recovery action here.
 */
export default function ErrorPage({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="page-enter mx-auto flex w-full max-w-[640px] flex-col items-start gap-4 px-6 py-16">
      <span className="grid size-11 place-items-center rounded-[12px] border border-line bg-err-soft text-err">
        <IconAlert size={20} />
      </span>
      <div>
        <h1 className="text-[22px] leading-7 font-semibold tracking-tight text-ink">
          Something went wrong
        </h1>
        <p className="mt-1 text-[13px] leading-5 text-ink-2">
          This view crashed while rendering. Retrying usually recovers; if it keeps failing, check
          that the gateway is reachable and reload.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" onClick={() => retry()}>
          Try again
        </Button>
        <Link href="/" className={buttonClasses("secondary", "md")}>
          Back to overview
        </Link>
      </div>
    </div>
  );
}
