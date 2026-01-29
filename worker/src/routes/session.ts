/**
 * Session CRUD routes.
 *
 * Each route resolves a SessionAgent Durable Object by name and forwards the
 * request with a rewritten path that the DO's onRequest handler understands.
 */

import { Hono } from "hono";
import type { Env } from "../env";

type HonoEnv = { Bindings: Env };

function getStub(env: Env, sessionId: string) {
  const id = env.SESSION_AGENT.idFromName(sessionId);
  return env.SESSION_AGENT.get(id);
}

export function registerSessionRoutes(app: Hono<HonoEnv>): void {
  // POST /sessions — Create a new session
  app.post("/sessions", async (c) => {
    const body = await c.req.json<{ repo: string; author: string }>();
    if (!body.repo || !body.author) {
      return c.json({ error: "repo and author are required" }, 400);
    }

    const sessionId = crypto.randomUUID();
    const stub = getStub(c.env, sessionId);
    const workerOrigin = new URL(c.req.url).origin;

    return stub.fetch("http://do/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId,
        repo: body.repo,
        author: body.author,
        workerOrigin,
      }),
    });
  });

  // GET /sessions — List sessions from D1
  app.get("/sessions", async (c) => {
    try {
      const results = await c.env.DB.prepare(
        "SELECT * FROM sessions ORDER BY created_at DESC LIMIT 50",
      ).all();
      return c.json({ sessions: results.results });
    } catch {
      // D1 table may not exist yet
      return c.json({ sessions: [] });
    }
  });

  // GET /sessions/:id — Get session state from DO
  app.get("/sessions/:id", async (c) => {
    const stub = getStub(c.env, c.req.param("id"));
    return stub.fetch("http://do/state");
  });

  // GET /sessions/:id/messages — Get message history from DO
  app.get("/sessions/:id/messages", async (c) => {
    const stub = getStub(c.env, c.req.param("id"));
    const limit = c.req.query("limit") || "100";
    return stub.fetch(`http://do/messages?limit=${limit}`);
  });

  // DELETE /sessions/:id — Terminate session
  app.delete("/sessions/:id", async (c) => {
    const stub = getStub(c.env, c.req.param("id"));
    return stub.fetch("http://do/terminate", { method: "POST" });
  });

  // POST /sessions/:id/callback — Proxy Modal callback to DO
  app.post("/sessions/:id/callback", async (c) => {
    const stub = getStub(c.env, c.req.param("id"));
    return stub.fetch("http://do/callback", {
      method: "POST",
      headers: c.req.raw.headers,
      body: c.req.raw.body,
    });
  });
}
