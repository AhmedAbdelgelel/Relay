/**
 * Request Inspector empty state: the exact legacy copy shown before any live
 * exchange was captured.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestInspector } from "@/components/pages/requests/RequestInspector";
import { AppProvider, useAppStore } from "@/lib/store";
import { installFetch } from "@/test/helpers";
import { useEffect } from "react";

const EMPTY_COPY =
  "No live request yet — send one from the Playground to inspect the real pipeline.";

function CaptureFixture() {
  const { setLastIO } = useAppStore();
  useEffect(() => {
    setLastIO({
      payload: {
        model: "openai/gpt-oss-120b",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      },
      canonical: '{"messages":[{"content":"hi","role":"user"}],"model":"openai/gpt-oss-120b","temperature":1}',
      evidence: {
        requestId: "req-99",
        lane: "registered",
        provider: "groq",
        cache: "SEMANTIC_HIT",
        cacheLayer: "l2-semantic",
        cacheGuard: "ok",
        cacheHash: "hash-99",
        latencyMs: 12,
        semanticSimilarity: 0.9412,
      },
      text: "Hello from cache",
      mode: "json",
    });
  }, [setLastIO]);
  return <RequestInspector />;
}

describe("RequestInspector", () => {
  beforeEach(() => {
    window.localStorage.clear();
    installFetch([]); // /health + /metrics polls never settle
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("shows the exact empty-state copy when there is no live request", () => {
    render(
      <AppProvider>
        <RequestInspector />
      </AppProvider>,
    );

    expect(screen.getByRole("heading", { name: "Request Inspector" })).toBeVisible();
    expect(screen.getByText(EMPTY_COPY)).toBeVisible();
  });

  it("renders captured history feed and cURL tab", async () => {
    render(
      <AppProvider>
        <CaptureFixture />
      </AppProvider>,
    );

    expect(await screen.findByText(/History/)).toBeVisible();
    expect(screen.getByText("guard: ok")).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "cURL" }));
    expect(await screen.findByText(/curl -sS -X POST/)).toBeVisible();
  });
});
