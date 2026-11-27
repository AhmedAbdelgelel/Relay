/**
 * Agent task runner — the process for large tasks ("build a portfolio site").
 *
 * Why: one giant chat completion for a whole website needs minutes of
 * generation, which runs into proxy/upstream timeouts and cannot show
 * progress. The agent instead runs a two-phase loop through the same gateway:
 *
 *   1. PLAN   — one small call asks the model for an ordered list of steps,
 *               each producing exactly one self-contained artifact (file or
 *               section). Small output => fast, and it is a normal cached
 *               gateway request.
 *   2. EXECUTE— each step is its own chat completion (system prompt + the plan
 *               + "execute ONLY step i"). Small scope per call keeps every
 *               request far below the timeouts, streams progress to the UI,
 *               and every step is a regular cacheable gateway request.
 *
 * The gateway stays authoritative: no new routes, no new auth — the agent is a
 * browser-side orchestrator over POST /v1/chat/completions.
 */

import type { Evidence, Usage } from "./types";
import type { GatewayClient } from "./gateway";

export interface AgentPlanStep {
  /** Stable id ("s1", "s2", …) used as a react key. */
  id: string;
  title: string;
  /** Output file name for file steps, null for prose steps. */
  filename: string | null;
  /** What this step must produce, in the model's own words. */
  instruction: string;
}

export interface AgentPlan {
  title: string;
  steps: AgentPlanStep[];
}

export interface AgentStepResult {
  index: number;
  step: AgentPlanStep;
  /** Full model output for the step (artifact + any prose). */
  text: string;
  /** Provider reasoning trace for this step, when the model reports one. */
  reasoning?: string;
  evidence: Evidence;
  usage: Usage | null;
  latencyMs: number;
}

/**
 * Bounded outputs keep every call well inside proxy/upstream timeouts.
 *
 * Reasoning models bill their thinking against the same completion budget, so
 * a step that writes a whole file needs headroom: live DeepSeek V4.1 Flash runs
 * spent 1.2k-14k reasoning characters before the artifact. A budget that is too
 * small returns reasoning with an empty artifact (the gateway never caches an
 * empty answer), which is exactly the "long task died silently" failure mode.
 */
export const PLAN_MAX_TOKENS = 4000;
export const STEP_MAX_TOKENS = 16000;

const PLAN_SYSTEM =
  "You are a senior software architect planning implementation work. " +
  "Break the user's task into an ORDERED list of small, independently executable steps. " +
  "Each step must produce exactly ONE self-contained artifact: one complete file, or one " +
  "self-contained section that does not depend on unseen context. " +
  "Reply with JSON only, no markdown, in exactly this shape: " +
  '{"title": string, "steps": [{"id": "s1", "title": string, "filename": string | null, "instruction": string}]}. ' +
  'Use null filename for prose/design steps and a real file name ("index.html", "styles.css") for file steps. ' +
  "Keep steps small enough that each fits in a single reply (one file per step).";

const STEP_SYSTEM =
  "You are a senior developer executing ONE planned step of a larger task. " +
  "Produce the COMPLETE, final artifact for that step only — no previews, no placeholders, " +
  "no partial files. For file steps output the full file in one fenced code block; the first " +
  "line inside the block must be a comment with the file name. Do not execute other steps, " +
  "do not restate the plan.";

/** Pull the first balanced JSON object out of model prose (fences tolerated). */
export function extractPlanJson(text: string): unknown | null {
  const cleaned = text.replace(/```(?:json)?/gi, "```");
  const fenced = cleaned.match(/```\s*([\s\S]*?)```/);
  const candidates: string[] = [];
  if (fenced && fenced[1]?.trim()) candidates.push(fenced[1].trim());
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") return parsed;
    } catch {
      // try the next candidate shape
    }
  }
  return null;
}

