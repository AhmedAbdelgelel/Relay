import { describe, expect, it } from "vitest";
import { InMemoryVectorStore } from "../../src/cache/InMemoryVectorStore.js";
import type { SemanticEntry } from "../../src/cache/SemanticCacheStore.js";
import { EMBEDDING_DIM } from "../../src/embeddings/EmbeddingProvider.js";

const FILTER = { tenant: "tenant-a", provider: "opencode", model: "deepseek-v4.1-flash" };

function unit(index: number): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  v[index] = 1;
  return v;
}

function entry({ embedding, ...over }: Partial<SemanticEntry> & { embedding: number[] }): SemanticEntry {
  return {
    tenant: FILTER.tenant,
    provider: FILTER.provider,
    model: FILTER.model,
    promptHash: "hash-" + Math.random().toString(36).slice(2),
    promptText: "prompt",
    temperature: 0,
    embedding,
    content: "answer",
    usage: { prompt_tokens: 3, completion_tokens: 2 },
    ttlSeconds: 3600,
    systemFingerprint: "",
    policyVersion: 2,
    ...over,
  };
}

describe("InMemoryVectorStore (bucketed, unit-vector cosine store)", () => {
  it("stores a row and finds it at similarity 1", async () => {
    const store = new InMemoryVectorStore();
    const row = entry({ embedding: unit(0), content: "cached answer" });
    await store.save(row);
    expect(store.size).toBe(1);
    const hits = await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 3 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.content).toBe("cached answer");
    expect(hits[0]!.similarity).toBeCloseTo(1, 12);
    await store.close();
  });

  it("only scans the requested tenant/provider/model bucket", async () => {
    const store = new InMemoryVectorStore();
    await store.save(entry({ embedding: unit(0), content: "a" }));
    await store.save(entry({ embedding: unit(0), tenant: "tenant-b", content: "b" }));
    await store.save(entry({ embedding: unit(0), provider: "openai", content: "p" }));
    await store.save(entry({ embedding: unit(0), model: "other-model", content: "m" }));
    const hits = await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 10 });
    expect(hits.map((h) => h.content)).toEqual(["a"]);
    expect(await store.findSimilar(unit(0), { ...FILTER, tenant: "tenant-c" }, { threshold: 0, topK: 10 })).toEqual([]);
    await store.close();
  });

  it("computes cosine similarity from non-unit embeddings", async () => {
    const store = new InMemoryVectorStore();
    const embedding = new Array<number>(EMBEDDING_DIM).fill(0);
    embedding[0] = 10;
    const query = new Array<number>(EMBEDDING_DIM).fill(0);
    query[0] = 0.6;
    query[1] = 0.8;
    await store.save(entry({ embedding }));
    const hits = await store.findSimilar(query, FILTER, { threshold: 0.5, topK: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.similarity).toBeCloseTo(0.6, 10);
    expect(await store.findSimilar(query, FILTER, { threshold: 0.7, topK: 1 })).toEqual([]);
    await store.close();
  });

  it("sorts by similarity and honours topK", async () => {
    const store = new InMemoryVectorStore();
    const a = unit(0);
    const b = new Array<number>(EMBEDDING_DIM).fill(0);
    b[0] = 0.9;
    b[1] = Math.sqrt(1 - 0.9 * 0.9);
    const c = new Array<number>(EMBEDDING_DIM).fill(0);
    c[0] = 0.8;
    c[1] = 0.6;
    await store.save(entry({ embedding: c, content: "c" }));
    await store.save(entry({ embedding: a, content: "a" }));
    await store.save(entry({ embedding: b, content: "b" }));
    const hits = await store.findSimilar(unit(0), FILTER, { threshold: 0.7, topK: 2 });
    expect(hits.map((h) => h.content)).toEqual(["a", "b"]);
    expect(hits[0]!.similarity).toBeGreaterThan(hits[1]!.similarity);
    await store.close();
  });

  it("TTL-expires rows and keeps the store queryable after the sweep", async () => {
    const store = new InMemoryVectorStore();
    await store.save(entry({ embedding: unit(0), ttlSeconds: 1 }));
    expect(await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 1 })).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 1 })).toEqual([]);
    expect(store.size).toBe(0);
    await store.save(entry({ embedding: unit(1), ttlSeconds: 3600 }));
    expect(await store.findSimilar(unit(1), FILTER, { threshold: 0.95, topK: 1 })).toHaveLength(1);
    await store.close();
  });

  it("dedupes by tenant/provider/model/promptHash and keeps the newest content", async () => {
    const store = new InMemoryVectorStore();
    await store.save(entry({ embedding: unit(0), promptHash: "same", content: "old" }));
    await store.save(entry({ embedding: unit(0), promptHash: "same", content: "new" }));
    expect(store.size).toBe(1);
    const hits = await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 3 });
    expect(hits.map((h) => h.content)).toEqual(["new"]);
    await store.close();
  });

  it("enforces the FIFO maxEntries cap across buckets", async () => {
    const store = new InMemoryVectorStore({ maxEntries: 2 });
    await store.save(entry({ embedding: unit(0), promptHash: "first" }));
    await store.save(entry({ embedding: unit(1), promptHash: "second" }));
    await store.save(entry({ embedding: unit(2), promptHash: "third" }));
    expect(store.size).toBe(2);
    const firstHits = await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 1 });
    expect(firstHits).toEqual([]);
    expect(await store.findSimilar(unit(1), FILTER, { threshold: 0.95, topK: 1 })).toHaveLength(1);
    expect(await store.findSimilar(unit(2), FILTER, { threshold: 0.95, topK: 1 })).toHaveLength(1);
    await store.close();
  });

  it("recordHit is an O(1) analytics no-op for unknown ids and never throws", async () => {
    const store = new InMemoryVectorStore();
    await store.save(entry({ embedding: unit(0) }));
    const id = (await store.findSimilar(unit(0), FILTER, { threshold: 0.95, topK: 1 }))[0]!.id;
    await expect(store.recordHit(id)).resolves.toBeUndefined();
    await expect(store.recordHit("missing-id")).resolves.toBeUndefined();
    await store.close();
  });

  it("ignores wrong-dimension writes and queries", async () => {
    const store = new InMemoryVectorStore();
    await store.save(entry({ embedding: [1, 0, 0] }));
    expect(store.size).toBe(0);
    await store.save(entry({ embedding: unit(0) }));
    expect(await store.findSimilar([1, 0, 0], FILTER, { threshold: 0, topK: 3 })).toEqual([]);
    await store.close();
  });
});
