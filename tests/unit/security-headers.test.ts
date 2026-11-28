import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSecurityHeaders, createRegisterRateLimiter } from "../../src/api/security.js";
import { loadConfig } from "../../src/infrastructure/config.js";
import { buildServer } from "../../src/server.js";

describe("API security hardening", () => {
  it("attaches baseline security headers and no-store on /v1/* responses", async () => {
    const prevProvider = process.env.PROVIDER;
    const prevSemantic = process.env.SEMANTIC_ENABLED;
    process.env.PROVIDER = "mock";
    process.env.SEMANTIC_ENABLED = "0";
    const { app } = buildServer();
    try {
      const regRes = await app.inject({
        method: "POST",
        url: "/v1/register",
        payload: { name: "sec-test", provider: "mock", provider_key: "mock-key" },
      });
      expect(regRes.statusCode).toBe(201);
      expect(regRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(regRes.headers["x-frame-options"]).toBe("DENY");
      expect(regRes.headers["referrer-policy"]).toBe("no-referrer");
      expect(regRes.headers["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
      expect(regRes.headers["cache-control"]).toBe("no-store");

      const { key } = JSON.parse(regRes.body) as { key: string };
      const chatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${key}` },
        payload: { model: "mock", messages: [{ role: "user", content: "hi" }] },
      });
      expect(chatRes.statusCode).toBe(200);
      expect(chatRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(chatRes.headers["cache-control"]).toBe("no-store");
    } finally {
      if (prevProvider === undefined) delete process.env.PROVIDER;
      else process.env.PROVIDER = prevProvider;
      if (prevSemantic === undefined) delete process.env.SEMANTIC_ENABLED;
      else process.env.SEMANTIC_ENABLED = prevSemantic;
      await app.close();
    }
  }, 15_000);

  it("rejects oversized messages arrays (>256) cleanly with 400 invalid_request", async () => {
    const { app } = buildServer();
    try {
      const messages = Array.from({ length: 257 }, (_, i) => ({ role: "user" as const, content: `m${i}` }));
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { "x-provider-key": "tryout" },
        payload: { model: "mock", messages },
      });
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("invalid_request");
      expect(body.error.message).toContain("256");
    } finally {
      await app.close();
    }
  });

  it("rate limits repeated /v1/register calls per IP and resets after window", async () => {
    let clock = 1_000_000;
    const app = Fastify({ logger: false });
    registerSecurityHeaders(app);
    const limiter = createRegisterRateLimiter({ maxPerWindow: 2, windowMs: 60_000, now: () => clock });
    app.post("/v1/register", { preHandler: limiter }, async (_req, reply) => reply.status(201).send({ ok: true }));

    try {
      const r1 = await app.inject({ method: "POST", url: "/v1/register" });
      const r2 = await app.inject({ method: "POST", url: "/v1/register" });
      const r3 = await app.inject({ method: "POST", url: "/v1/register" });
      expect(r1.statusCode).toBe(201);
      expect(r2.statusCode).toBe(201);
      expect(r3.statusCode).toBe(429);
      expect(Number(r3.headers["retry-after"])).toBeGreaterThanOrEqual(1);

      clock += 60_001;
      const r4 = await app.inject({ method: "POST", url: "/v1/register" });
      expect(r4.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("keeps allowTryoutServerKey disabled by default and honors ALLOW_TRYOUT_SERVER_KEY=1", () => {
    expect(loadConfig({}).allowTryoutServerKey).toBe(false);
    expect(loadConfig({ ALLOW_TRYOUT_SERVER_KEY: "1" }).allowTryoutServerKey).toBe(true);
  });
});
