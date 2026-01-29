// Re-export Durable Object classes (required by wrangler)
export { SessionAgent } from "./durable-objects/session-agent";
export { EventBus } from "./durable-objects/event-bus";

import { Hono } from "hono";
import type { Env } from "./env";
import { registerSessionRoutes } from "./routes/session";
import { registerPromptRoutes } from "./routes/prompt";
import { registerEventRoutes } from "./routes/events";

type HonoEnv = { Bindings: Env };

const app = new Hono<HonoEnv>();

// Health check
app.get("/", (c) => c.json({ status: "ok", service: "inspect-api" }));

// Session CRUD, callback proxy
registerSessionRoutes(app);

// Prompt submission, WebSocket streaming
registerPromptRoutes(app);

// EventBus — real-time pub/sub, presence
registerEventRoutes(app);

// Fallback
app.all("*", (c) => c.json({ error: "Not Found" }, 404));

export default app;
