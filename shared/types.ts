// Shared TypeScript types for Inspect
// Used by worker, frontend, and chrome-extension

export interface Session {
  id: string;
  repo: string;
  author: string;
  status: "spawning" | "ready" | "working" | "idle" | "failed" | "terminated";
  createdAt: string;
  updatedAt: string;
}

export interface Prompt {
  id: string;
  sessionId: string;
  author: string;
  content: string;
  createdAt: string;
}

export interface Message {
  id: string;
  sessionId: string;
  role: "user" | "agent" | "system";
  author: string;
  content: string;
  createdAt: string;
}

export interface SessionUrls {
  opencode: string;
  vscode: string;
  vnc: string;
  terminal: string;
  devServer: string;
}

export interface User {
  id: string;
  githubUsername: string;
  avatarUrl: string;
  accessToken: string;
}
