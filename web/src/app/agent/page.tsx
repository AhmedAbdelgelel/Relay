"use client";

/**
 * Agent page — large tasks ("build me a portfolio website") run as a
 * plan-then-execute loop instead of one giant completion:
 *
 *   Plan      small JSON-only call -> ordered steps, each = one artifact
 *   Execute   one gateway request per step (bounded max_tokens, so every
 *             call stays far inside the proxy/upstream timeouts)
 *   Assemble  per-step outputs become a copyable / downloadable bundle
 *
 * Every call is a normal cached gateway request; Stop aborts between steps
 * and at the current upstream call; failed steps can be retried from where
 * the run stopped without redoing completed work.
 */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Badge,
  Button,
  Card,
  CardTitle,
  EmptyState,
  Field,
  Pill,
  Textarea,
  type BadgeTone,
} from "@/components/ui";
import { IconSparkles } from "@/components/ui/icons";
import { PageShell } from "@/components/pages/shared/PageShell";
import { ModelPicker } from "@/components/playground/ModelPicker";
import {
  catalogProviderId,
  DEFAULTS,
  providerForModel,
  providerPillLabel,
} from "@/components/playground/catalog";
import { useAppStore } from "@/lib/store";
import { GatewayClient, newRequestId } from "@/lib/gateway";
import { formatLatency, formatTokens, timeShort } from "@/lib/format";
import type { AgentPlan, AgentPlanStep, AgentStepResult } from "@/lib/agent";
import { buildBundle, planTask, runAgentTask } from "@/lib/agent";

type StepStatus = "pending" | "running" | "done" | "failed" | "stopped";

interface StepState {
  step: AgentPlanStep;
  status: StepStatus;
  result?: AgentStepResult;
  error?: string;
}

function initialSteps(plan: AgentPlan): StepState[] {
  return plan.steps.map((step) => ({ step, status: "pending" as const }));
}

/** Badge tones: the UI kit has no "ok"/"err" names — map to hit/miss/bypass. */
const STATUS_PILL: Record<StepStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "pending", tone: "neutral" },
  running: { label: "running", tone: "accent" },
  done: { label: "done", tone: "hit" },
  failed: { label: "failed", tone: "miss" },
  stopped: { label: "stopped", tone: "bypass" },
};

