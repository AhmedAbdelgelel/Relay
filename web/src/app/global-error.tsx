"use client";

import { useEffect } from "react";
import Link from "next/link";

/**
 * Last-resort boundary: catches errors thrown by the root layout, where the
 * app shell (sidebar/topbar/toasts) is unavailable. It must render its own
 * <html> and <body>, and it styles itself with raw CSS so it works even if the
 * stylesheet failed to load.
 */
export default function GlobalError({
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
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          background: "#f6f6f4",
          color: "#1b1f27",
          fontFamily:
            'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        }}
      >
        <main style={{ maxWidth: 480, padding: 24 }}>
          <p
            style={{
              margin: 0,
              fontSize: 11,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#6b7280",
            }}
          >
            Relay
          </p>
          <h1 style={{ margin: "6px 0 0", fontSize: 22, letterSpacing: "-0.01em" }}>
            The app failed to load
          </h1>
          <p style={{ margin: "8px 0 0", fontSize: 13.5, lineHeight: 1.55, color: "#4b5563" }}>
            An unexpected error interrupted the control plane. Retry, or check that the gateway is
            reachable and reload the page.
          </p>
          <div style={{ display: "flex", gap: 8, marginTop: 18 }}>
            <button
              type="button"
              onClick={() => retry()}
              style={{
                height: 36,
                padding: "0 16px",
                borderRadius: 999,
                border: "1px solid transparent",
                background: "#16181d",
                color: "#fff",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            <Link
              href="/"
              style={{
                height: 36,
                display: "inline-flex",
                alignItems: "center",
                padding: "0 16px",
                borderRadius: 999,
                border: "1px solid #d9d9d4",
                background: "#fff",
                color: "#1b1f27",
                fontSize: 13,
                fontWeight: 500,
                textDecoration: "none",
              }}
            >
              Back to overview
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
