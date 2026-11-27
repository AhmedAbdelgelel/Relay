import type { FastifyInstance, FastifyReply } from "fastify";
import { readFile } from "node:fs/promises";
import path from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function serve(reply: FastifyReply, root: string, file: string): Promise<void> {
  const target = path.normalize(path.join(root, file));
  const rel = path.relative(root, target);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    reply.status(403).send("forbidden");
    return;
  }
  try {
    const body = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    reply.header("content-type", MIME[ext] ?? "application/octet-stream").send(body);
  } catch {
    reply.status(404).send("not found");
  }
}

export function registerPlayground(app: FastifyInstance, corsOrigin = "*"): void {
  const corsRoutes = new Set(["/health", "/metrics", "/providers", "/v1/chat/completions"]);
  app.addHook("onRequest", async (req, reply) => {
    if (!corsRoutes.has(req.url.split("?")[0])) return;
    reply.header("access-control-allow-origin", corsOrigin || "*");
    reply.header("access-control-allow-headers", "content-type, x-request-id, authorization, x-api-key, x-provider-key, x-cache-control, x-cache-ttl, x-fallback-providers");
    reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    reply.header(
      "access-control-expose-headers",
      "x-request-id, x-provider, x-cache, x-cache-layer, x-cache-guard, x-cache-hash, x-latency-ms, x-coalesced, x-semantic-similarity, x-lane, x-key-id, x-fallback, x-fallback-from, x-fallback-model",
    );
    if (req.method === "OPTIONS") {
      reply.status(204).send();
    }
  });

  const root = path.join(process.cwd(), "public");
  app.get("/", async (_req, reply) => {
    await serve(reply, root, "index.html");
  });
  app.get("/styles.css", async (_req, reply) => {
    await serve(reply, root, "styles.css");
  });
  app.get("/js/:name", async (req, reply) => {
    const { name } = req.params as { name: string };
    await serve(reply, root, path.join("js", name));
  });
}
