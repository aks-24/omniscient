/**
 * EventBus Durable Object
 *
 * Real-time pub/sub for broadcasting events across connected clients.
 * A single global instance coordinates presence and event delivery
 * across all sessions. Clients subscribe to session IDs and receive
 * events only for their subscribed sessions.
 *
 * Uses the Hibernatable WebSocket API for efficiency.
 * After hibernation wake, in-memory state is rebuilt from WebSocket tags.
 * Clients must re-subscribe to sessions after reconnecting.
 */

import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";

// ---------------------------------------------------------------------------
// Protocol — client → server
// ---------------------------------------------------------------------------

type ClientEvent =
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  | { type: "broadcast"; sessionId: string; event: BusEvent }
  | { type: "get_presence"; sessionId: string }
  | { type: "ping" };

// ---------------------------------------------------------------------------
// Protocol — server → client
// ---------------------------------------------------------------------------

type ServerEvent =
  | { type: "event"; sessionId: string; event: BusEvent }
  | { type: "presence"; sessionId: string; users: string[] }
  | { type: "subscribed"; sessionId: string }
  | { type: "unsubscribed"; sessionId: string }
  | { type: "pong" }
  | { type: "error"; code: string; detail: string };

// ---------------------------------------------------------------------------
// Event payload
// ---------------------------------------------------------------------------

interface BusEvent {
  type: "session.updated" | "message.added" | "user.joined" | "user.left";
  payload: Record<string, unknown>;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Per-client state (in-memory, rebuilt from tags after hibernation)
// ---------------------------------------------------------------------------

interface ClientState {
  userId: string;
  sessionIds: Set<string>;
  lastSeen: number;
  messageCount: number;
  windowStart: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const RATE_LIMIT_MAX = 100;
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const STALE_TIMEOUT_MS = 60_000; // 60s without heartbeat
const CLEANUP_INTERVAL_MS = 30_000; // check every 30s

// ===========================================================================
// EventBus
// ===========================================================================

export class EventBus extends DurableObject<Env> {
  private clients: Map<WebSocket, ClientState> = new Map();

  // =======================================================================
  // HTTP Handler
  // =======================================================================

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket upgrade
    if (url.pathname === "/connect") {
      return this.handleConnect(request);
    }

    // HTTP broadcast (called by SessionAgent or routes)
    if (request.method === "POST" && url.pathname === "/broadcast") {
      return this.handleHttpBroadcast(request);
    }

    // Presence query
    if (request.method === "GET" && url.pathname === "/presence") {
      const sessionId = url.searchParams.get("sessionId");
      if (!sessionId) {
        return Response.json(
          { error: "sessionId query param required" },
          { status: 400 },
        );
      }
      return Response.json({ users: this.getPresence(sessionId) });
    }

    return new Response("Not Found", { status: 404 });
  }

  // =======================================================================
  // WebSocket Lifecycle
  // =======================================================================

