/**
 * Shared environment bindings for the Inspect Cloudflare Worker.
 * Mirrors the bindings defined in wrangler.toml.
 */
export interface Env {
  // Durable Objects
  SESSION_AGENT: DurableObjectNamespace;
  EVENT_BUS: DurableObjectNamespace;

  // D1 Database — session metadata, messages, user records
  DB: D1Database;

  // R2 Bucket — artifacts, screenshots, logs
  ARTIFACTS: R2Bucket;

  // Non-secret environment variables
  MODAL_API_URL: string;
  GITHUB_CLIENT_ID: string;

  // Secrets (set via `wrangler secret put <KEY>`)
  GITHUB_CLIENT_SECRET: string;
  ANTHROPIC_API_KEY: string;
}
