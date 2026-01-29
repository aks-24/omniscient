/**
 * SessionAgent Durable Object
 *
 * Manages per-session state, messages, WebSocket connections, and prompt queuing.
 * Uses standard Cloudflare Durable Objects with Hibernatable WebSocket API.
 *
 * Storage:
 *   - DO-internal SQLite (this.sql) is the source of truth for messages
 *   - DO key-value storage (this.ctx.storage) holds session state
 *   - D1 is a durable backup, synced every 30s via alarm()
 */

import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import type { Session, Message, SessionUrls } from "@shared/types";

// ---------------------------------------------------------------------------
// Session state (persisted in DO key-value storage under key "session")
// ---------------------------------------------------------------------------

interface SessionState {
  sessionId: string;
  repo: string;
  author: string;
  status: Session["status"];
  urls: SessionUrls | null;
  workerOrigin: string;
  createdAt: string;
  updatedAt: string;
  lastPersistedAt: string | null;
}

// ---------------------------------------------------------------------------
// WebSocket protocol — client → server
// ---------------------------------------------------------------------------

type ClientMessage =
  | { type: "prompt"; content: string }
  | { type: "ping" }
  | { type: "get_history"; limit?: number }
  | { type: "get_state" };

// ---------------------------------------------------------------------------
// WebSocket protocol — server → client
// ---------------------------------------------------------------------------

type ServerMessage =
  | { type: "message"; message: Message }
  | { type: "message_batch"; messages: Message[] }
  | { type: "status"; status: Session["status"] }
  | { type: "urls"; urls: SessionUrls }
  | { type: "presence"; authors: string[] }
  | { type: "state"; state: SessionState }
  | { type: "error"; code: string; detail: string }
  | { type: "pong" };

// ---------------------------------------------------------------------------
// SQLite row shape
// ---------------------------------------------------------------------------

type MessageRow = {
  id: string;
  role: string;
  content: string;
  author: string;
  created_at: string;
};

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

interface InitBody {
  sessionId: string;
  repo: string;
  author: string;
  workerOrigin: string;
}

interface ModalCallbackBody {
  type: "chunk" | "complete" | "error" | "urls";
  content?: string;
  urls?: SessionUrls;
  error?: string;
}

// ===========================================================================
// SessionAgent
// ===========================================================================

export class SessionAgent extends DurableObject<Env> {
  private sql: SqlStorage;
  private sessionState: SessionState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;

