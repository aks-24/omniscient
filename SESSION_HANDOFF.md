# Session Handoff — Inspect Project

> Feed this file to a new Claude session to resume work on the Inspect project.
> Last updated: 2026-01-29

---

## What Is Inspect?

A background coding agent system (inspired by Ramp's internal tool) that spins up sandboxed dev environments where an AI agent (OpenCode) writes, tests, and verifies code autonomously. Multi-client (Web, Slack, Chrome Extension) with real-time multiplayer collaboration.

**Reference docs** (read these first):
- `CLAUDE.md` — Architecture, principles (DO/DON'T), file structure, conventions
- `IMPLEMENTATION.md` — Step-by-step build guide with prompts for each phase
- `CHECKLIST.md` — All tasks across 5 phases with checkboxes

---

## Architecture Stack

| Layer | Tech | Location |
|-------|------|----------|
| Sandboxed execution | Modal (Python) | `modal/` |
| API layer | Cloudflare Workers + Durable Objects | `worker/` |
| Database | Cloudflare D1 (metadata), DO SQLite (messages) | worker bindings |
| Object storage | Cloudflare R2 | worker bindings |
| Frontend | React + Next.js + Tailwind | `frontend/` |
| Slack bot | Python + Slack Bolt | `slack-bot/` |
| Chrome extension | TypeScript (Manifest V3) | `chrome-extension/` |
| Shared types | TypeScript interfaces | `shared/` |

---

## What Has Been Implemented

### Phase 1: Modal Backend — COMPLETE (code written, not deployed/tested)

#### Project Structure (Step 1.1)
- All directories created: `modal/`, `worker/`, `frontend/`, `slack-bot/`, `chrome-extension/`, `shared/`
- Git repo initialized, `.gitignore`, `README.md`
- Placeholder files created for all future components

#### Base Image (`modal/images/base.py`) (Step 1.1)
- 7 named image layers for optimal build caching:
  1. `_system_image` — debian_slim + system packages (git, curl, build-essential, chromium, xvfb, x11vnc, fluxbox, websockify, tmux, etc.)
  2. `_node_image` — Node.js 20.x
  3. `_binaries_image` — ttyd 1.7.7, noVNC (git clone)
  4. `_code_server_image` — code-server (VS Code in browser)
  5. `_npm_image` — `@opencode-ai/sdk` global npm package
  6. `_python_image` — `opencode-server`, `PyGithub`, `requests`
  7. `base_image` — `/workspace` dir, Fluxbox config, git defaults, env vars
- `ImageVerification` / `ToolCheck` dataclasses for image validation
- `verify_base_image()` Modal function to check all tools and paths
- Exports: `app` (Modal App named "inspect"), `base_image`

#### Extended Images
- `modal/images/webapp.py` — extends base with yarn, pnpm, typescript, eslint, prettier, Playwright
- `modal/images/core.py` — extends base with pytest, ruff, mypy, postgresql-client, redis-tools

#### Snapshot System (`modal/snapshot.py`)
- `SnapshotMetadata` and `RepoConfig` dataclasses
- `build_snapshots()` — cron job every 30 min via `modal.Period(minutes=30)`
- `build_snapshot()` — on-demand single repo snapshot
- Auto-detects deps (package.json, requirements.txt, pyproject.toml, lockfiles for pnpm/yarn)
- Uses `modal.Volume("inspect-snapshots")` for storage, `modal.Dict("snapshot-metadata")` for metadata

#### Sandbox Lifecycle (`modal/sandbox.py`)
- `Sandbox` dataclass with `session_id`, `repo_dir`, `services` dict
- `ServiceStatus` enum (STARTING, RUNNING, STOPPED, FAILED)
- `ServiceInfo` dataclass
- Port assignments: opencode=8080, vscode=8081, vnc=5900, websockify=6080, dev_server=3000, terminal=7681
- Methods: `start_all_services()`, `stop_all_services()`, `health_check()`
- Spawns processes with `subprocess.Popen` in new sessions (`os.setsid`)

#### Session Orchestration (`modal/session.py`)
- `SessionConfig` and `SessionState` dataclasses
- `spawn_session()` — finds snapshot, copies to workspace, syncs repo, starts sandbox, creates tunnels
- `restore_session()`, `terminate_session()`, `sync_session()`
- Uses `modal.Volume("inspect-sessions")` and `modal.Dict("active-sessions")`

#### Proxy/Tunnel Management (`modal/proxy.py`)
- `TunnelInfo` and `TunnelManager` dataclasses
- `create_tunnel()` — wraps `modal.forward(port)`
- `create_all_tunnels()` — creates tunnels for all service ports
- Auth token generation via `secrets.token_urlsafe(32)`

#### Requirements (`modal/requirements.txt`)
```
modal>=0.64.0
PyGithub>=2.1.0
requests>=2.31.0
opencode-server
```

All Python files pass `py_compile` syntax validation.

---

### Phase 2: API Layer — PARTIALLY COMPLETE

#### Worker Setup (Step 2.1) — COMPLETE

**`worker/package.json`**:
- Dependencies: `@cloudflare/agents` (^0.0.16), `hono` (^4.0.0), `zod` (^3.23.0)
- DevDeps: `@cloudflare/workers-types`, `typescript` (^5.5.0), `vitest`, `wrangler`
- Scripts: `dev`, `deploy`, `type-check` (`tsc --noEmit`), `test`

**`worker/wrangler.toml`**:
- Entry: `src/index.ts`
- `nodejs_compat` flag enabled
- Durable Objects: `SESSION_AGENT` (SessionAgent), `EVENT_BUS` (EventBus)
- **Migration uses `new_sqlite_classes`** (NOT `new_classes`) — required for Agent-based DOs
- D1 binding: `DB` → `inspect-db` (database_id needs to be filled after `wrangler d1 create`)
- R2 binding: `ARTIFACTS` → `inspect-artifacts`
- Vars: `MODAL_API_URL`, `GITHUB_CLIENT_ID`
- Secrets (via CLI): `GITHUB_CLIENT_SECRET`, `ANTHROPIC_API_KEY`

**`worker/tsconfig.json`**:
- Target ES2022, module ES2022, moduleResolution bundler
- Strict mode, noEmit, skipLibCheck
- Path alias: `@shared/*` → `../shared/*`
- Includes: `src/**/*.ts`, `../shared/**/*.ts`

#### SessionAgent Durable Object (Step 2.2) — COMPLETE

**`worker/src/env.ts`** — Shared `Env` interface with all wrangler.toml bindings.

**`worker/src/durable-objects/session-agent.ts`** (~780 lines):

`SessionAgent extends Agent<Env, SessionState>` from `@cloudflare/agents`.

**Key types:**
- `SessionState` — sessionId, repo, author, status, urls, workerOrigin, timestamps, lastPersistedAt
- `ConnState` — per-WebSocket connection author + joinedAt
- `ClientMessage` — discriminated union: `prompt | ping | get_history | get_state`
- `ServerMessage` — discriminated union: `message | message_batch | status | urls | presence | state | error | pong`
- `MessageRow` — SQLite row shape (id, role, content, author, created_at)

**SQLite schema (DO-internal):**
```sql
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('user','agent','system')),
  content TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_created ON messages(created_at);
```

**HTTP routes (via `onRequest`):**
- `POST /init` — initialize session (sets state, stores system msg, spawns Modal, schedules D1 alarm)
- `POST /callback` — receive Modal results (chunk, complete, urls, error payloads)
- `GET /state` — REST state query
- `GET /messages?limit=N` — REST message history
- `POST /terminate` — terminate session, force D1 persist

**WebSocket protocol:**
- `onConnect` — extracts `?author=<name>`, sets ConnState, sends state snapshot, broadcasts presence
- `onMessage` — dispatches prompt/ping/get_history/get_state
- `onClose` — broadcasts updated presence

**Modal integration:**
- `spawnOnModal()` — POST to `${MODAL_API_URL}/sessions/spawn` with session_id, repo, callback_url
- `sendToModal()` — POST to `${MODAL_API_URL}/sessions/:id/prompt` with content, author, callback_url
- Both fire-and-forget via `this.ctx.waitUntil()`
- Modal POSTs results back to `/callback`

**D1 persistence:**
- `alarm()` — runs every 30s, calls `persistToD1()`, re-schedules if active
- Upserts session row, batch-inserts new messages since `lastPersistedAt`
- Best-effort: console.error on failure, DO SQLite is source of truth
- Forced persist on terminate

**Multiplayer:**
- Each connection has `ConnState` with author name
- Presence computed from `this.getConnections<ConnState>()`
- Presence broadcast on connect/disconnect

**Key API details for `@cloudflare/agents`:**
- `this.sql` is a **tagged template** (NOT `.exec()`) — returns `T[]` directly
- `this.state` may be `undefined` before init — use `requireState()` helper or null guards
- `Connection<T>` from `partyserver` — has `.state`, `.setState()`, `.send()`, `.close()`
- `ConnectionContext` from `partyserver` — has `.request` (the upgrade request)
- State spread `{...this.state}` produces optional properties — use `as SessionState` after null guard

**`worker/src/durable-objects/event-bus.ts`** — minimal Agent stub (501 response), enough for wrangler.

**`worker/src/index.ts`** — re-exports `SessionAgent` and `EventBus` (required by wrangler), plus stub fetch handler.

All TypeScript files pass `tsc --noEmit` with zero errors.

---

### Shared Types

**`shared/types.ts`:**
```typescript
interface Session { id, repo, author, status: "spawning"|"ready"|"working"|"idle"|"failed"|"terminated", createdAt, updatedAt }
interface Prompt { id, sessionId, author, content, createdAt }
interface Message { id, sessionId, role: "user"|"agent"|"system", author, content, createdAt }
interface SessionUrls { opencode, vscode, vnc, terminal, devServer }
interface User { id, githubUsername, avatarUrl, accessToken }
```

**`shared/constants.ts`:**
```typescript
PORTS = { OPENCODE: 8080, VSCODE: 8081, VNC: 5900, WEBSOCKIFY: 6080, DEV_SERVER: 3000, TERMINAL: 7681 }
SESSION_STATUS = { SPAWNING, READY, WORKING, IDLE, FAILED, TERMINATED }
SNAPSHOT_INTERVAL_MINUTES = 30
SESSION_TIMEOUT_SECONDS = 3600
WEBSOCKET_RECONNECT_DELAY_MS = 1000
```

---

## What Remains (placeholder files exist but need implementation)

### Phase 2 (remaining):
1. **EventBus DO** — Full implementation with pub/sub, presence, rate limiting (`worker/src/durable-objects/event-bus.ts`)
2. **API Routes** — Hono router wiring in `worker/src/index.ts`:
   - `worker/src/routes/session.ts` — CRUD for sessions
   - `worker/src/routes/prompt.ts` — prompt submission + WebSocket upgrade
   - `worker/src/routes/auth.ts` — GitHub OAuth flow
3. **Library modules:**
   - `worker/src/lib/github.ts` — OAuth token exchange, PR creation with user tokens
   - `worker/src/lib/modal.ts` — HTTP client to Modal backend
   - `worker/src/lib/opencode.ts` — OpenCode SDK integration
4. **D1 schema migration** — Create the D1 tables (sessions, messages, users)
5. **D1/R2 resource creation** — Run `wrangler d1 create inspect-db` and `wrangler r2 bucket create inspect-artifacts`, fill in IDs

### Phase 3: Frontend (all placeholder files)
- Next.js app setup, Tailwind, React Query
- WebSocket hook, session hooks, API client
- SessionView with 2x2 grid (ChatPanel, VSCodeFrame, VNCFrame, TerminalFrame)
- Dashboard, session detail, stats pages

### Phase 4: Slack Bot (all placeholder files)
- Slack Bolt app, event handlers, repository classifier, Block Kit messages

### Phase 5: Chrome Extension (all placeholder files)
- Manifest V3, sidebar UI, DOM capture, background service worker

---

## Key Technical Decisions & Gotchas

1. **`@cloudflare/agents` v0.0.16** — Agent extends Server (from partyserver) extends DurableObject. Connection/ConnectionContext types come from `partyserver` package.

2. **`this.sql` is a tagged template**, NOT SqlStorage. Use `this.sql\`SELECT...\`` not `this.sql.exec(...)`. Returns `T[]` directly, no `.toArray()`.

3. **`this.state` can be undefined** before `handleInit` is called. Use null guards (`this.state?.sessionId`) or the `requireState()` helper. Spreading undefined state (`{...this.state}`) produces optional properties — cast with `as SessionState` after guarding.

4. **Migration key must be `new_sqlite_classes`** for Agent-based DOs, not `new_classes`. This is because Agent uses SQLite storage internally.

5. **Modal callback pattern** — The DO gives Modal a `callback_url` when spawning/prompting. Modal POSTs chunks/completion/errors back to this URL. The main worker router must proxy `/sessions/:id/callback` to the DO's `/callback` endpoint.

6. **Worker origin** — The `workerOrigin` is passed in the `/init` request body so the DO can construct callback URLs. This avoids hardcoding the worker's public domain.

7. **Package name** — The correct npm package is `@opencode-ai/sdk` (not `@opencode-ai/opencode`). The Python package is `opencode-server`.

8. **Modal images use relative imports** — `from .base import base_image` (not `from modal_images.base`).

9. **tsconfig** — `forceConsistentCasingInFileNames` (not `forceConsistentCasingInImports`).

---

## File Tree (implemented files only, excluding placeholders)

```
omniscient/
├── CLAUDE.md                          # Architecture & principles reference
├── IMPLEMENTATION.md                  # Step-by-step build guide
├── CHECKLIST.md                       # Progress tracking
├── SESSION_HANDOFF.md                 # This file
├── .gitignore
├── README.md
├── shared/
│   ├── types.ts                       # Session, Message, Prompt, SessionUrls, User
│   └── constants.ts                   # PORTS, SESSION_STATUS, timeouts
├── modal/
│   ├── __init__.py
│   ├── requirements.txt
│   ├── images/
│   │   ├── __init__.py
│   │   ├── base.py                    # 7-layer base image + verification
│   │   ├── webapp.py                  # Web app image (yarn, pnpm, Playwright)
│   │   └── core.py                    # Core lib image (pytest, ruff, mypy)
│   ├── snapshot.py                    # Cron snapshot builder
│   ├── sandbox.py                     # Sandbox lifecycle (services, ports)
│   ├── session.py                     # Session orchestration (spawn, restore, terminate)
│   └── proxy.py                       # Tunnel management (Modal forward)
└── worker/
    ├── package.json
    ├── package-lock.json
    ├── tsconfig.json
    ├── wrangler.toml
    └── src/
        ├── env.ts                     # Env interface (all bindings)
        ├── index.ts                   # Entry point + DO re-exports
        └── durable-objects/
            ├── session-agent.ts       # Full SessionAgent (~780 lines)
            └── event-bus.ts           # Minimal Agent stub
```

---

## Suggested Next Steps

1. **Step 2.3: EventBus DO** — Implement full pub/sub with presence tracking
2. **Step 2.4: API Routes** — Wire up Hono router in index.ts with session/prompt/auth routes
3. **Step 2.5: GitHub integration** — OAuth flow, PR creation with user tokens
4. **Step 2.6: Modal client** — HTTP client wrapper for worker → Modal communication
5. **D1 schema** — Create migration SQL for sessions, messages, users tables
6. **Deploy infra** — `wrangler d1 create`, `wrangler r2 bucket create`, fill in IDs
