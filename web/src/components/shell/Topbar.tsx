"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { THEME_KEY, useAppStore } from "@/lib/store";
import { cn } from "@/lib/cn";
import { IconMenu, IconMoon, IconRefresh, IconSun } from "@/components/ui/icons";
import { openCommandPalette } from "./CommandPalette";
import { useMobileNav } from "./MobileNav";

const ROUTE_TITLES: Record<string, string> = {
  "/": "Overview",
  "/overview": "Overview",
  "/playground": "Playground",
  "/agent": "Agent",
  "/requests": "Requests",
  "/cache": "Cache",
  "/providers": "Providers",
  "/settings": "Settings",
};

function routeTitle(pathname: string): string {
  const known = ROUTE_TITLES[pathname];
  if (known) return known;
  const segment = pathname.split("/").filter(Boolean).pop();
  return segment ? segment.charAt(0).toUpperCase() + segment.slice(1) : "Overview";
}

/** Keep every theme-color meta in step with the active theme (inventory #21). */
function syncThemeColor(theme: "light" | "dark") {
  const color = theme === "dark" ? "#0a0a0b" : "#f6f6f4";
  document
    .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    .forEach((meta) => {
      meta.content = color;
    });
}

function ThemeToggle() {
  // Icons are driven purely by CSS (`dark:` variant) so there is no hydration
  // mismatch: the pre-paint script sets data-theme before first render.
  useEffect(() => {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    syncThemeColor(current);
  }, []);

  const toggle = () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    root.style.colorScheme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* storage disabled: theme still applies for this session */
    }
    syncThemeColor(next);
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle theme"
      title="Toggle theme"
      className="grid size-8 place-items-center rounded-control text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink"
    >
      <IconSun size={16} className="hidden dark:block" />
      <IconMoon size={16} className="block dark:hidden" />
    </button>
  );
}

export function Topbar() {
  const pathname = usePathname();
  const title = routeTitle(pathname);
  const { open, show, close, triggerRef } = useMobileNav();
  const { refresh, status } = useAppStore();

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-translucent px-3 backdrop-blur-md sm:px-4">
      <button
        ref={triggerRef}
        type="button"
        aria-label={open ? "Close navigation" : "Open navigation"}
        aria-expanded={open}
        aria-controls="app-sidebar"
        onClick={() => (open ? close() : show())}
        className="grid size-8 shrink-0 place-items-center rounded-control text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink md:hidden"
      >
        <IconMenu size={16} />
      </button>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
        <span className="hidden font-medium text-ink-3 sm:inline">relay</span>
        <span aria-hidden="true" className="hidden text-line-strong sm:inline">
          /
        </span>
        <span aria-current="page" className="truncate font-medium text-ink">
          {title}
        </span>
      </nav>
      <div className="ml-auto flex items-center gap-1.5">
        <button
          type="button"
          onClick={openCommandPalette}
          aria-label="Open command palette"
          title="Command palette (Ctrl+K / Cmd+K)"
          className="inline-flex h-7 items-center gap-1.5 rounded-control border border-line bg-surface/70 px-2 text-[11.5px] text-ink-3 transition-colors duration-150 hover:border-line-strong hover:text-ink sm:gap-2"
        >
          <span className="hidden sm:inline">Jump to…</span>
          <kbd className="rounded-[4px] border border-line bg-sunken px-1 py-px font-mono text-[10px] leading-none text-ink-3">
            ⌘K
          </kbd>
        </button>
        <button
          type="button"
          onClick={refresh}
          aria-label="Refresh gateway status"
          title="Refresh gateway status"
          className="grid size-8 place-items-center rounded-control text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink"
        >
          <IconRefresh
            size={15}
            className={cn(status === "checking" && "animate-spin")}
          />
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
}
