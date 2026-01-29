# Step-by-Step Implementation Guide

This guide walks you through building Inspect using Claude Code. Follow these steps in order.

## Prerequisites Setup

Before starting with Claude Code, set up your accounts:

1. **Modal Account**
   ```bash
   pip install modal
   modal setup
   # Follow prompts to authenticate
   ```

2. **Cloudflare Account**
   ```bash
   npm install -g wrangler
   wrangler login
   # Follow prompts to authenticate
   ```

3. **GitHub App**
   - Go to GitHub Settings → Developer Settings → GitHub Apps
   - Create new app with permissions: `repo`, `write:org`, `read:user`
   - Generate private key and save it
   - Note the App ID and Client ID

4. **Anthropic API Key**
   - Go to console.anthropic.com
   - Generate API key for Claude

## Phase 1: Modal Backend (Day 1-2)

### Step 1.1: Initialize Project Structure

**Prompt for Claude Code:**
```
Create the initial project structure for Inspect based on CLAUDE.md.

Create these directories:
- modal/ (Python backend)
- worker/ (TypeScript API)
- frontend/ (React app)
- slack-bot/ (Python bot)
- chrome-extension/ (TypeScript extension)
- shared/ (shared types)

Add proper .gitignore files for Python and Node.js.
Add README.md with project overview.
```

### Step 1.2: Create Modal Base Image

**Prompt for Claude Code:**
```
Implement the Modal base image in modal/images/base.py following CLAUDE.md.

The image should:
1. Use debian_slim as base
2. Install: git, curl, build-essential, nodejs, npm
3. Install: xvfb, x11vnc, fluxbox, websockify, chromium, ttyd
4. Install Python packages: opencode-server
5. Install global npm packages: @opencode-ai/sdk

Also create requirements.txt for the modal directory.
```

**Verify:**
```bash
cd modal
modal app deploy images/base.py
modal app logs --tail
```

### Step 1.3: Create Snapshot Builder

**Prompt for Claude Code:**
```
Implement the snapshot builder in modal/snapshot.py.

Requirements:
1. Runs every 30 minutes (Modal Cron)
2. Clones repository using GitHub App token
3. Installs dependencies (npm install, pip install)
4. Runs build commands (npm run build)
5. Saves filesystem snapshot
6. Returns snapshot metadata (commit hash, timestamp)

Add proper error handling and logging.
```

**Test:**
```bash
modal run modal/snapshot.py::build_snapshot --repo "your-test-repo"
```

### Step 1.4: Create Session Manager

**Prompt for Claude Code:**
```
Implement session management in modal/session.py.

Features needed:
1. spawn_session() - Creates new sandbox from snapshot
2. restore_session() - Restores from saved state
3. terminate_session() - Cleans up sandbox
4. sync_repository() - Syncs latest changes (last 30 min only)

Each session should start:
- OpenCode server on port 8080
- VS Code server on port 8081
- VNC stack on port 5900
- Dev server on port 3000

Return tunnel URLs for all services.
```

**Test:**
```bash
modal run modal/session.py::spawn_session --repo "test-repo" --session-id "test-123"
```

### Step 1.5: Add Proxy Management

**Prompt for Claude Code:**
```
Create proxy management in modal/proxy.py.

Implement:
1. create_tunnel() - Creates Modal tunnel for port
2. auth_proxy() - Adds authentication to tunnel
3. manage_tunnels() - Tracks all active tunnels
4. cleanup_tunnels() - Closes tunnels on session end

Use Modal's tunnel feature for exposing sandbox services.
```

## Phase 2: API Layer (Day 3-4)

### Step 2.1: Initialize Cloudflare Worker

**Prompt for Claude Code:**
```
Set up Cloudflare Worker project in worker/.

1. Create package.json with dependencies:
   - @cloudflare/workers-types
   - @cloudflare/agents-sdk
   - hono (for routing)
   
2. Create wrangler.toml with:
   - Durable Object bindings (SESSION_AGENT, EVENT_BUS)
   - D1 database binding (DB)
   - R2 bucket binding (ARTIFACTS)
   - Environment variables (MODAL_API_URL, GITHUB_CLIENT_ID, etc.)
   
3. Create tsconfig.json for TypeScript
```