/** Validate + normalize a parsed plan object; null when the shape is unusable. */
export function parsePlan(parsed: unknown): AgentPlan | null {
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const rawSteps = record["steps"];
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  const steps: AgentPlanStep[] = [];
  for (const [index, raw] of rawSteps.entries()) {
    if (raw === null || typeof raw !== "object") return null;
    const step = raw as Record<string, unknown>;
    const title = typeof step["title"] === "string" ? step["title"].trim() : "";
    const instruction = typeof step["instruction"] === "string" ? step["instruction"].trim() : "";
    if (!title || !instruction) return null;
    const filename =
      typeof step["filename"] === "string" && step["filename"].trim() !== ""
        ? step["filename"].trim()
        : null;
    steps.push({
      id: typeof step["id"] === "string" && step["id"].trim() !== "" ? step["id"].trim() : `s${index + 1}`,
      title,
      filename,
      instruction,
    });
  }
  const title =
    typeof record["title"] === "string" && record["title"].trim() !== "" ? record["title"].trim() : "Agent task";
  return { title, steps };
}

/** Plan the task: one small gateway call that returns the ordered step list. */
export async function planTask(
  client: GatewayClient,
  opts: {
    model: string;
    system: string | null;
    task: string;
    signal: AbortSignal;
    requestId: string;
    /** Receives the model's planning reasoning (process evidence for the UI). */
    onReasoning?: (text: string) => void;
  },
): Promise<AgentPlan> {
  const payload = {
    model: opts.model,
    stream: false as const,
    max_tokens: PLAN_MAX_TOKENS,
    temperature: 0,
    // top_p opts this request out of the semantic layer (see ChatPayload):
    // a plan must never be reused from a merely "similar" task.
    top_p: 1,
    messages: [
      { role: "system" as const, content: PLAN_SYSTEM },
      ...(opts.system ? [{ role: "system" as const, content: opts.system }] : []),
      {
        role: "user" as const,
        content: `Task: ${opts.task}\n\nPlan this task now. JSON only.`,
      },
    ],
  };
  const res = await client.chat(payload, { signal: opts.signal, requestId: opts.requestId });
  const message = res.json.choices?.[0]?.message;
  const reasoning = message?.reasoning_content ?? "";
  if (reasoning) opts.onReasoning?.(reasoning);
  const text = message?.content ?? "";
  const plan = parsePlan(extractPlanJson(text));
  if (plan === null) {
    throw new Error("The model did not return a usable plan (expected a JSON object with steps).");
  }
  return plan;
}

/** The per-step chat payload (pure, exported for tests). */
export function stepPayload(
  opts: { model: string; system: string | null; task: string; plan: AgentPlan; index: number },
): {
  model: string;
  stream: false;
  max_tokens: number;
  temperature: 0;
  top_p: 1;
  messages: { role: "system" | "user"; content: string }[];
} {
  const step = opts.plan.steps[opts.index]!;
  const outline = opts.plan.steps
    .map((s, i) => `${i === opts.index ? "→" : " "} ${i + 1}. ${s.title}${s.filename ? ` (${s.filename})` : ""}`)
    .join("\n");
  const messages: { role: "system" | "user"; content: string }[] = [
    { role: "system", content: STEP_SYSTEM },
  ];
  if (opts.system) messages.push({ role: "system", content: opts.system });
  messages.push({
    role: "user",
    content: [
      `TASK: ${opts.task}`,
      `PLAN "${opts.plan.title}" (execute ONLY step ${opts.index + 1}):`,
      outline,
      "",
      `STEP ${opts.index + 1}: ${step.title}`,
      step.filename ? `OUTPUT FILE: ${step.filename}` : "OUTPUT: prose/design section (no file).",
      `INSTRUCTION: ${step.instruction}`,
      "",
      "Produce the complete final artifact for THIS step only.",
    ].join("\n"),
  });
  // `top_p: 1` skips the semantic cache by gateway policy: consecutive
  // steps of one plan are similar prompts that must produce DIFFERENT
  // artifacts, so semantic reuse across steps would return the wrong file.
  // Exact caching still works for an identical step replay.
  return {
    model: opts.model,
    stream: false,
    max_tokens: STEP_MAX_TOKENS,
    temperature: 0,
    top_p: 1,
    messages,
  };
}

