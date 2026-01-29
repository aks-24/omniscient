# CLAUDE.md - Coding Agent Development Guide

## Project Overview

We're building "Inspect" - a background coding agent similar to Ramp's internal tool. This system allows engineers to spin up sandboxed development environments where an AI agent (OpenCode) can write, test, and verify code autonomously.

**Core Goals:**
- ⚡ Fast session spawning (< 10 seconds)
- 🔄 Real-time multiplayer collaboration
- 🎯 Multiple client interfaces (Web, Slack, Chrome extension)
- 🔒 Sandboxed execution with full dev environment
- 📊 Visual verification with VNC/screenshots

## Architecture Stack

### Infrastructure
- **Modal**: Sandboxed execution environments (Python)
- **Cloudflare Workers**: API layer with Durable Objects
- **Cloudflare D1**: Metadata storage
- **Cloudflare R2**: Artifact storage

### Agent & Tools
- **OpenCode**: The coding agent server (@opencode-ai/sdk)
- **code-server**: Web-based VS Code
- **VNC Stack**: Xvfb + Fluxbox + x11vnc + websockify for visual verification
- **ttyd**: Web-based terminal

### Frontend
- **React + TypeScript**: Main UI
- **Next.js**: Framework
- **React Query**: Data fetching & caching
- **Tailwind CSS**: Styling
- **WebSockets**: Real-time updates

### Integration
- **GitHub API**: Repository access, PR creation
- **Slack API**: Bot interface
- **Anthropic API**: Claude for classification & assistance

## Critical Principles

### DO ✅

1. **Prioritize Speed**
   - Pre-build images every 30 minutes
   - Use filesystem snapshots
   - Warm sandbox pools for high-traffic repos
   - Start syncing when user begins typing

2. **Enable Multiplayer**
   - Every prompt must have an author
   - Synchronize state across all clients
   - Use WebSockets for real-time updates
   - Allow concurrent editing

3. **Make It Observable**
   - Log every agent action
   - Stream tokens in real-time
   - Show clear status updates (working/idle/failed)
   - Track metrics (sessions, PRs merged, success rate)

4. **Sandbox Everything**
   - Each session gets isolated environment
   - No session should affect another
   - Use Modal's snapshot/restore for state

5. **Use User GitHub Tokens**
   - PRs must be created with user's token
   - Prevents self-approval of code
   - Proper attribution in git commits

6. **Design for Multiple Clients**
   - API should be client-agnostic
   - State synchronized via Durable Objects
   - Any client can read/write session state

### DON'T ❌

1. **Don't Use App Tokens for PRs**
   - Never create PRs as the GitHub App
   - This would allow self-approval of code
   - Always use the user's personal token

2. **Don't Couple to One Client**
   - API should not assume web-only usage
   - Don't put Slack logic in core API
   - Keep client concerns in client code

3. **Don't Block on Long Operations**
   - Git sync shouldn't block file reads
   - Only block file writes until sync complete
   - Use queues for long-running tasks

4. **Don't Sacrifice Speed for Features**
   - Session spawn time is critical
   - Every second matters for adoption
   - Profile and optimize hot paths

5. **Don't Store Secrets in Code**
   - Use environment variables
   - Never commit tokens or API keys
   - Use Cloudflare secrets for workers

6. **Don't Ignore Errors**
   - Every Modal function can fail
   - Network calls can timeout
   - Always handle edge cases gracefully

7. **Don't Use Generic Status Messages**
   - Be specific: "Installing dependencies" not "Working"
   - Show progress where possible
   - Let users know what's happening

## File Structure