**Initialize:**
```bash
cd worker
npm install
wrangler d1 create inspect-db
wrangler r2 bucket create inspect-artifacts
```

### Step 2.2: Implement SessionAgent Durable Object

**Prompt for Claude Code:**
```
Create worker/src/durable-objects/session-agent.ts following CLAUDE.md.

The SessionAgent should:
1. Store session messages in SQLite
2. Track session state (idle, working, failed)
3. Handle WebSocket connections for real-time updates
4. Queue prompts to Modal backend
5. Support multiple authors (multiplayer)
6. Persist state to D1 periodically

Include proper TypeScript types.
```

### Step 2.3: Implement EventBus Durable Object

**Prompt for Claude Code:**
```
Create worker/src/durable-objects/event-bus.ts.

The EventBus should:
1. Accept WebSocket connections from multiple clients
2. Broadcast events to all connected sessions
3. Handle presence (who's viewing/editing)
4. Rate limit messages
5. Clean up disconnected clients

This enables real-time multiplayer.
```

### Step 2.4: Create API Routes

**Prompt for Claude Code:**
```
Implement REST API routes in worker/src/routes/:

1. session.ts:
   - POST /sessions - Create new session
   - GET /sessions - List user's sessions
   - GET /sessions/:id - Get session details
   - DELETE /sessions/:id - Terminate session

2. prompt.ts:
   - POST /sessions/:id/prompt - Submit prompt
   - GET /sessions/:id/stream - WebSocket endpoint

3. auth.ts:
   - GET /auth/github - Start OAuth flow
   - GET /auth/callback - Handle OAuth callback
   - GET /auth/user - Get current user

Use Hono for routing. Add proper error handling.
```

### Step 2.5: Add GitHub Integration

**Prompt for Claude Code:**
```
Create worker/src/lib/github.ts.

Implement:
1. exchangeCodeForToken() - OAuth token exchange
2. createPullRequest() - Create PR with user's token
3. getRepositories() - List accessible repos
4. webhookHandler() - Handle PR events

Never use app token for PRs - always use user token.
```

**Test:**
```bash
wrangler dev
# Test endpoints with curl or Postman
```

## Phase 3: Frontend (Day 5-7)

### Step 3.1: Initialize Next.js App

**Prompt for Claude Code:**
```
Create Next.js app in frontend/ following CLAUDE.md.

1. npx create-next-app@latest frontend --typescript --tailwind --app
2. Install dependencies:
   - @tanstack/react-query
   - react-use-websocket
   - zustand (for state)
   
3. Set up folder structure:
   - src/components/
   - src/hooks/
   - src/lib/
   - src/pages/
   
4. Configure tailwind.config.js with custom theme
```

### Step 3.2: Create WebSocket Hook

**Prompt for Claude Code:**
```
Implement frontend/src/hooks/useWebSocket.ts.

The hook should:
1. Connect to EventBus WebSocket
2. Handle reconnection automatically
3. Parse incoming messages
4. Maintain message history
5. Expose sendMessage function
6. Show connection status

Use react-use-websocket library.
```

### Step 3.3: Build SessionView Component

**Prompt for Claude Code:**
```
Create frontend/src/components/SessionView.tsx.

Layout: 2x2 grid
- Top-left: Chat panel (messages + input)
- Bottom-left: Terminal iframe
- Top-right: VS Code iframe  
- Bottom-right: VNC iframe

Features:
- Real-time message updates via WebSocket
- Resizable panels (use react-resizable-panels)
- Loading states for iframes
- Error boundaries
- Responsive design

Use Tailwind for styling.
```

### Step 3.4: Create Individual Panel Components

**Prompt for Claude Code:**
```
Create these components in frontend/src/components/:

1. ChatPanel.tsx:
   - Display messages with author attribution
   - Input field for new prompts
   - Auto-scroll to newest messages
   - Support markdown rendering
   - Show "typing" indicators

2. VSCodeFrame.tsx:
   - Embed iframe pointing to /vscode/:sessionId
   - Handle iframe load errors
   - Add fullscreen toggle

3. VNCFrame.tsx:
   - Embed iframe pointing to /vnc/:sessionId
   - Add controls (refresh, screenshot)
   - Handle connection errors

4. TerminalFrame.tsx:
   - Embed iframe pointing to /terminal/:sessionId
   - Add clear button
   - Handle connection issues

Include proper TypeScript types for all props.
```

