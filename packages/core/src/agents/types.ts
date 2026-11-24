import type { AgentProject, AgentSession, AgentStatus } from "../model";

export interface Detection {
  installed: boolean;
  running: boolean;
  version?: string;
  detail?: string;
}

/**
 * A coding-agent tool (T3 now; Claude Code or Codex later). Implement this to add one.
 * Read-only tools may leave `start` and `send` undefined.
 */
export interface AgentAdapter {
  kind: string;
  displayName: string;
  detect(): Promise<Detection>;
  listProjects(): Promise<Omit<AgentProject, "spaceId">[]>;
  listSessions(projectId: string): Promise<AgentSession[]>;
  start?(projectId: string, prompt: string, title: string): Promise<AgentSession>;
  send?(sessionId: string, text: string): Promise<void>;
  get(sessionId: string): Promise<{ status: AgentStatus; lastReply: string | null; url: string }>;
}
