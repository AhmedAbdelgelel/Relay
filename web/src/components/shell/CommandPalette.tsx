"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/cn";
import { useAppStore } from "@/lib/store";
import {
  IconCache,
  IconOverview,
  IconPlay,
  IconProviders,
  IconRefresh,
  IconRequests,
  IconSettings,
  IconSpark,
} from "@/components/ui/icons";

export const COMMAND_PALETTE_EVENT = "relay:open-command-palette";

interface PaletteItem {
  id: string;
  label: string;
  hint: string;
  group: "Navigate" | "Actions";
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  perform: () => void;
}

export function openCommandPalette() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(COMMAND_PALETTE_EVENT));
  }
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const { refresh, newChat, clearHistory } = useAppStore();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => {
          if (!prev) {
            setQuery("");
            setActiveIndex(0);
          }
          return !prev;
        });
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    const onOpen = () => {
      setQuery("");
      setActiveIndex(0);
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const go = (href: string) => () => {
      setOpen(false);
      if (pathname !== href) router.push(href);
    };
    return [
      { id: "nav-overview", label: "Overview", hint: "Architecture pipeline, live KPIs & tenant usage", group: "Navigate", Icon: IconOverview, perform: go("/") },
      { id: "nav-playground", label: "Playground", hint: "Send prompts, switch providers & inspect SSE trace", group: "Navigate", Icon: IconPlay, perform: go("/playground") },
      { id: "nav-requests", label: "Requests", hint: "Request history feed, headers & copyable cURL", group: "Navigate", Icon: IconRequests, perform: go("/requests") },
      { id: "nav-cache", label: "Cache", hint: "L1 Exact, L2 Semantic vectors & lexical guard rejects", group: "Navigate", Icon: IconCache, perform: go("/cache") },
      { id: "nav-providers", label: "Providers", hint: "Connected vendors, circuit breakers & failover routing", group: "Navigate", Icon: IconProviders, perform: go("/providers") },
      { id: "nav-agent", label: "Agent", hint: "Plan-and-execute multi-step task runner", group: "Navigate", Icon: IconSpark, perform: go("/agent") },
      { id: "nav-settings", label: "Settings", hint: "Gateway URL, bearer key & active cache policy", group: "Navigate", Icon: IconSettings, perform: go("/settings") },
      {
        id: "act-new-chat",
        label: "New Playground Chat",
        hint: "Start a clean conversation thread",
        group: "Actions",
        Icon: IconPlay,
        perform: () => {
          setOpen(false);
          newChat();
          router.push("/playground");
        },
      },
      {
        id: "act-refresh",
        label: "Refresh Gateway Status",
        hint: "Poll /health, /metrics and /providers now",
        group: "Actions",
        Icon: IconRefresh,
        perform: () => {
          setOpen(false);
          refresh();
        },
      },
      {
        id: "act-clear-history",
        label: "Clear Captured Request Feed",
        hint: "Reset in-memory inspector history",
        group: "Actions",
        Icon: IconRequests,
        perform: () => {
          setOpen(false);
          clearHistory();
        },
      },
    ];
  }, [clearHistory, newChat, pathname, refresh, router]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || i.hint.toLowerCase().includes(q),
    );
  }, [items, query]);

  if (!open) return null;

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filtered.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[activeIndex]?.perform();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim px-4 pt-[14vh] backdrop-blur-[2px]"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-[520px] overflow-hidden rounded-[12px] border border-line-strong bg-surface shadow-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
          <span className="font-mono text-[11px] font-medium text-ink-3">&gt;_</span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onInputKeyDown}
            placeholder="Jump to view or run action…"
            aria-label="Command search"
            className="w-full bg-transparent text-[13.5px] text-ink placeholder:text-placeholder focus:outline-none"
          />
          <kbd className="rounded-[5px] border border-line bg-sunken px-1.5 py-0.5 font-mono text-[10px] text-ink-3">
            esc
          </kbd>
        </div>
        <div className="max-h-[340px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12.5px] text-ink-3">No matching commands.</p>
          ) : (
            <ul role="listbox" aria-label="Commands" className="space-y-0.5">
              {filtered.map((item, idx) => {
                const selected = idx === activeIndex;
                const Icon = item.Icon;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.perform}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-control px-2.5 py-2 text-left transition-colors duration-100",
                        selected ? "bg-active text-ink" : "text-ink-2 hover:bg-wash",
                      )}
                    >
                      <Icon
                        size={15}
                        className={cn("shrink-0", selected ? "text-accent" : "text-ink-3")}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium text-ink">{item.label}</span>
                        <span className="block truncate text-[11.5px] text-ink-3">{item.hint}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-3 uppercase">
                        {item.group}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