    // Initialize SQLite schema
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK(role IN ('user','agent','system')),
        content TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at)",
    );

    // Load persisted session state into memory before handling any requests
    ctx.blockConcurrencyWhile(async () => {
      this.sessionState =
        (await ctx.storage.get<SessionState>("session")) ?? null;
    });
  }

  // =======================================================================
  // HTTP Handler
  // =======================================================================

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // WebSocket upgrade
    if (path === "/stream") {
      return this.handleStream(request);
    }

    try {
      if (request.method === "POST" && path === "/init") {
        return await this.handleInit(request);
      }
      if (request.method === "POST" && path === "/callback") {
        return await this.handleModalCallback(request);
      }
      if (request.method === "GET" && path === "/state") {
        return Response.json(this.sessionState ?? {});
      }
      if (request.method === "GET" && path === "/messages") {
        const limit = Number(url.searchParams.get("limit") || "100");
        return Response.json({ messages: this.queryMessages(limit) });
      }
      if (request.method === "POST" && path === "/prompt") {
        return await this.handleHttpPrompt(request);
      }
      if (request.method === "POST" && path === "/terminate") {
        await this.terminateSession();
        return Response.json({ ok: true });
      }
    } catch (err) {
      console.error(`Error handling ${request.method} ${path}:`, err);
      return Response.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        { status: 500 },
      );
    }

    return new Response("Not Found", { status: 404 });
  }

  // =======================================================================
  // WebSocket Lifecycle (Hibernatable WebSocket API)
  // =======================================================================

  /**
   * Upgrade an HTTP request to a WebSocket connection.
   * Tags the server socket with the author name for presence tracking.
   */
  private handleStream(request: Request): Response {
    const url = new URL(request.url);
    const author = url.searchParams.get("author") || "anonymous";

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [`author:${author}`]);

    // Send current state to the new connection
    if (this.sessionState?.sessionId) {
      server.send(
        JSON.stringify({
          type: "state",
          state: this.sessionState,
        } satisfies ServerMessage),
      );
    }

    // Broadcast updated presence to all clients
    this.broadcastPresence();

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Called when a WebSocket message is received.
   */
  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message !== "string") return;

    const parsed = this.parseClientMessage(message);
    if (!parsed) {
      this.sendTo(ws, {
        type: "error",
        code: "INVALID_MESSAGE",
        detail: "Could not parse message",
      });
      return;
    }

    switch (parsed.type) {
      case "prompt":
        await this.handleWsPrompt(parsed.content, ws);
        break;
      case "ping":
        this.sendTo(ws, { type: "pong" });
        break;
      case "get_history":
        this.handleGetHistory(ws, parsed.limit);
        break;
      case "get_state": {
        if (this.sessionState?.sessionId) {
          this.sendTo(ws, { type: "state", state: this.sessionState });
        }
        break;
      }
    }
  }

  /**
   * Called when a WebSocket connection closes.
   */
  async webSocketClose(): Promise<void> {
    this.broadcastPresence();
  }

  /**
   * Called when a WebSocket error occurs.
   */
  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error("WebSocket error:", error);
    ws.close(1011, "Unexpected error");
  }

  // =======================================================================
  // Session Management
  // =======================================================================

  /**
   * Initialize a new session. Called once by the main router on session creation.
   * Sets initial state, stores a system message, spawns the Modal sandbox,
   * and schedules D1 persistence.
   */
  private async handleInit(request: Request): Promise<Response> {
    const body = (await request.json()) as InitBody;
    const now = new Date().toISOString();

    await this.setSessionState({
      sessionId: body.sessionId,
      repo: body.repo,
      author: body.author,
      status: "spawning",
      urls: null,
      workerOrigin: body.workerOrigin,
      createdAt: now,
      updatedAt: now,
      lastPersistedAt: null,
    });

    this.storeMessage("system", `Session created for ${body.repo}`, "system");

    // Spawn sandbox on Modal (fire-and-forget — don't block response)
    this.ctx.waitUntil(this.spawnOnModal());

    // Schedule periodic D1 persistence (every 30s)
    await this.ctx.storage.setAlarm(Date.now() + 30_000);

    this.broadcastAll({ type: "status", status: "spawning" });

    return Response.json({ ok: true, sessionId: body.sessionId });
  }

  /**
   * Terminate the session. Persists final state to D1 and notifies all clients.
   */
  private async terminateSession(): Promise<void> {
    await this.setStatus("terminated");
    this.storeMessage("system", "Session terminated", "system");
    await this.persistToD1();
    this.broadcastAll({ type: "status", status: "terminated" });
  }

  // =======================================================================
  // HTTP Prompt
  // =======================================================================

  /**
   * Handle a prompt submitted via HTTP POST (not WebSocket).
   */
  private async handleHttpPrompt(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      prompt: string;
      author: string;
      sessionId?: string;
    };
    const content = body.prompt?.trim();
    const author = body.author?.trim();

    if (!content) {
      return Response.json(
        { error: "prompt is required and must be a non-empty string" },
        { status: 400 },
      );
    }

    if (!author) {
      return Response.json(
        { error: "author is required and must be a non-empty string" },
        { status: 400 },
      );
    }

    // Auto-initialize session state on first prompt if not already set up
    // (e.g. prompt sent directly without POST /sessions first)
    if (!this.sessionState?.sessionId) {
      const sessionId = body.sessionId || crypto.randomUUID();
      const now = new Date().toISOString();
      await this.setSessionState({
        sessionId,
        repo: "",
        author,
        status: "idle",
        urls: null,
        workerOrigin: new URL(request.url).origin,
        createdAt: now,
        updatedAt: now,
        lastPersistedAt: null,
      });
    }

    const s = this.sessionState!;

    if (s.status === "terminated") {
      return Response.json(
        { error: "Session is terminated" },
        { status: 409 },
      );
    }

    const id = this.storeMessage("user", content, author);
    const userMsg: Message = {
      id,
      sessionId: s.sessionId,
      role: "user",
      content,
      author,
      createdAt: new Date().toISOString(),
    };
    this.broadcastAll({ type: "message", message: userMsg });

    await this.setStatus("working");
    this.ctx.waitUntil(this.sendToModal(content, author));

    return Response.json({ ok: true, messageId: id });
  }

  // =======================================================================
  // WebSocket Prompt
  // =======================================================================

  /**
   * Handle a prompt received over WebSocket.
   * Author is extracted from the WebSocket's tags.
   */
  private async handleWsPrompt(
    content: string,
    ws: WebSocket,
  ): Promise<void> {
    const author = this.getAuthor(ws);
    const s = this.requireState();

    if (s.status === "terminated") {
      this.sendTo(ws, {
        type: "error",
        code: "SESSION_TERMINATED",
        detail: "Cannot send prompts to a terminated session",
      });
      return;
    }

    const id = this.storeMessage("user", content, author);
    const userMsg: Message = {
      id,
      sessionId: s.sessionId,
      role: "user",
      content,
      author,
      createdAt: new Date().toISOString(),
    };
    this.broadcastAll({ type: "message", message: userMsg });

    await this.setStatus("working");
    this.ctx.waitUntil(this.sendToModal(content, author));
  }

  // =======================================================================
  // Messages
  // =======================================================================

  /**
   * Store a message in DO-internal SQLite. Returns the generated message ID.
   */
  private storeMessage(role: string, content: string, author: string): string {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.sql.exec(
      "INSERT INTO messages (id, role, content, author, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      role,
      content,
      author,
      createdAt,
    );
    return id;
  }

  /**
   * Query messages from DO-internal SQLite, ordered by creation time ascending.
   */
  private queryMessages(limit: number): Message[] {
    const rows = this.sql
      .exec<MessageRow>(
        "SELECT id, role, content, author, created_at FROM messages ORDER BY created_at ASC LIMIT ?",
        limit,
      )
      .toArray();

    return rows.map((row) => this.rowToMessage(row));
  }

  /**
   * Send message history to a specific WebSocket.
   */
  private handleGetHistory(ws: WebSocket, limit?: number): void {
    const messages = this.queryMessages(limit || 100);
    this.sendTo(ws, { type: "message_batch", messages });
  }

  // =======================================================================
  // Modal Integration
  // =======================================================================

  /**
   * Spawn a new sandbox on Modal for this session.
   * Fire-and-forget: Modal will POST back to /callback when the sandbox is ready.
   */
  private async spawnOnModal(): Promise<void> {
    try {
      const modalUrl = this.env.MODAL_API_URL;
      if (!modalUrl) {
        await this.setStatus("failed");
        this.broadcastAll({
          type: "error",
          code: "MODAL_NOT_CONFIGURED",
          detail: "MODAL_API_URL is not set",
        });
        return;
      }

      const s = this.requireState();
      const response = await fetch(`${modalUrl}/sessions/spawn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: s.sessionId,
          repo: s.repo,
          callback_url: this.getCallbackUrl(),
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Modal spawn failed: ${response.status} ${text}`);
      }
    } catch (error) {
      console.error("Failed to spawn on Modal:", error);
      await this.setStatus("failed");
      this.broadcastAll({
        type: "error",
        code: "SPAWN_FAILED",
        detail:
          error instanceof Error
            ? error.message
            : "Unknown error spawning sandbox",
      });
    }
  }

  /**
   * Send a prompt to the Modal sandbox.
   * Fire-and-forget: Modal will POST streaming chunks and completion to /callback.
   */
  private async sendToModal(content: string, author: string): Promise<void> {
    try {
      const modalUrl = this.env.MODAL_API_URL;
      if (!modalUrl) throw new Error("MODAL_API_URL is not set");

      const s = this.requireState();
      const response = await fetch(
        `${modalUrl}/sessions/${s.sessionId}/prompt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content,
            author,
            callback_url: this.getCallbackUrl(),
          }),
        },
      );

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Modal prompt failed: ${response.status} ${text}`);
      }
    } catch (error) {
      console.error("Failed to send prompt to Modal:", error);
      await this.setStatus("failed");
      this.broadcastAll({
        type: "error",
        code: "PROMPT_FAILED",
        detail:
          error instanceof Error
            ? error.message
            : "Unknown error sending prompt",
      });
    }
  }

  /**
   * Handle a callback from the Modal backend.
   * Payload types: chunk (streaming), complete (done), urls (sandbox ready), error.
   */
  private async handleModalCallback(request: Request): Promise<Response> {
    const body = (await request.json()) as ModalCallbackBody;
    const sessionId = this.sessionState?.sessionId ?? "";

    switch (body.type) {
      case "chunk": {
        if (body.content) {
          const id = this.storeMessage("agent", body.content, "agent");
          this.broadcastAll({
            type: "message",
            message: this.makeMessage(
              id,
              "agent",
              body.content,
              "agent",
              sessionId,
            ),
          });
        }
        break;
      }

      case "complete": {
        await this.setStatus("idle");
        if (body.content) {
          const id = this.storeMessage("agent", body.content, "agent");
          this.broadcastAll({
            type: "message",
            message: this.makeMessage(
              id,
              "agent",
              body.content,
              "agent",
              sessionId,
            ),
          });
        }
        break;
      }

      case "urls": {
        if (body.urls) {
          await this.setUrls(body.urls);
          await this.setStatus("idle");
        }
        break;
      }

      case "error": {
        await this.setStatus("failed");
        this.broadcastAll({
          type: "error",
          code: "MODAL_ERROR",
          detail: body.error || "Unknown Modal error",
        });
        break;
      }
    }

    return Response.json({ ok: true });
  }

  /**
   * Construct the callback URL that Modal should POST results to.
   * The main worker router proxies /sessions/:id/callback → this DO's /callback.
   */
  private getCallbackUrl(): string {
    const s = this.requireState();
    return `${s.workerOrigin}/sessions/${s.sessionId}/callback`;
  }

  // =======================================================================
  // Broadcasting
  // =======================================================================

  /**
   * Broadcast a server message to all connected WebSocket clients.
   */
  private broadcastAll(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data);
      } catch {
        // WebSocket may be closing
      }
    }
  }

  /**
   * Send a server message to a single WebSocket.
   */
  private sendTo(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // WebSocket may be closing
    }
  }

  /**
   * Compute connected authors from WebSocket tags and broadcast presence.
   */
  private broadcastPresence(): void {
    const authors = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const author = this.getAuthor(ws);
      if (author !== "anonymous") {
        authors.add(author);
      }
    }
    this.broadcastAll({ type: "presence", authors: [...authors] });
  }

  // =======================================================================
  // State Helpers
  // =======================================================================

  /**
   * Get the current state, throwing if uninitialized.
   */
  private requireState(): SessionState {
    if (!this.sessionState?.sessionId) {
      throw new Error("SessionAgent: state not initialized");
    }
    return this.sessionState;
  }

  /**
   * Persist session state to both in-memory cache and DO storage.
   */
  private async setSessionState(state: SessionState): Promise<void> {
    this.sessionState = state;
    await this.ctx.storage.put("session", state);
  }

  /**
   * Update session status, persist, and broadcast.
   */
  private async setStatus(status: Session["status"]): Promise<void> {
    if (!this.sessionState?.sessionId) return;
    await this.setSessionState({
      ...this.sessionState,
      status,
      updatedAt: new Date().toISOString(),
    });
    this.broadcastAll({ type: "status", status });
  }

  /**
   * Update session URLs (sandbox is ready), persist, and broadcast.
   */
  private async setUrls(urls: SessionUrls): Promise<void> {
    if (!this.sessionState?.sessionId) return;
    await this.setSessionState({
      ...this.sessionState,
      urls,
      updatedAt: new Date().toISOString(),
    });
    this.broadcastAll({ type: "urls", urls });
  }

  /**
   * Extract author name from a WebSocket's tags.
   */
  private getAuthor(ws: WebSocket): string {
    for (const tag of this.ctx.getTags(ws)) {
      if (tag.startsWith("author:")) {
        return tag.slice(7);
      }
    }
    return "anonymous";
  }

  // =======================================================================
  // D1 Persistence
  // =======================================================================

  /**
   * Alarm handler — runs every 30s while the session is active.
   * Persists session state and new messages to D1 as a durable backup.
   */
  async alarm(): Promise<void> {
    await this.persistToD1();

    // Re-schedule if session is still active
    if (
      this.sessionState?.status &&
      this.sessionState.status !== "terminated"
    ) {
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    }
  }

  /**
   * Upsert session row and batch-insert new messages to D1.
   * Best-effort: DO SQLite is the source of truth, D1 is the durable backup.
   */
  private async persistToD1(): Promise<void> {
    try {
      const db = this.env.DB;
      const state = this.sessionState;
      if (!state?.sessionId) return;

      // Upsert session row
      await db
        .prepare(
          `INSERT INTO sessions (id, repo, author, status, urls, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             urls = excluded.urls,
             updated_at = excluded.updated_at`,
        )
        .bind(
          state.sessionId,
          state.repo,
          state.author,
          state.status,
          state.urls ? JSON.stringify(state.urls) : null,
          state.createdAt,
          state.updatedAt,
        )
        .run();

      // Batch-insert new messages since last persist
      const since = state.lastPersistedAt || "1970-01-01T00:00:00.000Z";
      const newRows = this.sql
        .exec<MessageRow>(
          "SELECT id, role, content, author, created_at FROM messages WHERE created_at > ? ORDER BY created_at ASC",
          since,
        )
        .toArray();

      if (newRows.length > 0) {
        const stmt = db.prepare(
          "INSERT OR IGNORE INTO messages (id, session_id, role, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        );
        await db.batch(
          newRows.map((row) =>
            stmt.bind(
              row.id,
              state.sessionId,
              row.role,
              row.content,
              row.author,
              row.created_at,
            ),
          ),
        );
      }

      // Update last persisted timestamp
      await this.setSessionState({
        ...state,
        lastPersistedAt: new Date().toISOString(),
      });
    } catch (error) {
      // Best-effort — DO SQLite is the source of truth
      console.error("D1 persistence failed:", error);
    }
  }

  // =======================================================================
  // Utility
  // =======================================================================

  /**
   * Construct a Message object for broadcasting.
   */
  private makeMessage(
    id: string,
    role: Message["role"],
    content: string,
    author: string,
    sessionId: string,
  ): Message {
    return {
      id,
      sessionId,
      role,
      content,
      author,
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * Parse a raw WebSocket message string into a typed ClientMessage.
   */
  private parseClientMessage(raw: string): ClientMessage | null {
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || typeof data.type !== "string") {
        return null;
      }

      switch (data.type) {
        case "prompt":
          if (typeof data.content !== "string" || !data.content.trim()) {
            return null;
          }
          return { type: "prompt", content: data.content };
        case "ping":
          return { type: "ping" };
        case "get_history":
          return {
            type: "get_history",
            limit:
              typeof data.limit === "number" ? data.limit : undefined,
          };
        case "get_state":
          return { type: "get_state" };
        default:
          return null;
      }
    } catch {
      return null;
    }
  }

  /**
   * Convert a SQLite row to a Message object.
   */
  private rowToMessage(row: MessageRow): Message {
    return {
      id: row.id,
      sessionId: this.sessionState?.sessionId ?? "",
      role: row.role as Message["role"],
      content: row.content,
      author: row.author,
      createdAt: row.created_at,
    };
  }
}
