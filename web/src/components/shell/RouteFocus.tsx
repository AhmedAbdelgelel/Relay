"use client";

/**
 * SPA navigation a11y: move focus to the new page's <main> and announce the
 * route to screen readers. The first render is skipped so the initial page
 * load keeps the browser's default focus behaviour.
 */

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const TITLES: Record<string, string> = {
  "/": "Overview",
  "/overview": "Overview",
  "/playground": "Playground",
  "/agent": "Agent",
  "/requests": "Request Inspector",
  "/cache": "Cache",
  "/providers": "Providers",
  "/settings": "Settings",
};

function titleFor(pathname: string): string {
  return TITLES[pathname] ?? (pathname.split("/").filter(Boolean).pop() ?? "Page");
}

export function RouteFocus() {
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const main = document.getElementById("main");
    main?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <p role="status" aria-live="polite" className="sr-only">
      {titleFor(pathname)} page
    </p>
  );
}
