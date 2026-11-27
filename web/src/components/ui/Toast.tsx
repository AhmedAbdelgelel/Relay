"use client";

/**
 * Lightweight toast queue for action feedback (key applied, copied, refresh).
 * One toast at a time is enough for this app, so a new message replaces the
 * current one instead of stacking. ARIA: polite live region, no focus steal.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { IconAlert, IconCheck, IconInfo } from "./icons";

export type ToastTone = "default" | "success" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastApi {
  push: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const TOAST_MS = 2600;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const nextId = useRef(0);
  const timer = useRef<number | null>(null);

  const push = useCallback((message: string, tone: ToastTone = "default") => {
    nextId.current += 1;
    setToast({ id: nextId.current, message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [toast]);

  const api = useMemo<ToastApi>(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4"
      >
        {toast ? (
          <div
            key={toast.id}
            className={cn(
              "pop-enter pointer-events-auto flex max-w-[92vw] items-center gap-2 rounded-pill border px-3.5 py-2 text-[12px] font-medium shadow-pop",
              toast.tone === "success" && "border-line bg-surface text-ink",
              toast.tone === "error" && "border-err/30 bg-surface text-err",
              toast.tone === "default" && "border-line bg-surface text-ink",
            )}
          >
            <span
              className={cn(
                "grid size-4 shrink-0 place-items-center rounded-full",
                toast.tone === "success" && "bg-ok-soft text-ok",
                toast.tone === "error" && "bg-err-soft text-err",
                toast.tone === "default" && "bg-neutral-soft text-ink-2",
              )}
            >
              {toast.tone === "success" ? (
                <IconCheck size={10} />
              ) : toast.tone === "error" ? (
                <IconAlert size={10} />
              ) : (
                <IconInfo size={10} />
              )}
            </span>
            <span className="truncate">{toast.message}</span>
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}

const NOOP_TOAST: ToastApi = { push: () => undefined };

/**
 * Toast API. Falls back to a no-op when no provider is mounted (isolated
 * component tests, error boundaries rendered above the provider) so feedback
 * calls never crash a view.
 */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP_TOAST;
}