export interface AgentRunHandlers {
  onStepStart?: (index: number) => void;
  onStepDone?: (result: AgentStepResult) => void;
  onStepError?: (index: number, error: unknown) => void;
}

/**
 * Execute the plan sequentially. Stops at the first failed step (later steps
 * build on earlier artifacts) or when the signal aborts; `fromStep` lets the
 * UI retry from any step without redoing completed work.
 */
export async function runAgentTask(
  client: GatewayClient,
  opts: {
    model: string;
    system: string | null;
    task: string;
    plan: AgentPlan;
    signal: AbortSignal;
    fromStep?: number;
    newRequestId: () => string;
  } & AgentRunHandlers,
): Promise<{ completed: number; failedAt: number | null; stopped: boolean }> {
  let completed = 0;
  for (let index = opts.fromStep ?? 0; index < opts.plan.steps.length; index++) {
    if (opts.signal.aborted) return { completed, failedAt: null, stopped: true };
    opts.onStepStart?.(index);
    try {
      const started = performance.now();
      const res = await client.chat(
        stepPayload({ model: opts.model, system: opts.system, task: opts.task, plan: opts.plan, index }),
        { signal: opts.signal, requestId: opts.newRequestId() },
      );
      const message = res.json.choices?.[0]?.message;
      const reasoning = message?.reasoning_content ?? undefined;
      const text = message?.content ?? "";
      if (text.trim() === "") {
        // Reasoning models can spend the whole completion budget thinking and
        // return an empty artifact. Fail the step with actionable copy instead
        // of marking an empty file as done.
        throw new Error(
          "The model returned an empty artifact for this step — its reasoning used up the token budget. Retry, or split the step into a smaller artifact.",
        );
      }
      const result: AgentStepResult = {
        index,
        step: opts.plan.steps[index]!,
        text,
        ...(reasoning ? { reasoning } : {}),
        evidence: res.evidence,
        usage: res.json.usage ?? null,
        latencyMs: performance.now() - started,
      };
      opts.onStepDone?.(result);
      completed++;
    } catch (error) {
      opts.onStepError?.(index, error);
      return { completed, failedAt: index, stopped: opts.signal.aborted };
    }
  }
  return { completed, failedAt: null, stopped: opts.signal.aborted };
}

/** First fenced code block in a step output (the artifact for file steps). */
export function firstCodeBlock(text: string): string | null {
  const match = text.match(/```[^\n]*\n([\s\S]*?)```/);
  return match && match[1] ? match[1] : null;
}

/** Assemble every completed step into one downloadable markdown bundle. */
export function buildBundle(task: string, plan: AgentPlan, results: AgentStepResult[]): string {
  const lines: string[] = [`# ${plan.title}`, "", `Task: ${task}`, ""];
  for (const result of results) {
    const step = result.step;
    lines.push(
      `## ${result.index + 1}. ${step.title}${step.filename ? ` — ${step.filename}` : ""}`,
      "",
    );
    const code = step.filename ? firstCodeBlock(result.text) : null;
    if (code !== null) {
      lines.push("```" + (guessLang(step.filename) ?? ""), code.trimEnd(), "```", "");
    } else {
      lines.push(result.text.trimEnd(), "");
    }
  }
  return lines.join("\n");
}

function guessLang(filename: string | null): string | null {
  if (!filename) return null;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    html: "html", css: "css", js: "javascript", mjs: "javascript", ts: "typescript",
    tsx: "tsx", json: "json", md: "markdown", py: "python", yml: "yaml", yaml: "yaml",
  };
  return map[ext] ?? null;
}