  private handleConnect(request: Request): Response {
    const url = new URL(request.url);
    const userId = url.searchParams.get("userId");

    if (!userId) {
      return Response.json(
        { error: "userId query param is required" },
        { status: 400 },
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [`user:${userId}`]);

    this.clients.set(server, {
      userId,
      sessionIds: new Set(),
      lastSeen: Date.now(),
      messageCount: 0,
      windowStart: Date.now(),
    });

    // Ensure stale-connection cleanup alarm is running
    void this.ctx.storage.setAlarm(Date.now() + CLEANUP_INTERVAL_MS);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message !== "string") return;

    const client = this.ensureClient(ws);

    // Rate limiting — sliding window
    const now = Date.now();
    if (now - client.windowStart > RATE_LIMIT_WINDOW_MS) {
      client.messageCount = 0;
      client.windowStart = now;
    }
    client.messageCount++;
    if (client.messageCount > RATE_LIMIT_MAX) {
      this.sendTo(ws, {
        type: "error",
        code: "RATE_LIMITED",
        detail: `Max ${RATE_LIMIT_MAX} messages per minute exceeded`,
      });
      return;
    }

    client.lastSeen = now;

    let parsed: ClientEvent;
    try {
      parsed = JSON.parse(message);
      if (!parsed || typeof parsed.type !== "string") throw new Error();
    } catch {
      this.sendTo(ws, {
        type: "error",
        code: "INVALID_MESSAGE",
        detail: "Could not parse message",
      });
      return;
    }

    switch (parsed.type) {
      case "subscribe":
        this.handleSubscribe(ws, client, parsed.sessionId);
        break;
      case "unsubscribe":
        this.handleUnsubscribe(ws, client, parsed.sessionId);
        break;
      case "broadcast":
        this.handleClientBroadcast(ws, client, parsed.sessionId, parsed.event);
        break;
      case "get_presence":
        this.sendTo(ws, {
          type: "presence",
          sessionId: parsed.sessionId,
          users: this.getPresence(parsed.sessionId),
        });
        break;
      case "ping":
        this.sendTo(ws, { type: "pong" });
        break;
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const client = this.clients.get(ws);
    if (!client) return;

    // Remove first so presence calculations exclude this client
    this.clients.delete(ws);

    for (const sessionId of client.sessionIds) {
      this.broadcastToSession(sessionId, {
        type: "event",
        sessionId,
        event: {
          type: "user.left",
          payload: { userId: client.userId },
          timestamp: new Date().toISOString(),
        },
      });

      this.broadcastToSession(sessionId, {
        type: "presence",
        sessionId,
        users: this.getPresence(sessionId),
      });
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error("EventBus WebSocket error:", error);
    this.clients.delete(ws);
    ws.close(1011, "Unexpected error");
  }

  // =======================================================================
  // Subscriptions
  // =======================================================================

  private handleSubscribe(
    ws: WebSocket,
    client: ClientState,
    sessionId: string,
  ): void {
    client.sessionIds.add(sessionId);
    this.sendTo(ws, { type: "subscribed", sessionId });

    // Notify others in this session
    this.broadcastToSession(
      sessionId,
      {
        type: "event",
        sessionId,
        event: {
          type: "user.joined",
          payload: { userId: client.userId },
          timestamp: new Date().toISOString(),
        },
      },
      ws,
    );

    // Send current presence to the new subscriber
    this.sendTo(ws, {
      type: "presence",
      sessionId,
      users: this.getPresence(sessionId),
    });
  }

  private handleUnsubscribe(
    ws: WebSocket,
    client: ClientState,
    sessionId: string,
  ): void {
    client.sessionIds.delete(sessionId);
    this.sendTo(ws, { type: "unsubscribed", sessionId });

    // Notify remaining subscribers
    this.broadcastToSession(sessionId, {
      type: "event",
      sessionId,
      event: {
        type: "user.left",
        payload: { userId: client.userId },
        timestamp: new Date().toISOString(),
      },
    });

    this.broadcastToSession(sessionId, {
      type: "presence",
      sessionId,
      users: this.getPresence(sessionId),
    });
  }

  private handleClientBroadcast(
    ws: WebSocket,
    client: ClientState,
    sessionId: string,
    event: BusEvent,
  ): void {
    if (!client.sessionIds.has(sessionId)) {
      this.sendTo(ws, {
        type: "error",
        code: "NOT_SUBSCRIBED",
        detail: `Not subscribed to session ${sessionId}`,
      });
      return;
    }

    this.broadcastToSession(
      sessionId,
      { type: "event", sessionId, event },
      ws,
    );
  }

  // =======================================================================
  // HTTP Broadcasting (server-side, called by SessionAgent or routes)
  // =======================================================================

  private async handleHttpBroadcast(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      sessionId: string;
      event: BusEvent;
    };

    if (!body.sessionId || !body.event) {
      return Response.json(
        { error: "sessionId and event are required" },
        { status: 400 },
      );
    }

    const count = this.broadcastToSession(body.sessionId, {
      type: "event",
      sessionId: body.sessionId,
      event: body.event,
    });

    return Response.json({ ok: true, recipients: count });
  }

  // =======================================================================
  // Broadcasting
  // =======================================================================

  /**
   * Send an event to all clients subscribed to a session.
   * Returns the number of recipients.
   */
  private broadcastToSession(
    sessionId: string,
    msg: ServerEvent,
    exclude?: WebSocket,
  ): number {
    const data = JSON.stringify(msg);
    let count = 0;

    for (const [ws, client] of this.clients) {
      if (ws === exclude) continue;
      if (!client.sessionIds.has(sessionId)) continue;
      try {
        ws.send(data);
        count++;
      } catch {
        // Socket may be closing
      }
    }

    return count;
  }

  private sendTo(ws: WebSocket, msg: ServerEvent): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Socket may be closing
    }
  }

  // =======================================================================
  // Presence
  // =======================================================================

  /**
   * Return the list of unique user IDs subscribed to a session.
   */
  private getPresence(sessionId: string): string[] {
    const users = new Set<string>();
    for (const [, client] of this.clients) {
      if (client.sessionIds.has(sessionId)) {
        users.add(client.userId);
      }
    }
    return [...users];
  }

  // =======================================================================
  // Stale Connection Cleanup
  // =======================================================================

  async alarm(): Promise<void> {
    // Rebuild client map for any WebSockets not tracked (after hibernation)
    for (const ws of this.ctx.getWebSockets()) {
      this.ensureClient(ws);
    }

    const now = Date.now();
    const stale: WebSocket[] = [];

    for (const [ws, client] of this.clients) {
      if (now - client.lastSeen > STALE_TIMEOUT_MS) {
        stale.push(ws);
      }
    }

    for (const ws of stale) {
      const client = this.clients.get(ws);
      if (client) {
        // Broadcast user.left to all subscribed sessions
        for (const sessionId of client.sessionIds) {
          this.broadcastToSession(
            sessionId,
            {
              type: "event",
              sessionId,
              event: {
                type: "user.left",
                payload: { userId: client.userId, reason: "timeout" },
                timestamp: new Date().toISOString(),
              },
            },
            ws,
          );
        }
        this.clients.delete(ws);
      }
      try {
        ws.close(1001, "Connection timed out — no heartbeat for 60s");
      } catch {
        // Already closed
      }
    }

    // Re-schedule only if there are active connections
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + CLEANUP_INTERVAL_MS);
    }
  }

  // =======================================================================
  // Helpers
  // =======================================================================

  /**
   * Ensure a WebSocket has an entry in the in-memory clients map.
   * After hibernation wake, the map is empty but WebSockets survive.
   * Rebuilds minimal client state from WebSocket tags.
   * Client must re-subscribe to sessions after hibernation.
   */
  private ensureClient(ws: WebSocket): ClientState {
    let client = this.clients.get(ws);
    if (!client) {
      let userId = "unknown";
      for (const tag of this.ctx.getTags(ws)) {
        if (tag.startsWith("user:")) {
          userId = tag.slice(5);
        }
      }
      client = {
        userId,
        sessionIds: new Set(),
        lastSeen: Date.now(),
        messageCount: 0,
        windowStart: Date.now(),
      };
      this.clients.set(ws, client);
    }
    return client;
  }
}
