/**
 * Prompt submission and WebSocket streaming routes.
 *
 * POST /sessions/:id/prompt  — Submit a prompt via HTTP
 * GET  /sessions/:id/stream  — WebSocket upgrade for real-time updates
 */

import { Hono } from "hono";
import type { Env } from "../env";

type HonoEnv = { Bindings: Env };

function getStub(env: Env, sessionId: string) {
  const id = env.SESSION_AGENT.idFromName(sessionId);
  return env.SESSION_AGENT.get(id);
}

export function registerPromptRoutes(app: Hono<HonoEnv>): void {
  // POST /sessions/:id/prompt — Submit prompt via HTTP
  // Injects sessionId so the DO can auto-initialize if needed.
  app.post("/sessions/:id/prompt", async (c) => {
    const sessionId = c.req.param("id");
    const stub = getStub(c.env, sessionId);
    const body = await c.req.json();
    return stub.fetch("http://do/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, sessionId }),
    });
  });

  // GET /sessions/:id/stream — WebSocket upgrade for real-time updates
  // Rewrite path to /stream, preserving query params and Upgrade header.
  // The DO's fetch() creates a WebSocketPair and calls ctx.acceptWebSocket().
  app.get("/sessions/:id/stream", async (c) => {
    const stub = getStub(c.env, c.req.param("id"));
    const url = new URL(c.req.url);
    url.pathname = "/stream";
    return stub.fetch(new Request(url.toString(), c.req.raw));
  });
}
