import { describe, expect, it } from "vitest";
import { CachedEmbedding } from "../../src/embeddings/CachedEmbedding.js";
import { EMBEDDING_DIM, type EmbeddingProvider } from "../../src/embeddings/EmbeddingProvider.js";

const SIGNAL = new AbortController().signal;

function vector(seed: number): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  v[seed % EMBEDDING_DIM] = 1;
  return v;
}

class CountingEmbedder implements EmbeddingProvider {
  readonly name = "counting";
  readonly dimension = EMBEDDING_DIM;
  calls = 0;
  texts: string[] = [];
  fail = false;
  delayMs = 0;

  async embed(text: string, _signal: AbortSignal): Promise<number[]> {
    this.calls++;
    this.texts.push(text);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.fail) throw new Error("inner embed failed");
    return vector(text.length);
  }
}

class DeferredEmbedder implements EmbeddingProvider {
  readonly name = "deferred";
  readonly dimension = EMBEDDING_DIM;
  calls = 0;
  private resolve: ((v: number[]) => void) | null = null;
  private reject: ((err: Error) => void) | null = null;

  embed(_text: string, _signal: AbortSignal): Promise<number[]> {
    this.calls++;
    return new Promise<number[]>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  finish(value: number[]): void {
    this.resolve?.(value);
  }

  fail(err: Error): void {
    this.reject?.(err);
  }
}

describe("CachedEmbedding (bounded embedding LRU)", () => {
  it("serves a repeated text from cache and stays transparent about name/dimension", async () => {
    const inner = new CountingEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    expect(cached.name).toBe("counting");
    expect(cached.dimension).toBe(EMBEDDING_DIM);
    const first = await cached.embed("same text", SIGNAL);
    const second = await cached.embed("same text", SIGNAL);
    expect(inner.calls).toBe(1);
    expect(second).toEqual(first);
    expect(cached.hits).toBe(1);
    expect(cached.misses).toBe(1);
    expect(inner.texts).toEqual(["same text"]);
  });

  it("returns copies: mutating a result never corrupts the cached vector", async () => {
    const inner = new CountingEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    const first = await cached.embed("copy me", SIGNAL);
    first[0] = 999;
    const second = await cached.embed("copy me", SIGNAL);
    expect(second[0]).toBe(0);
    expect(inner.calls).toBe(1);
  });

  it("coalesces concurrent identical embeddings into one inner call", async () => {
    const inner = new CountingEmbedder();
    inner.delayMs = 20;
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    const results = await Promise.all(Array.from({ length: 10 }, () => cached.embed("burst", SIGNAL)));
    expect(inner.calls).toBe(1);
    expect(cached.coalesced).toBe(9);
    expect(results.every((r) => r[5] === 1)).toBe(true); // "burst".length = 5
  });

  it("does not cache failures: the next call retries the inner provider", async () => {
    const inner = new CountingEmbedder();
    inner.fail = true;
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    await expect(cached.embed("retry", SIGNAL)).rejects.toThrow(/inner embed failed/);
    inner.fail = false;
    const ok = await cached.embed("retry", SIGNAL);
    expect(ok[5]).toBe(1); // "retry".length = 5
    expect(inner.calls).toBe(2);
  });

  it("LRU-evicts the least recently used entry and bumps hits", async () => {
    const inner = new CountingEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 2 });
    await cached.embed("aa", SIGNAL); // miss
    await cached.embed("bb", SIGNAL); // miss
    await cached.embed("aa", SIGNAL); // hit, bumps aa ahead of bb
    await cached.embed("ccc", SIGNAL); // miss, evicts bb
    expect(cached.evictions).toBe(1);
    expect(cached.size).toBe(2);
    await cached.embed("bb", SIGNAL); // was evicted: miss again
    expect(inner.calls).toBe(4);
  });

  it("maxEntries=0 disables caching", async () => {
    const inner = new CountingEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 0 });
    await cached.embed("no cache", SIGNAL);
    await cached.embed("no cache", SIGNAL);
    expect(inner.calls).toBe(2);
    expect(cached.size).toBe(0);
  });

  it("rejects a pre-aborted caller without embedding", async () => {
    const inner = new CountingEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(cached.embed("aborted", ctrl.signal)).rejects.toThrow(/aborted/);
    expect(inner.calls).toBe(0);
  });

  it("one waiter's abort rejects only that waiter, not the shared work", async () => {
    const inner = new DeferredEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    const leader = cached.embed("shared", SIGNAL);
    const ctrl = new AbortController();
    const waiter = cached.embed("shared", ctrl.signal);
    ctrl.abort();
    await expect(waiter).rejects.toThrow(/aborted/);
    inner.finish(vector(1));
    await expect(leader).resolves.toEqual(vector(1));
    expect(inner.calls).toBe(1);
  });

  it("an aborted leader rejects waiters through the shared promise", async () => {
    const inner = new DeferredEmbedder();
    const cached = new CachedEmbedding(inner, { maxEntries: 8 });
    const leader = cached.embed("shared-fail", SIGNAL);
    const waiter = cached.embed("shared-fail", SIGNAL);
    inner.fail(new Error("leader failed"));
    await expect(leader).rejects.toThrow(/leader failed/);
    await expect(waiter).rejects.toThrow(/leader failed/);
    expect(inner.calls).toBe(1);
  });
});
