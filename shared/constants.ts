// Shared constants for Inspect

export const PORTS = {
  OPENCODE: 8080,
  VSCODE: 8081,
  VNC: 5900,
  WEBSOCKIFY: 6080,
  DEV_SERVER: 3000,
  TERMINAL: 7681,
} as const;

export const SESSION_STATUS = {
  SPAWNING: "spawning",
  READY: "ready",
  WORKING: "working",
  IDLE: "idle",
  FAILED: "failed",
  TERMINATED: "terminated",
} as const;

export const SNAPSHOT_INTERVAL_MINUTES = 30;

export const SESSION_TIMEOUT_SECONDS = 3600;

export const WEBSOCKET_RECONNECT_DELAY_MS = 1000;
