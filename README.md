# Inspect

A background coding agent system that allows engineers to spin up sandboxed development environments where an AI agent (OpenCode) can write, test, and verify code autonomously.

## Architecture

- **Modal** — Sandboxed execution environments (Python)
- **Cloudflare Workers** — API layer with Durable Objects, D1, R2
- **Next.js Frontend** — React UI with real-time WebSocket updates
- **Slack Bot** — Conversational interface with repo classification
- **Chrome Extension** — Visual element selection and DOM capture

## Project Structure

```
modal/          — Sandbox lifecycle, images, snapshots, tunnels
worker/         — Cloudflare Worker API with Durable Objects
frontend/       — Next.js React frontend
slack-bot/      — Slack bot with Claude-powered repo classifier
chrome-extension/ — Chrome extension for visual editing
shared/         — Shared TypeScript types and constants
```

## Getting Started

See [CLAUDE.md](./CLAUDE.md) for the full architecture guide and [IMPLEMENTATION.md](./IMPLEMENTATION.md) for step-by-step build instructions.