### Step 3.5: Add Statistics Dashboard

**Prompt for Claude Code:**
```
Create frontend/src/pages/stats.tsx.

Display:
1. Total sessions created (all time)
2. Active sessions (last 5 min)
3. PRs created by agent
4. PRs merged (success rate %)
5. Sessions per user (top 10)
6. Chart of sessions over time (last 30 days)

Use recharts for visualizations.
Fetch data from /api/stats endpoint.
Auto-refresh every 30 seconds.
```

**Test:**
```bash
cd frontend
npm run dev
# Visit http://localhost:3000
```

## Phase 4: Slack Bot (Day 8-9)

### Step 4.1: Create Slack App

**Prompt for Claude Code:**
```
Set up Slack bot in slack-bot/.

1. Create requirements.txt:
   - slack-bolt
   - anthropic
   - requests
   
2. Create slack-bot/bot.py with:
   - Basic app setup (token, signing secret)
   - Event handlers (app_mention, message)
   - Error handling
   
3. Add Procfile for deployment:
   web: python bot.py
```

**Manual Steps:**
- Go to api.slack.com/apps
- Create new app
- Add bot scopes: `chat:write`, `channels:read`, `channels:history`
- Install to workspace
- Copy bot token and signing secret

### Step 4.2: Implement Repository Classifier

**Prompt for Claude Code:**
```
Create slack-bot/classifier.py following CLAUDE.md.

Use Anthropic's Claude to classify which repository the message is about.

Input:
- User's message
- Thread context (if in thread)
- Channel name
- List of available repositories

Output:
- Repository name or "unknown"

Use claude-sonnet-4-5-20250929 model.
Include example prompts in the classifier for common patterns.
```

### Step 4.3: Add Rich Message Formatting

**Prompt for Claude Code:**
```
Create slack-bot/handlers.py.

Implement message handlers that:
1. Send "🚀 Starting work" message when session begins
2. Update message with progress ("📝 Writing code", "✅ Running tests")
3. Post final message with PR link when complete
4. Use Block Kit for rich formatting
5. Add button to view session in web UI
6. Include repo and status in context blocks

Make messages visually appealing with emojis.
```

**Test:**
```bash
cd slack-bot
python bot.py
# Message the bot in Slack
```

## Phase 5: Chrome Extension (Day 10-11)

### Step 5.1: Create Extension Structure

**Prompt for Claude Code:**
```
Set up Chrome extension in chrome-extension/.

1. Create manifest.json (Manifest V3):
   - Name, version, description
   - Permissions: activeTab, storage
   - Background service worker
   - Sidebar API
   - Content script for DOM capture
   
2. Create package.json for TypeScript build
3. Add webpack config to bundle TypeScript
```

### Step 5.2: Build Sidebar UI

**Prompt for Claude Code:**
```
Create chrome-extension/src/sidebar.tsx.

The sidebar should:
1. Show chat interface (like web app)
2. Have "Select Element" button
3. Display selected element info
4. Allow sending prompts about selected element
5. Link to full session in web UI

Use React for UI.
Style with Tailwind (inline or shadcn components).
```

### Step 5.3: Implement DOM Capture

**Prompt for Claude Code:**
```
Create chrome-extension/src/dom-capture.ts.

When user clicks element:
1. Get full React fiber tree (if React app)
2. Extract component hierarchy
3. Get relevant props/state
4. Return as structured JSON (not screenshot!)
5. Include computed styles
6. Handle non-React apps gracefully

This saves tokens vs. sending images.
```

### Step 5.4: Set Up Managed Distribution

**Prompt for Claude Code:**
```
Create infrastructure for managed extension distribution:

1. Create update server (simple Express app):
   - Serves updates.xml
   - Serves .crx file
   - Handles version checks
   
2. Create deploy script:
   - Builds extension
   - Creates .crx file
   - Updates version in updates.xml
   - Uploads to S3 or similar

3. Document MDM setup:
   - ExtensionInstallForcelist policy
   - Points to your update server
```