```
inspect/
├── modal/                      # Modal backend (Python)
│   ├── images/                 # Image definitions
│   │   ├── base.py            # Base image with dev tools
│   │   ├── webapp.py          # Web app specific setup
│   │   └── core.py            # Core library setup
│   ├── sandbox.py             # Sandbox lifecycle management
│   ├── session.py             # Session orchestration
│   ├── snapshot.py            # Image building & snapshotting
│   └── proxy.py               # Tunnel management
│
├── worker/                     # Cloudflare Worker (TypeScript)
│   ├── src/
│   │   ├── index.ts           # Main worker entry
│   │   ├── durable-objects/
│   │   │   ├── session-agent.ts    # Per-session state
│   │   │   └── event-bus.ts        # Real-time pub/sub
│   │   ├── routes/
│   │   │   ├── session.ts          # Session CRUD
│   │   │   ├── prompt.ts           # Prompt submission
│   │   │   └── auth.ts             # GitHub OAuth
│   │   └── lib/
│   │       ├── modal.ts            # Modal API client
│   │       ├── github.ts           # GitHub API client
│   │       └── opencode.ts         # OpenCode client
│   └── wrangler.toml          # Cloudflare config
│
├── frontend/                   # React frontend (TypeScript)
│   ├── src/
│   │   ├── components/
│   │   │   ├── SessionView.tsx     # Main session UI
│   │   │   ├── ChatPanel.tsx       # Chat interface
│   │   │   ├── VSCodeFrame.tsx     # VS Code embed
│   │   │   ├── VNCFrame.tsx        # VNC preview
│   │   │   └── TerminalFrame.tsx   # Terminal embed
│   │   ├── hooks/
│   │   │   ├── useWebSocket.ts     # Real-time connection
│   │   │   ├── useSession.ts       # Session state
│   │   │   └── usePrompt.ts        # Prompt submission
│   │   ├── lib/
│   │   │   └── api.ts              # API client
│   │   └── pages/
│   │       ├── index.tsx           # Home/dashboard
│   │       ├── session/[id].tsx    # Session detail
│   │       └── stats.tsx           # Usage statistics
│   └── package.json
│
├── slack-bot/                  # Slack integration (Python)
│   ├── bot.py                 # Main bot logic
│   ├── classifier.py          # Repository classifier
│   └── handlers.py            # Event handlers
│
├── chrome-extension/          # Chrome extension (TypeScript)
│   ├── src/
│   │   ├── sidebar.tsx        # Sidebar UI
│   │   ├── dom-capture.ts     # DOM tree extraction
│   │   └── background.ts      # Service worker
│   └── manifest.json
│
└── shared/                    # Shared types & utilities
    ├── types.ts               # TypeScript types
    └── constants.ts           # Shared constants
```

## Implementation Phases

### Phase 1: Core Infrastructure (Week 1)
**Goal**: Get basic sandbox working with OpenCode

**Tasks**:
1. Set up Modal account and create base image
2. Implement snapshot builder (runs every 30 min)
3. Create session spawner function
4. Set up OpenCode server in sandbox
5. Test basic code execution

**Success Criteria**:
- Can spawn sandbox in < 15 seconds
- OpenCode can read/write files
- Changes persist across snapshots

**Files to Create**:
- `modal/images/base.py`
- `modal/snapshot.py`
- `modal/sandbox.py`
- `modal/session.py`

### Phase 2: API Layer (Week 2)
**Goal**: Build Cloudflare Worker API with real-time updates

**Tasks**:
1. Create Cloudflare Worker project
2. Implement SessionAgent Durable Object
3. Implement EventBus for real-time updates
4. Add GitHub OAuth flow
5. Create REST endpoints for session CRUD
6. Set up WebSocket streaming

**Success Criteria**:
- Can create/list/delete sessions
- Real-time updates work across clients
- Multiple users can work in same session
- GitHub auth creates PRs with user token

**Files to Create**:
- `worker/src/index.ts`
- `worker/src/durable-objects/session-agent.ts`
- `worker/src/durable-objects/event-bus.ts`
- `worker/src/routes/*.ts`

### Phase 3: Web Frontend (Week 2-3)
**Goal**: Build React UI with embedded tools

**Tasks**:
1. Create Next.js app with TypeScript
2. Implement SessionView with 4 panels
3. Add WebSocket connection hook
4. Embed VS Code iframe
5. Embed VNC iframe
6. Embed Terminal iframe
7. Build chat interface
8. Add statistics dashboard

**Success Criteria**:
- Can view session in browser
- All 4 panels work simultaneously
- Real-time updates appear instantly
- Can send prompts and see responses

**Files to Create**:
- `frontend/src/components/*.tsx`
- `frontend/src/hooks/*.ts`
- `frontend/src/pages/*.tsx`

### Phase 4: Slack Bot (Week 3)
**Goal**: Enable Slack interface with smart classification

