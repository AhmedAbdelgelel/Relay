import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { log } from "../infrastructure/logger.js";
import { metrics } from "../observability/metrics.js";

const NO_STORE_PREFIXES = ["/v1/register", "/v1/connections", "/v1/usage", "/v1/chat/completions"];

/**
 * Baseline HTTP security headers applied to every gateway response.
 * Sensitive API routes (`/v1/*`) also receive `Cache-Control: no-store` so
 * shared proxies and browsers never persist tokens, credentials, or completions.
 */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (!reply.hasHeader("x-content-type-options")) {
      reply.header("x-content-type-options", "nosniff");
    }
    if (!reply.hasHeader("x-frame-options")) {
      reply.header("x-frame-options", "DENY");
    }
    if (!reply.hasHeader("referrer-policy")) {
      reply.header("referrer-policy", "no-referrer");
    }
    if (!reply.hasHeader("permissions-policy")) {
      reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    }
    const urlPath = request.url.split("?")[0] ?? "";
    if (!reply.hasHeader("cache-control") && NO_STORE_PREFIXES.some((p) => urlPath.startsWith(p))) {
      reply.header("cache-control", "no-store");
    }
    return payload;
  });
}

export interface RateLimiterOpts {
  /** Max requests allowed per IP per window. `0` disables limiting. */
  maxPerWindow?: number;
  /** Sliding/fixed window duration in milliseconds. Default: 60_000 (1 min). */
  windowMs?: number;
  /** Optional clock override for deterministic unit tests. */
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 10_000;

/**
 * Bounded per-IP rate limiter for unauthenticated registration (`POST /v1/register`).
 * Prevents credential-store and API-key-table flooding without requiring Redis.
 */
export function createRegisterRateLimiter(opts: RateLimiterOpts = {}): preHandlerHookHandler {
  const max = opts.maxPerWindow ?? 60;
  const windowMs = Math.max(1000, opts.windowMs ?? 60_000);
  const nowFn = opts.now ?? Date.now;
  const buckets = new Map<string, Bucket>();

  return function registerRateLimit(request: FastifyRequest, reply: FastifyReply, done: (err?: Error) => void): void {
    if (max <= 0) {
      done();
      return;
    }
    const now = nowFn();
    const key = request.ip || "unknown";
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      if (buckets.size >= MAX_BUCKETS) {
        // Evict the oldest bucket in insertion order so memory stays bounded.
        const oldest = buckets.keys().next();
        if (!oldest.done) buckets.delete(oldest.value);
      }
      bucket = { count: 1, resetAt: now + windowMs };
      buckets.set(key, bucket);
      done();
      return;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      const requestId = (request.headers["x-request-id"] as string) || randomUUID();
      metrics.inc("auth_rejects_total");
      log({ request_id: requestId, status: 429, error_code: "rate_limited" });
      reply
        .header("x-request-id", requestId)
        .header("retry-after", String(retryAfterSec))
        .status(429)
        .send({
          error: {
            code: "rate_limited",
            message: `too many registration requests; retry after ${retryAfterSec}s`,
            request_id: requestId,
          },
        });
      return;
    }
    done();
  };
}
