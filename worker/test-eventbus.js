// Test script for EventBus Durable Object
// Run: node worker/test-eventbus.js
// Requires: wrangler dev running on port 8787

const WebSocket = require("ws");

const BASE = "ws://localhost:8787/events/connect";
const SESSION_ID = "test-session-" + Date.now();

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    failed++;
  }
}

function connect(userId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE}?userId=${userId}`);
    const timeout = setTimeout(
      () => reject(new Error(`Connection timeout for ${userId}`)),
      5000,
    );
    ws.on("open", () => {
      clearTimeout(timeout);
      resolve(ws);
    });
    ws.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

function waitForMessage(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for message")),
      timeoutMs,
    );
    const handler = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) {
        clearTimeout(timeout);
        ws.removeListener("message", handler);
        resolve(msg);
      }
    };
    ws.on("message", handler);
  });
}

function collectMessages(ws) {
  const messages = [];
  ws.on("message", (raw) => {
    messages.push(JSON.parse(raw.toString()));
  });
  return messages;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function testEventBus() {
  console.log("\n=== EventBus Integration Tests ===\n");
  console.log(`Session: ${SESSION_ID}\n`);

  // ------------------------------------------------------------------
  // 1. Connect two clients
  // ------------------------------------------------------------------
  console.log("1. Connecting clients...");
  let ws1, ws2;
  try {
    [ws1, ws2] = await Promise.all([connect("alice"), connect("bob")]);
    assert(true, "Both clients connected");
  } catch (err) {
    console.error(
      "\nFailed to connect. Is `wrangler dev` running on port 8787?\n",
      err.message,
    );
    process.exit(1);
  }

  const ws2Messages = collectMessages(ws2);

  // ------------------------------------------------------------------
  // 2. Subscribe both clients to the same session
  // ------------------------------------------------------------------
  console.log("\n2. Subscribing to session...");

  // Subscribe client 1 and wait for ack + presence
  const sub1Ack = waitForMessage(
    ws1,
    (m) => m.type === "subscribed" && m.sessionId === SESSION_ID,
  );
  ws1.send(JSON.stringify({ type: "subscribe", sessionId: SESSION_ID }));
  const ack1 = await sub1Ack;
  assert(ack1.type === "subscribed", "Client 1 got subscribe ack");

  // Wait for client 1's presence message
  const presence1 = await waitForMessage(
    ws1,
    (m) => m.type === "presence" && m.sessionId === SESSION_ID,
  );
  assert(
    presence1.users.includes("alice"),
    "Client 1 sees itself in presence: " + JSON.stringify(presence1.users),
  );

  // Subscribe client 2 — should get ack, presence, and client 1 should get user.joined
  const joinedEvent = waitForMessage(
    ws1,
    (m) =>
      m.type === "event" &&
      m.event?.type === "user.joined" &&
      m.event?.payload?.userId === "bob",
  );
  const sub2Ack = waitForMessage(
    ws2,
    (m) => m.type === "subscribed" && m.sessionId === SESSION_ID,
  );
  ws2.send(JSON.stringify({ type: "subscribe", sessionId: SESSION_ID }));

  const ack2 = await sub2Ack;
  assert(ack2.type === "subscribed", "Client 2 got subscribe ack");

  const joined = await joinedEvent;
  assert(
    joined.event.payload.userId === "bob",
    "Client 1 received user.joined for bob",
  );

  // Client 2 should see both users in presence
  const presence2 = await waitForMessage(
    ws2,
    (m) => m.type === "presence" && m.sessionId === SESSION_ID,
  );
  assert(
    presence2.users.includes("alice") && presence2.users.includes("bob"),
    "Client 2 sees both users in presence: " + JSON.stringify(presence2.users),
  );

  // ------------------------------------------------------------------
  // 3. Broadcast an event from client 1 — client 2 should receive it
  // ------------------------------------------------------------------
  console.log("\n3. Broadcasting event...");

  ws2Messages.length = 0; // clear collected messages

  const eventPayload = {
    type: "broadcast",
    sessionId: SESSION_ID,
    event: {
      type: "message.added",
      payload: { content: "Hello from alice!" },
      timestamp: new Date().toISOString(),
    },
  };

  const broadcastReceived = waitForMessage(
    ws2,
    (m) =>
      m.type === "event" &&
      m.event?.type === "message.added" &&
      m.event?.payload?.content === "Hello from alice!",
  );

  ws1.send(JSON.stringify(eventPayload));

  const received = await broadcastReceived;
  assert(
    received.event.payload.content === "Hello from alice!",
    "Client 2 received broadcast: " + received.event.payload.content,
  );

  // ------------------------------------------------------------------
  // 4. Presence query via get_presence
  // ------------------------------------------------------------------
  console.log("\n4. Querying presence...");

  const presenceQuery = waitForMessage(
    ws1,
    (m) => m.type === "presence" && m.sessionId === SESSION_ID,
  );
  ws1.send(
    JSON.stringify({ type: "get_presence", sessionId: SESSION_ID }),
  );
  const presenceResult = await presenceQuery;
  assert(
    presenceResult.users.length === 2,
    "Presence shows 2 users: " + JSON.stringify(presenceResult.users),
  );

  // ------------------------------------------------------------------
  // 5. Unsubscribe client 2 — client 1 should get user.left
  // ------------------------------------------------------------------
  console.log("\n5. Testing unsubscribe (user.left)...");

  const leftEvent = waitForMessage(
    ws1,
    (m) =>
      m.type === "event" &&
      m.event?.type === "user.left" &&
      m.event?.payload?.userId === "bob",
  );

  ws2.send(
    JSON.stringify({ type: "unsubscribe", sessionId: SESSION_ID }),
  );

  const left = await leftEvent;
  assert(
    left.event.payload.userId === "bob",
    "Client 1 received user.left for bob",
  );

  // Presence should now show only alice
  const presenceAfterLeave = await waitForMessage(
    ws1,
    (m) =>
      m.type === "presence" &&
      m.sessionId === SESSION_ID &&
      m.users.length === 1,
  );
  assert(
    presenceAfterLeave.users.length === 1 &&
      presenceAfterLeave.users[0] === "alice",
    "Presence updated to alice only: " +
      JSON.stringify(presenceAfterLeave.users),
  );

  // ------------------------------------------------------------------
  // 6. Ping/pong heartbeat
  // ------------------------------------------------------------------
  console.log("\n6. Testing ping/pong...");

  const pong = waitForMessage(ws1, (m) => m.type === "pong");
  ws1.send(JSON.stringify({ type: "ping" }));
  await pong;
  assert(true, "Ping/pong works");

  // ------------------------------------------------------------------
  // 7. Rate limiting — send 101+ messages on a fresh connection
  // ------------------------------------------------------------------
  console.log("\n7. Testing rate limiting...");

  // Use a fresh connection so the rate window is clean
  const ws3 = await connect("charlie");
  const ws3All = [];
  ws3.on("message", (raw) => ws3All.push(JSON.parse(raw.toString())));

  // Fire 110 pings without waiting for responses
  for (let i = 0; i < 110; i++) {
    ws3.send(JSON.stringify({ type: "ping" }));
  }

  // Wait for all responses to arrive
  await sleep(2000);

  const rateLimitErrors = ws3All.filter(
    (m) => m.type === "error" && m.code === "RATE_LIMITED",
  );
  assert(
    rateLimitErrors.length > 0,
    `Rate limiting triggered (${rateLimitErrors.length} errors from 110 messages)`,
  );
  ws3.close();

  // ------------------------------------------------------------------
  // Cleanup
  // ------------------------------------------------------------------
  console.log("\n---");
  ws1.close();
  ws2.close();
  await sleep(200);

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

testEventBus().catch((err) => {
  console.error("\nTest crashed:", err);
  process.exit(1);
});