**Tasks**:
1. Create Slack app and get credentials
2. Implement bot event handlers
3. Build repository classifier using Claude
4. Add rich message formatting with Block Kit
5. Handle thread context
6. Add status updates

**Success Criteria**:
- Can trigger sessions from Slack
- Classifier picks correct repo 90%+ of time
- Status updates appear in thread
- Links back to web UI work

**Files to Create**:
- `slack-bot/bot.py`
- `slack-bot/classifier.py`
- `slack-bot/handlers.py`

### Phase 5: Chrome Extension (Week 4)
**Goal**: Visual editing for React apps

**Tasks**:
1. Create extension manifest
2. Build sidebar UI
3. Implement DOM tree capture
4. Connect to API
5. Set up managed distribution

**Success Criteria**:
- Can select elements visually
- DOM tree sent instead of screenshots
- Sessions created from extension
- Auto-installs for team via MDM

**Files to Create**:
- `chrome-extension/src/sidebar.tsx`
- `chrome-extension/src/dom-capture.ts`
- `chrome-extension/manifest.json`

## Code Style & Conventions

### TypeScript
- Use `async/await` over promises
- Prefer `interface` over `type` for objects
- Use strict mode (`"strict": true`)
- Destructure function parameters
- Use optional chaining (`?.`) liberally

```typescript
// Good
interface SessionConfig {
  repo: string;
  author: string;
  timeout?: number;
}

async function createSession({ repo, author, timeout = 3600 }: SessionConfig) {
  const session = await api.sessions.create({ repo, author });
  return session;
}

// Bad
function createSession(repo: string, author: string, timeout: number) {
  return api.sessions.create({ repo, author }).then(s => s);
}
```

### Python
- Use type hints everywhere
- Use `async def` for I/O operations
- Prefer f-strings over `.format()`
- Use dataclasses for structured data

```python
# Good
from dataclasses import dataclass
from typing import Optional

@dataclass
class SessionConfig:
    repo: str
    author: str
    timeout: int = 3600

async def create_session(config: SessionConfig) -> Session:
    session = await api.create_session(config)
    return session

# Bad
def create_session(repo, author, timeout=3600):
    return api.create_session(repo, author, timeout)
```

### React
- Use functional components only
- Use TypeScript for all props
- Prefer composition over prop drilling
- Use React Query for server state

```tsx
// Good
interface ChatPanelProps {
  sessionId: string;
  onSend: (message: string) => void;
}

export function ChatPanel({ sessionId, onSend }: ChatPanelProps) {
  const { messages } = useMessages(sessionId);
  return <div>{/* ... */}</div>;
}

// Bad
export function ChatPanel(props) {
  return <div>{/* ... */}</div>;
}
```

## Testing Strategy

### Unit Tests
- Test pure functions thoroughly
- Mock external dependencies (Modal, GitHub)
- Use pytest for Python, Jest for TypeScript

### Integration Tests
- Test API endpoints end-to-end
- Test WebSocket connections
- Test GitHub OAuth flow

### E2E Tests
- Test full session lifecycle
- Test multiplayer scenarios
- Test Slack bot interactions

### Performance Tests
- Measure session spawn time
- Measure time-to-first-token
- Measure WebSocket latency

## Common Pitfalls to Avoid

### 1. Modal Function Timeouts
**Problem**: Modal functions have max timeout (default 5 min)
**Solution**: Set appropriate timeout in decorator

```python
@app.function(timeout=3600)  # 1 hour
def long_running_session():
    pass
```

### 2. Durable Object State Loss
**Problem**: Durable Objects can be evicted
**Solution**: Persist critical state to D1/R2

```typescript
// Save to D1 after important updates
await env.DB.prepare(
  'INSERT INTO sessions (id, state) VALUES (?, ?)'
).bind(sessionId, JSON.stringify(state)).run();
```

### 3. WebSocket Disconnections
**Problem**: WebSockets disconnect randomly
**Solution**: Implement reconnection logic

```typescript
const connect = () => {
  const ws = new WebSocket(url);
  ws.onclose = () => {
    setTimeout(connect, 1000); // Reconnect after 1s
  };
};
```

### 4. Git Conflicts During Sync
**Problem**: Local changes conflict with remote
**Solution**: Always reset hard to remote

