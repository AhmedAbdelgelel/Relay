
import type { ChatRequest } from "../domain/types.js";

export const EMBEDDING_DIM = 768;

/**
 * Character budget for embedding input. Local transformer models (e.g.
 * all-mpnet-base-v2) truncate around 384 tokens (~1.5-2K chars), so bounding
 * the string prevents wasting CPU time tokenizing 64 KB payloads.
 */
export const MAX_EMBED_CHARS = 2400;

function boundEmbedText(text: string): string {
  if (text.length <= MAX_EMBED_CHARS) return text;
  const half = Math.floor((MAX_EMBED_CHARS - 5) / 2);
  return `${text.slice(0, half)}\n...\n${text.slice(-half)}`;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly dimension: number;
  embed(text: string, signal: AbortSignal): Promise<number[]>;
}

/**
 * Build the text passed to the semantic embedder.
 *
 * - Single-turn requests keep the full `role: content` formatting so existing
 *   system+user single-turn semantics are preserved.
 * - Multi-turn sessions embed only the active final user turn (prior turns are
 *   strictly enforced by `historyFingerprint` and system messages by
 *   `systemFingerprint`), avoiding transformer token-window truncation across
 *   long coding threads.
 */
export function promptTextForEmbedding(req: ChatRequest): string {
  const nonSystem = req.messages.filter((m) => m.role !== "system");
  if (nonSystem.length > 1) {
    const active = nonSystem[nonSystem.length - 1]!;
    return boundEmbedText(`${active.role}: ${active.content.trim()}`);
  }
  return boundEmbedText(req.messages.map((m) => `${m.role}: ${m.content.trim()}`).join("\n"));
}