**Deploy:**
```bash
cd chrome-extension
npm run build
npm run package  # Creates .crx
# Upload to your update server
```

## Testing & Validation

### End-to-End Test

**Prompt for Claude Code:**
```
Create a test script that validates the full flow:

1. Create session via API
2. Wait for sandbox to be ready
3. Submit prompt "Add a hello world component"
4. Wait for completion
5. Verify PR was created
6. Check that files were modified
7. Clean up session

Put this in tests/e2e.py (for Python) or tests/e2e.ts (for TypeScript).
Use pytest or Jest.
```

**Run:**
```bash
pytest tests/e2e.py -v
# or
npm test tests/e2e.ts
```

### Performance Test

**Prompt for Claude Code:**
```
Create tests/performance.py to measure:

1. Session spawn time (target: < 10s)
2. Time to first token (target: < 5s)
3. WebSocket latency (target: < 100ms)
4. Concurrent sessions (should handle 50+)

Generate report with results.
```

## Deployment

### Deploy Modal Backend

```bash
cd modal
modal deploy
# Note the deployment URL
```

### Deploy Cloudflare Worker

```bash
cd worker
wrangler publish
# Note the worker URL
```

### Deploy Frontend

```bash
cd frontend
npm run build
# Deploy to Vercel, Cloudflare Pages, or similar
```

### Deploy Slack Bot

```bash
cd slack-bot
# Deploy to Heroku, Railway, or similar
# Set environment variables
```

## Monitoring & Metrics

**Prompt for Claude Code:**
```
Add monitoring to the system:

1. Create /metrics endpoint in Worker
   - Total sessions
   - Active sessions
   - PRs created/merged
   - Error rate
   
2. Add logging to Modal
   - Session lifecycle events
   - Error tracking
   - Performance metrics
   
3. Create dashboard (Grafana or similar)
   - Real-time session count
   - Success rate over time
   - User adoption trends

Export metrics in Prometheus format.
```

## Common Issues & Solutions

### Issue: Session spawn is slow (> 15s)

**Debug:**
```bash
modal app logs --tail
# Look for slow steps in spawn process
```

**Fix:**
- Ensure snapshot is recent (< 30 min old)
- Check if npm install is running (should be in snapshot)
- Verify warmup pool is enabled

### Issue: WebSocket disconnects frequently

**Debug:**
```bash
wrangler tail
# Look for WebSocket errors
```

**Fix:**
- Implement reconnection logic in frontend
- Check Durable Object isn't exceeding CPU limits
- Verify WebSocket hibernation is configured

### Issue: PRs created as App, not user

**Debug:**
Check who created the PR on GitHub

**Fix:**
```typescript
// In worker/src/lib/github.ts
// MUST use user token, not app token
const token = await getUserToken(userId);  // ✅ Correct
const token = process.env.GITHUB_APP_TOKEN;  // ❌ Wrong
```

### Issue: Repository classifier is inaccurate

**Debug:**
Log classifier outputs and compare to expected

**Fix:**
- Add more example classifications
- Improve repository descriptions
- Use stronger model (opus instead of sonnet)

## Next Steps

Once the core system is working:

1. **Add more image definitions**
   - Android/iOS specific setup
   - Database-heavy apps (Postgres, Redis)
   - Python/Django apps

2. **Improve agent capabilities**
   - Multi-repo sessions
   - Agent can spawn child sessions
   - Visual regression testing

3. **Add more integrations**
   - Linear for issue tracking
   - Sentry for error monitoring
   - Datadog for observability

4. **Enhance UI/UX**
   - Code diff viewer
   - Video recordings of sessions
   - AI suggested follow-ups

## Success Metrics

Track these weekly:

- Sessions created
- PRs merged (target: 30%+ of all PRs)
- Average session duration
- User satisfaction (surveys)
- Time saved vs local dev

## Support

If you get stuck:

1. Check CLAUDE.md for guidelines
2. Read the implementation docs
3. Search GitHub issues for similar problems
4. Ask in Modal/OpenCode communities

---

**Pro Tips:**

- Start with one repo to validate the flow
- Test multiplayer early (it's harder than it seems)
- Optimize for speed from the start
- Get user feedback frequently

You've got this! 🚀
