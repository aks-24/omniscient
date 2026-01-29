/**
 * EventBus routes.
 *
 * All requests go to a single global EventBus Durable Object instance
 * (idFromName("global")) that coordinates presence and broadcasting
 * across all sessions.
 */

import { Hono } from "hono";
import type { Env } from "../env";

type HonoEnv = { Bindings: Env };

function getStub(env: Env) {
  const id = env.EVENT_BUS.idFromName("global");
  return env.EVENT_BUS.get(id);
}

export function registerEventRoutes(app: Hono<HonoEnv>): void {
  // GET /events/connect?userId=... — WebSocket upgrade
  app.get("/events/connect", async (c) => {
    const stub = getStub(c.env);
    const url = new URL(c.req.url);
    url.pathname = "/connect";
    return stub.fetch(new Request(url.toString(), c.req.raw));
  });

  // POST /events/broadcast — Server-side event broadcasting
  app.post("/events/broadcast", async (c) => {
    const stub = getStub(c.env);
    return stub.fetch("http://do/broadcast", {
      method: "POST",
      headers: c.req.raw.headers,
      body: c.req.raw.body,
    });
  });

  // GET /events/presence?sessionId=... — Get users in a session
  app.get("/events/presence", async (c) => {
    const sessionId = c.req.query("sessionId");
    if (!sessionId) {
      return c.json({ error: "sessionId query param required" }, 400);
    }
    const stub = getStub(c.env);
    return stub.fetch(
      `http://do/presence?sessionId=${encodeURIComponent(sessionId)}`,
    );
  });
}
