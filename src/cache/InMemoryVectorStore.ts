import { EMBEDDING_DIM } from "../embeddings/EmbeddingProvider.js";
import type {
  SemanticCacheStore,
  SemanticEntry,
  SemanticFilter,
  SemanticHit,
} from "./SemanticCacheStore.js";

interface Row extends Omit<SemanticEntry, "embedding"> {
  id: string;
  identity: string;
  expiresAt: number;
  hits: number;
  /** Unit-length Float64 copy of the embedding; cosine == dot product for these rows. */
  unit: Float64Array;
}

function bucketKey(tenant: string, provider: string, model: string): string {
  // JSON keeps the key unambiguous even if ids contain the separator.
  return JSON.stringify([tenant, provider, model]);
}

function identityKey(entry: Pick<SemanticEntry, "tenant" | "provider" | "model" | "promptHash">): string {
  return JSON.stringify([entry.tenant, entry.provider, entry.model, entry.promptHash]);
}

function unitVector(embedding: number[]): Float64Array {
  let norm = 0;
  for (let i = 0; i < embedding.length; i++) {
    const value = embedding[i]!;
    norm += value * value;
  }
  const out = new Float64Array(embedding.length);
  if (norm === 0) return out;
  const scale = 1 / Math.sqrt(norm);
  for (let i = 0; i < embedding.length; i++) {
    out[i] = embedding[i]! * scale;
  }
  return out;
}

function dotProduct(a: Float64Array, b: Float64Array): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  const len = a.length;
  let i = 0;
  for (; i + 3 < len; i += 4) {
    s0 += a[i]! * b[i]!;
    s1 += a[i + 1]! * b[i + 1]!;
    s2 += a[i + 2]! * b[i + 2]!;
    s3 += a[i + 3]! * b[i + 3]!;
  }
  let sum = s0 + s1 + s2 + s3;
  for (; i < len; i++) sum += a[i]! * b[i]!;
  return sum;
}

let seq = 0;

/**
 * In-memory semantic store with compact Float32 unit vectors and LRU eviction:
 *   - rows are bucketed by (tenant, provider, model), so a lookup never scans
 *     another tenant's/provider's/model's rows;
 *   - each row stores a single Float32Array unit vector (half the memory of a
 *     JS float64 array and avoids storing both raw + unit copies), so cosine is
 *     an unrolled dot product;
 *   - an id Map preserves LRU order (recordHit bumps hot rows to the tail);
 *   - a min-expiry watermark skips the TTL sweep while nothing can expire.
 */
export class InMemoryVectorStore implements SemanticCacheStore {
  readonly name = "memory-vector";
  private byId = new Map<string, Row>();
  private byIdentity = new Map<string, string>();
  private buckets = new Map<string, Row[]>();
  private nextExpiry = Number.POSITIVE_INFINITY;
  private readonly maxEntries: number;

  constructor(opts: { maxEntries?: number } = {}) {
    const m = opts.maxEntries ?? 2000;
    this.maxEntries = Number.isFinite(m) && m > 0 ? Math.floor(m) : 2000;
  }

  get size(): number {
    return this.byId.size;
  }

  stats(): { entries: number; buckets: number } {
    return { entries: this.byId.size, buckets: this.buckets.size };
  }

  private sweep(now = Date.now()): void {
    if (now < this.nextExpiry) return;
    const expired: Row[] = [];
    for (const row of this.byId.values()) {
      if (now > row.expiresAt) expired.push(row);
    }
    for (const row of expired) this.removeRow(row);
    this.recomputeNextExpiry();
  }

  private recomputeNextExpiry(): void {
    let next = Number.POSITIVE_INFINITY;
    for (const row of this.byId.values()) {
      if (row.expiresAt < next) next = row.expiresAt;
    }
    this.nextExpiry = next;
  }

  private removeRow(row: Row): void {
    this.byId.delete(row.id);
    this.byIdentity.delete(row.identity);
    const key = bucketKey(row.tenant, row.provider, row.model);
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    const index = bucket.indexOf(row);
    if (index >= 0) bucket.splice(index, 1);
    if (bucket.length === 0) this.buckets.delete(key);
  }

  async findSimilar(
    embedding: number[],
    filter: SemanticFilter,
    opts: { threshold: number; topK: number },
  ): Promise<SemanticHit[]> {
    this.sweep();
    if (embedding.length !== EMBEDDING_DIM) return [];
    const bucket = this.buckets.get(bucketKey(filter.tenant, filter.provider, filter.model));
    if (!bucket || bucket.length === 0) return [];
    const query = unitVector(embedding);
    const out: SemanticHit[] = [];
    for (const row of bucket) {
      const similarity = dotProduct(query, row.unit);
      if (similarity < opts.threshold) continue;
      out.push({
        id: row.id,
        promptText: row.promptText,
        content: row.content,
        ...(row.reasoning ? { reasoning: row.reasoning } : {}),
        usage: row.usage,
        temperature: row.temperature,
        maxTokens: row.maxTokens,
        model: row.model,
        provider: row.provider,
        tenant: row.tenant,
        systemFingerprint: row.systemFingerprint,
        ...(row.historyFingerprint !== undefined ? { historyFingerprint: row.historyFingerprint } : {}),
        policyVersion: row.policyVersion,
        similarity,
      });
    }
    out.sort((a, b) => b.similarity - a.similarity);
    return out.slice(0, Math.max(1, opts.topK));
  }

  async save(entry: SemanticEntry): Promise<void> {
    if (entry.embedding.length !== EMBEDDING_DIM) return;
    this.sweep();
    const identity = identityKey(entry);
    const previousId = this.byIdentity.get(identity);
    if (previousId !== undefined) {
      const previous = this.byId.get(previousId);
      if (previous) this.removeRow(previous);
    }
    while (this.byId.size >= this.maxEntries) {
      const oldest = this.byId.values().next();
      if (oldest.done) break;
      this.removeRow(oldest.value);
    }
    const expiresAt = Date.now() + Math.max(1, entry.ttlSeconds) * 1000;
    const { embedding, ...rest } = entry;
    const row: Row = {
      ...rest,
      usage: entry.usage ? { ...entry.usage } : undefined,
      unit: unitVector(embedding),
      id: "memvec-" + Date.now() + "-" + seq++,
      identity,
      expiresAt,
      hits: 0,
    };
    this.byId.set(row.id, row);
    this.byIdentity.set(identity, row.id);
    const key = bucketKey(row.tenant, row.provider, row.model);
    const bucket = this.buckets.get(key);
    if (bucket) bucket.push(row);
    else this.buckets.set(key, [row]);
    if (expiresAt < this.nextExpiry) this.nextExpiry = expiresAt;
  }

  async recordHit(id: string): Promise<void> {
    const row = this.byId.get(id);
    if (!row) return;
    row.hits++;
    // LRU bump: keep hot entries at the end of Map insertion order.
    this.byId.delete(id);
    this.byId.set(id, row);
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    this.byId.clear();
    this.byIdentity.clear();
    this.buckets.clear();
    this.nextExpiry = Number.POSITIVE_INFINITY;
  }
}