```python
# Force sync to remote state
subprocess.run(['git', 'fetch', 'origin'])
subprocess.run(['git', 'reset', '--hard', 'origin/main'])
```

### 5. Missing GitHub Permissions
**Problem**: User token lacks required scopes
**Solution**: Request correct OAuth scopes upfront

```typescript
// Request all needed scopes
const scopes = ['repo', 'write:org', 'read:user'];
const authUrl = `https://github.com/login/oauth/authorize?client_id=${clientId}&scope=${scopes.join(' ')}`;
```

### 6. VNC Performance Issues
**Problem**: VNC streaming is slow/laggy
**Solution**: Use frame rate limiting and compression

```bash
x11vnc -display :99 -forever -shared -rfbport 5900 \
  -ncache 10 -ncache_cr \  # Enable caching
  -wait 20 \               # Frame rate limit
  -defer 20                # Defer updates
```

## Environment Variables

### Modal Backend
```bash
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n..."
MODAL_TOKEN_ID="your-token"
MODAL_TOKEN_SECRET="your-secret"
```

### Cloudflare Worker
```bash
# Set in wrangler.toml or via dashboard
MODAL_API_URL="https://your-modal-backend.modal.run"
GITHUB_CLIENT_ID="your-client-id"
GITHUB_CLIENT_SECRET="your-secret"
ANTHROPIC_API_KEY="sk-ant-..."
```

### Slack Bot
```bash
SLACK_BOT_TOKEN="xoxb-..."
SLACK_SIGNING_SECRET="your-secret"
API_BASE_URL="https://your-worker.workers.dev"
```

## Metrics to Track

### Speed Metrics
- Session spawn time (target: < 10s)
- Time to first token (target: < 5s)
- Git sync time (target: < 2s)
- WebSocket latency (target: < 100ms)

### Usage Metrics
- Total sessions created
- Active sessions (last 5 min)
- PRs created by agent
- PRs merged (success rate)
- Sessions per user

### Quality Metrics
- Average session duration
- Prompts per session
- Failed sessions / error rate
- User satisfaction (thumbs up/down)

## Debugging Tips

### Modal Sandbox Issues
```python
# Add verbose logging
import logging
logging.basicConfig(level=logging.DEBUG)

# Check Modal logs
modal app logs --tail

# SSH into running sandbox for debugging
# (not available in Modal, use volume mounts instead)
```

### Cloudflare Worker Issues
```bash
# Tail Worker logs
wrangler tail

# Test Durable Object locally
wrangler dev

# Check D1 database
wrangler d1 execute DB --command "SELECT * FROM sessions"
```

### OpenCode Issues
```bash
# Check OpenCode logs
opencode logs --session-id <id>

# Restart OpenCode server
pkill opencode && opencode serve
```

## Security Considerations

1. **Never expose Modal internal URLs**
   - Use authentication proxy
   - Validate all incoming requests

2. **Validate user GitHub tokens**
   - Check token scopes before use
   - Handle expired tokens gracefully

3. **Sanitize user input**
   - Never execute raw user input as shell commands
   - Use OpenCode's safe execution model

4. **Isolate sandboxes**
   - Each session in separate container
   - No shared state between sessions

5. **Rate limit API calls**
   - Prevent abuse of session creation
   - Limit concurrent sessions per user

## Getting Help

### Documentation
- Modal: https://modal.com/docs
- OpenCode: https://github.com/opencode-ai/opencode
- Cloudflare Workers: https://developers.cloudflare.com/workers/
- Slack API: https://api.slack.com/

### Common Issues
- Check GitHub issues for known bugs
- Search Modal community Slack
- Ask in OpenCode Discord

## Success Criteria

The project is successful when:

1. ✅ Can spawn session in < 10 seconds
2. ✅ Multiple users can collaborate in real-time
3. ✅ Works seamlessly in Web, Slack, and Chrome
4. ✅ Creates PRs with proper attribution
5. ✅ 30%+ of PRs are written by agent (like Ramp)
6. ✅ Engineers prefer it over local development

---

**Remember**: Speed is critical. Every optimization matters. Users will abandon the tool if it feels slower than local development.

**Start simple**: Build the core loop (prompt → agent → PR) first, then add features.

**Measure everything**: You can't improve what you don't measure.

Good luck

