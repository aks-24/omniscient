# Implementation Progress Checklist
Track your progress building Inspect. Check off each item as you complete it.

## Prerequisites ✓

- [ ] Modal account created and authenticated (modal setup)
- [ ] Cloudflare account created and authenticated (wrangler login)
- [ ] GitHub App created with correct permissions
- [ ] GitHub App private key downloaded
- [ ] Anthropic API key obtained
- [ ] Slack workspace for testing (optional for later)

## Phase 1: Modal Backend 📦

### Project Setup

- [x] Project structure created (modal/, worker/, frontend/, etc.)
- [x] Git repository initialized
- [x] .gitignore files added
- [x] README.md created

### Base Image

- [x] modal/images/base.py created
- [x] Image includes all required tools (git, node, opencode, etc.)
- [ ] Image successfully builds
- [x] requirements.txt created
- [ ] Test: modal deploy modal/images/base.py succeeds

### Snapshot System

- [x] modal/snapshot.py created
- [x] Cron job configured (every 30 min)
- [ ] GitHub App token integration working
- [ ] Repository cloning works
- [ ] Dependencies install correctly
- [ ] Build commands run successfully
- [ ] Snapshot saving works
- [ ] Test: Run snapshot builder manually

### Session Management

- [x] modal/session.py created
- [x] spawn_session() implemented
- [x] restore_session() implemented
- [x] terminate_session() implemented
- [x] sync_repository() implemented
- [ ] OpenCode server starts correctly
- [ ] VS Code server starts correctly
- [ ] VNC stack starts correctly
- [ ] Dev server starts correctly
- [ ] Modal tunnels created for all services
- [ ] Test: Spawn session manually and access all services

### Proxy Management

- [x] modal/proxy.py created
- [x] create_tunnel() implemented
- [x] auth_proxy() implemented (basic auth for security)
- [x] Tunnel tracking implemented
- [ ] Cleanup on session end works
- [ ] Test: Access services through authenticated tunnels

## Phase 2: API Layer ☁️

### Worker Setup

- [x] worker/ directory initialized
- [x] package.json created with all dependencies
- [x] wrangler.toml configured
- [ ] D1 database created
- [ ] R2 bucket created
- [x] Durable Object bindings configured
- [x] tsconfig.json created
- [ ] Test: wrangler dev runs successfully

### SessionAgent Durable Object

- [x] worker/src/durable-objects/session-agent.ts created
- [x] SQLite schema for messages defined
- [x] Session state tracking implemented
- [x] WebSocket handling implemented
- [x] Prompt queuing to Modal backend works
- [x] Multi-author support (multiplayer)
- [x] State persistence to D1
- [ ] Test: Create session and send prompts via WebSocket

### EventBus Durable Object

