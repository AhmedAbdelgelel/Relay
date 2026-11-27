import type { ChatMessage, ChatRequest } from "../domain/types.js";

export interface AdaptedRequest {
  req: ChatRequest;
  adapted: boolean;
  notes: string[];
}

const STRICT_ALTERNATION_PROVIDERS = new Set(["anthropic", "gemini", "groq", "ollama"]);
const SINGLE_SYSTEM_PROVIDERS = new Set(["anthropic", "gemini", "groq", "ollama"]);

/**
 * Adapt a canonical ChatRequest for a specific upstream provider adapter without
 * mutating the input (so exact/semantic cache identity stays invariant).
 *
 * Solves common failures when switching providers mid-coding-session or failing
 * over across vendors:
 *   - drops whitespace-only turns while guaranteeing >= 1 user turn
 *   - hoists & merges multiple or mid-conversation system prompts for strict
 *     chat-template providers (Anthropic, Gemini, Groq, Ollama)
 *   - merges consecutive same-role user/assistant turns into alternating turns
 *   - ensures Anthropic transcripts begin with a user turn after system
 *   - clamps temperature to provider bounds ([0, 1] for Anthropic, [0, 2] OAI)
 *   - optionally remaps the model id on cross-provider failover
 */
export function adaptRequestForProvider(
  providerName: string,
  req: ChatRequest,
  opts?: { targetModel?: string; stripPrefix?: string },
): AdaptedRequest {
  const provider = providerName.toLowerCase();
  const notes: string[] = [];
  let adapted = false;

  let model = opts?.targetModel ? opts.targetModel : req.model;
  if (opts?.targetModel && opts.targetModel !== req.model) {
    adapted = true;
    notes.push(`model:${req.model}->${opts.targetModel}`);
  }
  if (opts?.stripPrefix && model.toLowerCase().startsWith(opts.stripPrefix.toLowerCase())) {
    model = model.slice(opts.stripPrefix.length);
    adapted = true;
    notes.push(`strip-prefix:${opts.stripPrefix}`);
  }

  let messages: ChatMessage[] = req.messages.map((m) => ({ role: m.role, content: m.content }));

  // Drop empty/whitespace-only messages if any slipped in (keep at least one).
  if (messages.length > 1) {
    const nonEmpty = messages.filter((m) => m.content.trim().length > 0);
    if (nonEmpty.length > 0 && nonEmpty.length < messages.length) {
      messages = nonEmpty;
      adapted = true;
      notes.push("dropped-empty-turns");
    }
  }

  // Hoist & merge system messages for providers that reject mid-conversation
  // or multiple system prompts.
  if (SINGLE_SYSTEM_PROVIDERS.has(provider)) {
    const systemIdx = messages.map((m, i) => (m.role === "system" ? i : -1)).filter((i) => i >= 0);
    const hasMidSystem = systemIdx.some((idx, pos) => idx !== pos);
    if (systemIdx.length > 1 || hasMidSystem) {
      const systemTexts = messages.filter((m) => m.role === "system").map((m) => m.content.trim()).filter(Boolean);
      const rest = messages.filter((m) => m.role !== "system");
      messages = systemTexts.length > 0 ? [{ role: "system", content: systemTexts.join("\n") }, ...rest] : rest;
      adapted = true;
      notes.push("hoisted-system");
    }
  }

  // Merge consecutive same-role non-system turns (common after provider switch
  // or error retry inside a coding session).
  if (STRICT_ALTERNATION_PROVIDERS.has(provider)) {
    const merged: ChatMessage[] = [];
    for (const msg of messages) {
      const prev = merged[merged.length - 1];
      if (prev && prev.role !== "system" && prev.role === msg.role) {
        prev.content = `${prev.content}\n\n${msg.content}`;
        adapted = true;
        if (!notes.includes("merged-consecutive-roles")) notes.push("merged-consecutive-roles");
      } else {
        merged.push({ ...msg });
      }
    }
    messages = merged;
  }

  // Anthropic requires the first non-system message to be from the user.
  if (provider === "anthropic") {
    const firstNonSystemIdx = messages.findIndex((m) => m.role !== "system");
    if (firstNonSystemIdx === -1) {
      messages.push({ role: "user", content: "[Prior session context]" });
      adapted = true;
      notes.push("anthropic-added-user-turn");
    } else if (messages[firstNonSystemIdx]!.role === "assistant") {
      messages.splice(firstNonSystemIdx, 0, { role: "user", content: "[Prior session context]" });
      adapted = true;
      notes.push("anthropic-prefixed-user-turn");
    }
  }

  let temperature = req.temperature;
  if (provider === "anthropic" && temperature > 1) {
    temperature = 1;
    adapted = true;
    notes.push("clamped-temperature-1.0");
  } else if (temperature < 0 || temperature > 2) {
    temperature = Math.min(2, Math.max(0, temperature));
    adapted = true;
    notes.push("clamped-temperature");
  }

  if (!adapted) {
    return { req, adapted: false, notes };
  }
  return {
    req: { ...req, model, messages, temperature },
    adapted: true,
    notes,
  };
}