export default function AgentPage(): ReactNode {
  const { connection, hydrated, health } = useAppStore();
  const [model, setModel] = useState<string>(DEFAULTS.model);
  const [system, setSystem] = useState("");
  const [task, setTask] = useState("");
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [steps, setSteps] = useState<StepState[] | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planReasoning, setPlanReasoning] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [modelTouched, setModelTouched] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  void hydrated;

  // Adopt the gateway's active model on first paint — the same rule the
  // Playground uses. A gateway configured for opencode/openai must not send
  // the bundled "mock" sentinel just because this page opened first.
  useEffect(() => {
    if (modelTouched || !hydrated) return;
    let cancelled = false;
    new GatewayClient(connection)
      .providers()
      .then((providers) => {
        if (cancelled) return;
        const active = providers.find((p) => p.active) ?? providers.find((p) => p.configured);
        const first = active?.models[0];
        if (!first) return;
        setModel((prev) => (prev === DEFAULTS.model ? first : prev));
      })
      .catch(() => {
        /* offline: keep the sentinel, the Plan action will surface the error */
      });
    return () => {
      cancelled = true;
    };
  }, [connection, hydrated, modelTouched]);

  const doneCount = steps?.filter((s) => s.status === "done").length ?? 0;
  const totalSteps = steps?.length ?? 0;
  const results: AgentStepResult[] =
    (steps ?? []).flatMap((s) => (s.status === "done" && s.result ? [s.result] : []));

  // Fresh-checkout adoption: while the user has not picked a model, use the
  // gateway's active/configured provider's first model id.
  const adoptModel = (): void => {
    if (modelTouched) return;
    new GatewayClient(connection)
      .providers()
      .then((providers) => {
        const active =
          providers.find((p) => p.active) ?? providers.find((p) => p.configured);
        const first = active?.models[0];
        if (first && !modelTouched) setModel(first);
      })
      .catch(() => undefined);
  };

  const onPlan = async (): Promise<void> => {
    const text = task.trim();
    if (!text || planning) return;
    setPlanning(true);
    setPlanError(null);
    setRunError(null);
    setPlan(null);
    setSteps(null);
    setPlanReasoning("");
    adoptModel();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const client = new GatewayClient(connection);
      const nextPlan = await planTask(client, {
        model,
        system: system.trim() || null,
        task: text,
        signal: controller.signal,
        requestId: newRequestId(),
        onReasoning: (reasoning) => setPlanReasoning(reasoning),
      });
      setPlan(nextPlan);
      setSteps(initialSteps(nextPlan));
    } catch (error) {
      if (!controller.signal.aborted) {
        setPlanError(error instanceof Error ? error.message : "Planning failed.");
      }
    } finally {
      setPlanning(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const onRun = async (fromStep = 0): Promise<void> => {
    if (!plan || !steps || running) return;
    setRunning(true);
    setRunError(null);
    setStartedAt(new Date().toISOString());
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const client = new GatewayClient(connection);
      const outcome = await runAgentTask(client, {
        model,
        system: system.trim() || null,
        task: task.trim(),
        plan,
        signal: controller.signal,
        fromStep,
        newRequestId,
        onStepStart: (index) => {
          setSteps((prev) =>
            (prev ?? []).map((s, i) =>
              i >= index && s.status !== "done" ? { ...s, status: "running", error: undefined } : s,
            ),
          );
        },
        onStepDone: (result) => {
          setSteps((prev) =>
            (prev ?? []).map((s, i) =>
              i === result.index ? { ...s, status: "done", result, error: undefined } : s,
            ),
          );
        },
        onStepError: (index, error) => {
          const message = error instanceof Error ? error.message : String(error);
          setSteps((prev) =>
            (prev ?? []).map((s, i) => (i === index ? { ...s, status: "failed", error: message } : s)),
          );
          setRunError(message);
        },
      });
      if (outcome.stopped) {
        setSteps((prev) =>
          (prev ?? []).map((s) => (s.status === "running" ? { ...s, status: "stopped" } : s)),
        );
      }
    } finally {
      setRunning(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const stop = (): void => {
    abortRef.current?.abort();
  };

  const bundle = plan && results.length > 0 ? buildBundle(task.trim(), plan, results) : null;

  const download = (): void => {
    if (!bundle) return;
    const blob = new Blob([bundle], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "agent-output.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const copy = async (): Promise<void> => {
    if (!bundle) return;
    await navigator.clipboard.writeText(bundle).catch(() => undefined);
  };

  const firstIncomplete = steps?.findIndex((s) => s.status !== "done") ?? -1;

  return (
    <PageShell
      title="Agent"
      sub="Large tasks run as plan then per-step cached requests — no single call long enough to time out."
      actions={
        <Badge tone="neutral" title="Routed by model id">
          {providerPillLabel(providerForModel(model, catalogProviderId(health?.provider)))}
        </Badge>
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[390px_minmax(0,1fr)]">
        <Card className="lg:sticky lg:top-16">
          <CardTitle>Task</CardTitle>
          <div className="space-y-3">
            <Field label="Model">
              <ModelPicker
                model={model}
                onSelect={(next) => {
                  setModelTouched(true);
                  setModel(next);
                }}
              />
            </Field>
            <Field label="System (optional)" htmlFor="agent-system">
              <Textarea
                id="agent-system"
                rows={2}
                value={system}
                onChange={(event) => setSystem(event.target.value)}
                placeholder="Stack, style or constraints applied to every step"
                className="resize-none"
              />
            </Field>
            <Field
              label="Task"
              htmlFor="agent-task"
              hint="Describe the outcome, not the steps — the planner produces the step list."
            >
              <Textarea
                id="agent-task"
                rows={6}
                value={task}
                onChange={(event) => setTask(event.target.value)}
                placeholder="Build a personal portfolio website: home, projects, about, contact — responsive, dark theme."
                className="overflow-y-auto"
              />
            </Field>
            <div className="flex items-center gap-2">
              {running ? (
                <Button variant="primary" onClick={stop} className="min-w-0 flex-1">Stop</Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={!task.trim() || planning}
                  onClick={() => void onPlan()}
                  className="min-w-0 flex-1"
                >
                  {planning ? "Planning…" : plan ? "Re-plan" : "Plan task"}
                </Button>
              )}
            </div>
            {planError ? (
              <p aria-live="polite" className="text-[11px] leading-4 text-err">{planError}</p>
            ) : null}
            <p className="text-[11px] leading-4 text-ink-3">
              Each step is its own cached gateway request with a bounded output, so no single call
              can hit the gateway or proxy timeout.
            </p>
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-4">
          {!plan ? (
            <EmptyState
              title="No plan yet"
              detail="Describe the task and press Plan task. The model proposes an ordered list of steps; you review it, then run them one by one. Nothing runs until you press Run."
            />
          ) : (
            <>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>{plan.title}</CardTitle>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] tabular-nums text-ink-3">
                      {doneCount}/{totalSteps} done
                    </span>
                    {running ? (
                      <Button size="sm" onClick={stop}>Stop</Button>
                    ) : firstIncomplete >= 0 ? (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => void onRun(firstIncomplete)}
                      >
                        {doneCount > 0 ? `Resume from step ${firstIncomplete + 1}` : `Run ${totalSteps} steps`}
                      </Button>
                    ) : (
                      <Pill tone="hit">all steps done</Pill>
                    )}
                  </div>
                </div>
                {startedAt ? (
                  <p className="mt-1 text-[11px] text-ink-3">started {timeShort(startedAt)}</p>
                ) : null}
                {runError ? (
                  <p aria-live="polite" className="mt-2 text-[11px] leading-4 text-err">
                    {runError} — press Resume to retry from the failed step.
                  </p>
                ) : null}
              </Card>
              {planReasoning ? (
                <details
                  open
                  className="group rounded-card border border-line-subtle bg-surface-sunken"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-card px-3.5 py-2.5 text-[11px] font-medium text-ink-2 transition-colors duration-150 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
                    <span className="flex items-center gap-1.5">
                      <IconSparkles size={12} className="shrink-0 text-accent" />
                      Planning reasoning
                    </span>
                    <span className="shrink-0 text-[10px] text-ink-3">
                      <span className="group-open:hidden">show</span>
                      <span className="hidden group-open:inline">hide</span>
                    </span>
                  </summary>
                  <p className="max-h-64 overflow-y-auto border-t border-line-subtle px-3.5 py-2.5 text-[12px] leading-5 whitespace-pre-wrap text-ink-2">
                    {planReasoning}
                  </p>
                </details>
              ) : null}
              <ol className="flex flex-col gap-2">
                {(steps ?? []).map((state, index) => (
                  <li key={state.step.id}>
                    <Card>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[13px] font-medium text-ink">
                            {index + 1}. {state.step.title}
                          </p>
                          {state.step.filename ? (
                            <p className="mt-0.5 font-mono text-[11px] text-ink-3">{state.step.filename}</p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {state.result ? (
                            <span className="text-[11px] tabular-nums text-ink-3">
                              {formatLatency(state.result.latencyMs)}
                              {state.result.usage
                                ? ` · ${formatTokens(state.result.usage.completion_tokens)} out`
                                : ""}
                            </span>
                          ) : null}
                          <Pill tone={STATUS_PILL[state.status].tone}>{STATUS_PILL[state.status].label}</Pill>
                        </div>
                      </div>
                      {state.error ? (
                        <p className="mt-2 text-[11px] leading-4 text-err">{state.error}</p>
                      ) : null}
                      {state.result?.reasoning ? (
                        <details
                          open
                          className="group mt-2 rounded-control border border-line-subtle bg-surface-sunken"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-[11px] font-medium text-ink-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
                            <span className="flex items-center gap-1.5">
                              <IconSparkles size={12} className="shrink-0 text-accent" />
                              Reasoning
                            </span>
                            <span className="shrink-0 text-[10px] text-ink-3">
                              <span className="group-open:hidden">show</span>
                              <span className="hidden group-open:inline">hide</span>
                            </span>
                          </summary>
                          <p className="max-h-56 overflow-y-auto border-t border-line-subtle px-2.5 py-2 text-[12px] leading-5 whitespace-pre-wrap text-ink-2">
                            {state.result.reasoning}
                          </p>
                        </details>
                      ) : null}
                      {state.result ? (
                        <details
                          open
                          className="mt-2 rounded-control border border-line bg-canvas"
                        >
                          <summary className="cursor-pointer px-2.5 py-1.5 text-[11px] text-ink-2 hover:text-ink">
                            Step output{state.result.evidence.cache ? ` · ${state.result.evidence.cache}` : ""}
                          </summary>
                          <pre className="max-h-72 overflow-auto border-t border-line px-2.5 py-2 text-[12px] leading-5 whitespace-pre-wrap text-ink">
                            {state.result.text}
                          </pre>
                        </details>
                      ) : null}
                    </Card>
                  </li>
                ))}
              </ol>
              {bundle ? (
                <Card>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>Assembled output</CardTitle>
                    <div className="flex items-center gap-2">
                      <Button size="sm" onClick={() => void copy()}>Copy</Button>
                      <Button size="sm" variant="primary" onClick={download}>Download .md</Button>
                    </div>
                  </div>
                  <pre className="mt-2 max-h-72 overflow-auto rounded-control border border-line bg-canvas px-2.5 py-2 text-[12px] leading-5 whitespace-pre-wrap text-ink">
                    {bundle.slice(0, 4000)}
                    {bundle.length > 4000 ? "\n… (truncated preview — use Copy/Download)" : ""}
                  </pre>
                </Card>
              ) : null}
            </>
          )}
        </div>
      </div>
    </PageShell>
  );
}
