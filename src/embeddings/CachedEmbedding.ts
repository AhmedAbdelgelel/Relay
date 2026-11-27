import { createHash } from "node:crypto";
import type { EmbeddingProvider } from "./EmbeddingProvider.js";

export interface CachedEmbeddingOpts {
  maxEntries?: number;
}

function abortError(): Error {
  return new Error("cached embed: aborted");
}

/**
 * Bounded LRU cache in front of an EmbeddingProvider.
 *
 * Why: the semantic layer embeds the query on every exact-cache miss. For a
 * local ONNX embedder that inference dominates a semantic HIT (about 20-40 ms),
 * and concurrent repeats of the same text run duplicate inferences because
 * they all miss the cache before the first one finishes. This wrapper makes a
 * repeated query O(1) and coalesces concurrent identical queries into one
 * inner call, while keeping the cache bounded (512 * 768 floats by default).
 *
 * Cached vectors are returned as copies: a caller mutation must never corrupt
 * the cached vector. The wrapper is transparent: name and dimension are the
 * inner provider's, so /health output is unchanged.
 */
export class CachedEmbedding implements EmbeddingProvider {
  readonly name: string;
  readonly dimension: number;
  private readonly inner: EmbeddingProvider;
  private readonly maxEntries: number;
  private readonly cache = new Map<string, number[]>();
  private readonly inflight = new Map<string, Promise<number[]>>();
  hits = 0;
  misses = 0;
  coalesced = 0;
  evictions = 0;

  constructor(inner: EmbeddingProvider, opts: CachedEmbeddingOpts = {}) {
    this.inner = inner;
    this.name = inner.name;
    this.dimension = inner.dimension;
    const max = opts.maxEntries ?? 512;
    this.maxEntries = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0;
  }

  get size(): number {
    return this.cache.size;
  }

  async embed(text: string, signal: AbortSignal): Promise<number[]> {
    if (signal.aborted) throw abortError();
    if (this.maxEntries === 0) return this.inner.embed(text, signal);

    const key = createHash("sha256").update(text, "utf8").digest("hex");
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.hits++;
      // LRU bump: delete + set moves the entry to the end of insertion order.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return [...cached];
    }

    const running = this.inflight.get(key);
    if (running !== undefined) {
      this.coalesced++;
      return raceAbort(running.then((v) => [...v]), signal);
    }

    this.misses++;
    let tracked: Promise<number[]>;
    tracked = this.inner.embed(text, signal).then((embedding) => {
      const stored = [...embedding];
      this.remember(key, stored);
      return stored;
    });
    tracked = tracked.finally(() => {
      if (this.inflight.get(key) === tracked) this.inflight.delete(key);
    });
    this.inflight.set(key, tracked);
    return raceAbort(tracked.then((v) => [...v]), signal);
  }

  clear(): void {
    this.cache.clear();
    this.inflight.clear();
  }

  private remember(key: string, embedding: number[]): void {
    if (this.cache.has(key)) this.cache.delete(key);
    while (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
      this.evictions++;
    }
    this.cache.set(key, embedding);
  }
}

/** Wait for a shared promise, but let this caller's abort reject only itself. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}