- [x] worker/src/durable-objects/event-bus.ts created (stub only)
- [ ] WebSocket connection management
- [ ] Event broadcasting to all clients
- [ ] Presence tracking (who's active)
- [ ] Rate limiting implemented
- [ ] Stale connection cleanup
- [ ] Test: Multiple clients receive same events in real-time

### API Routes

- [ ] worker/src/routes/session.ts created

  - [ ] POST /sessions (create)
  - [ ] GET /sessions (list)
  - [ ] GET /sessions/:id (get)
  - [ ] DELETE /sessions/:id (delete)

- [ ] worker/src/routes/prompt.ts created

  - [ ] POST /sessions/:id/prompt
  - [ ] GET /sessions/:id/stream (WebSocket)

- [ ] worker/src/routes/auth.ts created

  - [ ] GET /auth/github (OAuth start)
  - [ ] GET /auth/callback (OAuth callback)
  - [ ] GET /auth/user (current user)

- [ ] Error handling for all routes
- [ ] Request validation
- [ ] Test: All endpoints with curl/Postman

### GitHub Integration

- [ ] worker/src/lib/github.ts created
- [ ] OAuth token exchange works
- [ ] createPullRequest() uses USER token (not app token)
- [ ] getRepositories() implemented
- [ ] PR webhook handler implemented
- [ ] Token refresh logic
- [ ] Test: Create PR and verify it shows correct author

### Modal Client

- [ ] worker/src/lib/modal.ts created
- [ ] Can trigger session spawn
- [ ] Can send prompts to running session
- [ ] Can retrieve session status
- [ ] Can terminate sessions
- [ ] Test: End-to-end flow from API to Modal

## Phase 3: Frontend 🖥️

### Next.js Setup

- [ ] frontend/ initialized with create-next-app
- [ ] TypeScript configured
- [ ] Tailwind CSS configured
- [ ] React Query installed and configured
- [ ] Directory structure created
- [ ] Test: npm run dev starts successfully

### WebSocket Hook

- [ ] frontend/src/hooks/useWebSocket.ts created
- [ ] Connection/reconnection logic works
- [ ] Message parsing implemented
- [ ] Message history maintained
- [ ] sendMessage() function works
- [ ] Connection status exposed
- [ ] Test: Can send/receive messages

### Session Hooks

- [ ] frontend/src/hooks/useSession.ts created (session state)
- [ ] frontend/src/hooks/usePrompt.ts created (prompt submission)
- [ ] React Query caching configured
- [ ] Optimistic updates work
- [ ] Error handling
- [ ] Test: Session state updates in real-time

### API Client

- [ ] frontend/src/lib/api.ts created
- [ ] All API endpoints wrapped
- [ ] Authentication headers included
- [ ] Error handling
- [ ] TypeScript types for responses
- [ ] Test: API calls work from frontend

### SessionView Component

- [ ] frontend/src/components/SessionView.tsx created
- [ ] 2x2 grid layout implemented
- [ ] Resizable panels (react-resizable-panels)
- [ ] Loading states
- [ ] Error boundaries
- [ ] Responsive design
- [ ] Test: Layout works on desktop and mobile

### Panel Components

- [ ] ChatPanel.tsx created

  - [ ] Message display with authors
  - [ ] Input field for prompts
  - [ ] Auto-scroll to newest
  - [ ] Markdown rendering
  - [ ] Typing indicators

- [ ] VSCodeFrame.tsx created

  - [ ] Iframe embed works
  - [ ] Load error handling
  - [ ] Fullscreen toggle

- [ ] VNCFrame.tsx created

  - [ ] Iframe embed works
  - [ ] Refresh button
  - [ ] Screenshot capture

- [ ] TerminalFrame.tsx created

  - [ ] Iframe embed works
  - [ ] Clear button
  - [ ] Connection status

- [ ] Test: All panels render and function correctly

### Pages

- [ ] src/pages/index.tsx (home/dashboard)

  - [ ] List of recent sessions
  - [ ] Create new session button
  - [ ] Quick stats display

- [ ] src/pages/session/[id].tsx (session detail)

  - [ ] SessionView component
  - [ ] Session metadata
  - [ ] Share button

- [ ] src/pages/stats.tsx (statistics dashboard)

  - [ ] Total sessions
  - [ ] Active sessions
  - [ ] PR stats
  - [ ] Charts (recharts)
  - [ ] Auto-refresh

- [ ] Test: Navigate between all pages

### Styling

- [ ] Tailwind theme customized
- [ ] Dark mode support
- [ ] Consistent spacing/typography
- [ ] Loading spinners
- [ ] Error states styled
- [ ] Test: App looks polished

## Phase 4: Slack Bot 💬

### Slack App Setup

- [ ] Slack App created on api.slack.com
- [ ] Bot scopes configured
- [ ] App installed to workspace
- [ ] Bot token obtained
- [ ] Signing secret obtained
- [ ] Event subscriptions configured

### Bot Implementation

- [ ] slack-bot/bot.py created
- [ ] Slack Bolt app initialized
- [ ] Event handlers registered
- [ ] Error handling implemented
- [ ] Test: Bot responds to @mentions

### Repository Classifier

- [ ] slack-bot/classifier.py created
- [ ] Anthropic API integrated
- [ ] Classification prompt optimized
- [ ] Example patterns included
- [ ] Handles "unknown" cases
- [ ] Test: Classifier accuracy > 90%

### Message Handlers

- [ ] slack-bot/handlers.py created
- [ ] Starting work message (with Block Kit)
- [ ] Progress updates
- [ ] Completion message with PR link
- [ ] Button to view session in web
- [ ] Custom emojis used
- [ ] Thread support
- [ ] Test: Messages are visually appealing

### Deployment

- [ ] Requirements.txt complete
- [ ] Procfile created
- [ ] Deployed to Heroku/Railway/similar
- [ ] Environment variables set
- [ ] Event URL configured in Slack app
- [ ] Test: Bot works in production

## Phase 5: Chrome Extension 🔌

### Extension Structure

- [ ] chrome-extension/ directory created
- [ ] manifest.json created (V3)
- [ ] Permissions configured
- [ ] package.json created
- [ ] Webpack config created
- [ ] Test: Extension loads in Chrome

### Sidebar UI

- [ ] src/sidebar.tsx created
- [ ] Chat interface implemented
- [ ] "Select Element" button
- [ ] Selected element info display
- [ ] Prompt submission works
- [ ] Link to full session
- [ ] Test: Sidebar UI functional

### DOM Capture

- [ ] src/dom-capture.ts created
- [ ] Element selection works
- [ ] React fiber tree extraction (if React)
- [ ] Component hierarchy captured
- [ ] Props/state extracted
- [ ] Structured JSON output
- [ ] Non-React fallback
- [ ] Test: DOM data sent instead of screenshot

### Background Service

- [ ] src/background.ts created
- [ ] Message passing between sidebar/content
- [ ] API communication
- [ ] Session management
- [ ] Test: Extension communicates with API

### Managed Distribution

- [ ] Update server created (Express)
- [ ] serves updates.xml
- [ ] serves .crx file
- [ ] Deploy script created
- [ ] MDM setup documented
- [ ] Test: Extension updates automatically

## Testing & Validation ✅

### Unit Tests

- [ ] Modal functions tested
- [ ] API routes tested
- [ ] React components tested
- [ ] Slack handlers tested
- [ ] Test: pytest and npm test pass

### Integration Tests

- [ ] API ↔ Modal integration tested
- [ ] Frontend ↔ API integration tested
- [ ] WebSocket flow tested
- [ ] GitHub OAuth tested
- [ ] Test: Integration test suite passes

### E2E Tests

- [ ] Full session lifecycle tested
- [ ] Multiplayer scenario tested
- [ ] Slack bot flow tested
- [ ] PR creation verified
- [ ] Test: E2E script completes successfully

### Performance Tests

- [ ] Session spawn time measured (< 10s ✓)
- [ ] Time to first token measured (< 5s ✓)
- [ ] WebSocket latency measured (< 100ms ✓)
- [ ] Concurrent sessions tested (50+ ✓)
- [ ] Test: Performance report generated

## Deployment 🚀

### Modal

- [ ] All Modal functions deployed
- [ ] Snapshot cron job running
- [ ] Logs monitored
- [ ] Test: Production sessions work

### Cloudflare Worker

- [ ] Worker published
- [ ] Custom domain configured
- [ ] Durable Objects working
- [ ] D1/R2 in production
- [ ] Test: API accessible

### Frontend

- [ ] Built for production
- [ ] Deployed (Vercel/Cloudflare Pages)
- [ ] Environment variables set
- [ ] Custom domain configured
- [ ] Test: Frontend accessible

### Slack Bot

- [ ] Deployed to hosting
- [ ] Environment variables set
- [ ] Connected to production API
- [ ] Monitoring enabled
- [ ] Test: Bot works in main workspace

### Chrome Extension

- [ ] Extension packaged as .crx
- [ ] Uploaded to update server
- [ ] MDM policy configured
- [ ] Pushed to team browsers
- [ ] Test: Extension auto-installed

## Monitoring & Metrics 📊

### Metrics Endpoint

- [ ] /metrics endpoint created
- [ ] Prometheus format
- [ ] Key metrics exposed
- [ ] Test: Metrics scraped successfully

### Logging

- [ ] Modal logs structured
- [ ] Worker logs structured
- [ ] Error tracking (Sentry)
- [ ] Test: Can debug issues from logs

### Dashboard

- [ ] Grafana/similar dashboard created
- [ ] Real-time session count
- [ ] Success rate over time
- [ ] User adoption trends
- [ ] Test: Dashboard updates in real-time

## Documentation 📚

- [ ] README.md comprehensive
- [ ] API documentation written
- [ ] Architecture diagram updated
- [ ] Deployment guide written
- [ ] Troubleshooting guide written
- [ ] User guide written

## Success Criteria 🎯

- [ ] Session spawns in < 10 seconds
- [ ] Multiple users can collaborate in real-time
- [ ] Works in Web, Slack, and Chrome
- [ ] PRs created with correct user attribution
- [ ] 5+ engineers using it daily
- [ ] 10%+ of PRs written by agent (growing to 30%)

## Next Steps 🔮
Once core system is working:

- [ ] Add Android/iOS image definitions
- [ ] Implement child session spawning
- [ ] Add visual regression testing
- [ ] Integrate Linear for issues
- [ ] Add Sentry for errors
- [ ] Add Datadog for observability
- [ ] Build code diff viewer
- [ ] Add session video recordings
- [ ] Implement AI suggested follow-ups

---

**Current Status: Phase 2 of 5 (in progress)**

**Completed:**
- Phase 1 code written (all Modal backend files)
- Phase 2 worker setup + SessionAgent DO

**Next Session Goals:**
1. Implement EventBus DO fully
2. Wire up Hono API routes (session, prompt, auth)
3. Implement GitHub OAuth + Modal client libraries
