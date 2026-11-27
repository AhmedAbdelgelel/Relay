/**
 * Agent runner contracts: plan JSON extraction/validation, per-step payload
 * shape (bounded max_tokens), sequential execution with abort + retry, and
 * bundle assembly. Fetch is stubbed (test/helpers) — no network.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBundle,
  extractPlanJson,
  firstCodeBlock,
  parsePlan,
  planTask,
  runAgentTask,
  stepPayload,
  STEP_MAX_TOKENS,
  PLAN_MAX_TOKENS,
} from "@/lib/agent";
import { GatewayClient } from "@/lib/gateway";
import type { AgentPlan } from "@/lib/agent";
import { installFetch, jsonResponse } from "@/test/helpers";
import { AppProvider } from "@/lib/store";

const PLAN_JSON = {
  title: "Portfolio site",
  steps: [
    { id: "s1", title: "index.html", filename: "index.html", instruction: "Write the full HTML skeleton." },
    { id: "s2", title: "styles.css", filename: "styles.css", instruction: "Write all styles." },
    { id: "s3", title: "Design notes", filename: null, instruction: "Explain layout choices." },
  ],
};

function chatBody(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

function chatReply(content: unknown): Response {
  return jsonResponse({
    id: "resp",
    model: "m",
    choices: [{ message: { role: "assistant", content } }],
    usage: { prompt_tokens: 10, completion_tokens: 20 },
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("extractPlanJson / parsePlan", () => {
  it("parses fenced JSON with prose around it", () => {
    const bare = JSON.stringify(PLAN_JSON);
    const fenced = "Sure! Here is the plan:\n\n```json\n" + bare + "\n```\nThanks.";
    const plan = parsePlan(extractPlanJson(fenced));
    expect(plan?.title).toBe("Portfolio site");
    expect(plan?.steps).toHaveLength(3);
    expect(plan?.steps[0]).toMatchObject({ id: "s1", filename: "index.html" });
  });

  it("defaults missing ids and rejects unusable shapes", () => {
    const plan = parsePlan(extractPlanJson('{"steps":[{"title":"t","instruction":"i"}]}'));
    expect(plan?.steps[0]?.id).toBe("s1");
    expect(parsePlan(extractPlanJson('{"steps":[]}'))).toBeNull();
    expect(parsePlan(extractPlanJson("no json here"))).toBeNull();
    expect(parsePlan(null)).toBeNull();
  });
});

describe("stepPayload", () => {
  it("targets only the requested step with a bounded output", () => {
    const plan = parsePlan(extractPlanJson(JSON.stringify(PLAN_JSON)))!;
    const payload = stepPayload({ model: "deepseek-v4.1-flash", system: null, task: "build it", plan, index: 1 });
    expect(payload.max_tokens).toBe(STEP_MAX_TOKENS);
    expect(payload.temperature).toBe(0);
    expect(payload.stream).toBe(false);
    const user = payload.messages[payload.messages.length - 1]!.content;
    expect(user).toContain("execute ONLY step 2");
    expect(user).toContain("styles.css");
    expect(user).toContain("Write all styles.");
    expect(user).toContain("→ 2.");
  });
});

describe("planTask", () => {
  it("sends a bounded planning request and returns the parsed plan", async () => {
    const bodies: Record<string, unknown>[] = [];
    installFetch([
      [
        "/v1/chat/completions",
        (init) => {
          bodies.push(chatBody(init));
          return chatReply(JSON.stringify(PLAN_JSON));
        },
      ],
    ]);
    const client = new GatewayClient({ baseUrl: "", apiKey: "lg_test" });
    const plan = await planTask(client, {
      model: "m",
      system: null,
      task: "portfolio",
      signal: new AbortController().signal,
      requestId: "r1",
    });
    expect(plan.title).toBe("Portfolio site");
    expect(bodies[0]!["max_tokens"]).toBe(PLAN_MAX_TOKENS);
    expect(JSON.stringify(bodies[0])).toContain("JSON only");
  });

  it("fails with a clear message when the reply has no usable plan", async () => {
    installFetch([["/v1/chat/completions", () => chatReply("I cannot plan that.")]]);
    const client = new GatewayClient({ baseUrl: "", apiKey: "lg_test" });
    await expect(
      planTask(client, {
        model: "m",
        system: null,
        task: "portfolio",
        signal: new AbortController().signal,
        requestId: "r2",
      }),
    ).rejects.toThrow(/usable plan/);
  });
});

describe("runAgentTask", () => {
  const plan: AgentPlan = parsePlan(extractPlanJson(JSON.stringify(PLAN_JSON)))!;

  function makeClient(handler: (body: Record<string, unknown>, call: number) => Response): { client: GatewayClient; bodies: Record<string, unknown>[] } {
    const bodies: Record<string, unknown>[] = [];
    let call = 0;
    installFetch([
      [
        "/v1/chat/completions",
        (init) => {
          const body = chatBody(init);
          bodies.push(body);
          return handler(body, call++);
        },
      ],
    ]);
    return { client: new GatewayClient({ baseUrl: "", apiKey: "lg_test" }), bodies };
  }

  it("runs steps in order, each as its own bounded request", async () => {
    const { client, bodies } = makeClient((_body, call) => chatReply(`artifact ${call}`));
    const started: number[] = [];
    const done: number[] = [];
    const outcome = await runAgentTask(client, {
      model: "m",
      system: null,
      task: "build it",
      plan,
      signal: new AbortController().signal,
      newRequestId: () => `r-${Math.random()}`,
      onStepStart: (index) => started.push(index),
      onStepDone: (result) => done.push(result.index),
    });
    expect(outcome).toEqual({ completed: 3, failedAt: null, stopped: false });
    expect(started).toEqual([0, 1, 2]);
    expect(done).toEqual([0, 1, 2]);
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body["max_tokens"]).toBe(STEP_MAX_TOKENS);
    }
    expect(JSON.stringify(bodies[1])).toContain("ONLY step 2");
  });

  it("stops at the first failed step and reports where", async () => {
    const { client } = makeClient((_body, call) =>
      call === 1 ? jsonResponse({ error: { code: "provider_error", message: "upstream down" } }, 502) : chatReply("ok"),
    );
    const errors: number[] = [];
    const outcome = await runAgentTask(client, {
      model: "m",
      system: null,
      task: "build it",
      plan,
      signal: new AbortController().signal,
      newRequestId: () => `r-${Math.random()}`,
      onStepError: (index) => errors.push(index),
    });
    expect(outcome).toEqual({ completed: 1, failedAt: 1, stopped: false });
    expect(errors).toEqual([1]);
  });

  it("honours fromStep for resume and aborts between steps", async () => {
    const { client, bodies } = makeClient((_body, call) => chatReply(`resumed ${call}`));
    const controller = new AbortController();
    const outcome = await runAgentTask(client, {
      model: "m",
      system: null,
      task: "build it",
      plan,
      signal: controller.signal,
      fromStep: 2,
      newRequestId: () => `r-${Math.random()}`,
      onStepDone: () => controller.abort(),
    });
    expect(outcome).toEqual({ completed: 1, failedAt: null, stopped: true });
    expect(bodies).toHaveLength(1);
    expect(JSON.stringify(bodies[0])).toContain("ONLY step 3");
  });
});

describe("bundle assembly", () => {
  it("extracts the fenced artifact for file steps and keeps prose for others", () => {
    const code = firstCodeBlock("intro\n```html\n<!-- index.html -->\n<h1>Hi</h1>\n```\ntail");
    expect(code).toContain("<!-- index.html -->");
    expect(code).toContain("<h1>Hi</h1>");
    expect(firstCodeBlock("no code")).toBeNull();
    const plan = parsePlan(extractPlanJson(JSON.stringify(PLAN_JSON)))!;
    const results = plan.steps.map((step, index) => ({
      index,
      step,
      text:
        index === 2
          ? "Use a single-column layout."
          : "```x\n<!-- " + step.filename + " -->\ncontent\n```",
      evidence: {
        requestId: "r", lane: null, keyId: null, provider: null, cache: "MISS" as const,
        cacheHash: null, latencyMs: 5, coalesced: null, semanticSimilarity: null, fallback: null,
      },
      usage: null,
      latencyMs: 5,
    }));
    const bundle = buildBundle("portfolio", plan, results);
    expect(bundle).toContain("# Portfolio site");
    expect(bundle).toContain("<!-- index.html -->");
    expect(bundle).toContain("Use a single-column layout.");
    expect(bundle).not.toContain("```x");
  });
});

describe("Agent page (integration)", () => {
  it("plans, runs all steps and shows the assembled bundle", async () => {
    const { default: AgentPage } = await import("@/app/agent/page");
    let call = 0;
    installFetch([
      ["/health", () => jsonResponse({ ok: true, provider: "opencode", cache: "memory", semantic: "memory-vector", embedder: "local", config: {} })],
      ["/metrics", () => jsonResponse({})],
      ["/providers", () => jsonResponse([{ id: "opencode", label: "OpenCode Go", endpoint: "", models: ["deepseek-v4.1-flash"], configured: true, active: true }])],
      [
        "/v1/chat/completions",
        () => {
          const index = call++;
          return chatReply(index === 0 ? JSON.stringify(PLAN_JSON) : `artifact for call ${index}`);
        },
      ],
      ["/v1/usage", () => jsonResponse({})],
      ["/v1/connections", () => jsonResponse({})],
    ]);
    render(
      <AppProvider>
        <AgentPage />
      </AppProvider>,
    );
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Build a portfolio site" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan task" }));
    await waitFor(() => {
      expect(screen.getByText("Portfolio site")).toBeVisible();
    });
    fireEvent.click(screen.getByRole("button", { name: "Run 3 steps" }));
    await waitFor(() => {
      expect(screen.getAllByText("done").length).toBeGreaterThanOrEqual(3);
    });
    await waitFor(() => {
      expect(screen.getByText("Assembled output")).toBeVisible();
    });
    expect(screen.getAllByText(/artifact for call 2/).length).toBeGreaterThan(0);
  });
});
