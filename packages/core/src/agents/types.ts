import type { AgentProject, AgentSession, AgentStatus, ThreadUsage } from "../model";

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
/** Explicit provider/model for a new session; adapters pick one themselves when omitted. */
export interface AgentModel {
  provider: string;
  model: string;
  /** Reasoning effort ("low", "medium", "high"…); omitted = the model's default in T3. */
  effort?: string;
}

/** Reasoning levels a model accepts in T3 and the one T3 uses when none is given. */
export interface EffortOptions {
  options: string[];
  default: string | null;
}

/** A T3 provider instance (an account: Claude, Codex…) and its models. */
export interface ProviderModels {
  id: string;
  name: string;
  models: string[];
  /** Driver of the instance ("claudeAgent", "codex"…); same as id for T3's built-in instances. */
  driver?: string;
  /** Account folder of a configured instance (e.g. ~/.claude-josseed); null for the built-in one. */
  home?: string | null;
  /** T3's built-in instance of the driver (not an account the user configured in T3). */
  builtin?: boolean;
  /** Reasoning levels per model (from T3's manifest); a model missing here takes no effort option. */
  efforts?: Record<string, EffortOptions>;
}

export interface AgentAdapter {
  kind: string;
  displayName: string;
  detect(): Promise<Detection>;
  listProjects(): Promise<Omit<AgentProject, "spaceId">[]>;
  listSessions(projectId: string): Promise<AgentSession[]>;
  start?(projectId: string, prompt: string, title: string, model?: AgentModel): Promise<AgentSession>;
  send?(sessionId: string, text: string): Promise<void>;
  /** Read-only: the thread's messages (role + text), oldest first, at most `limit`. */
  readThread?(sessionId: string, limit: number): Promise<{ role: string; text: string }[]>;
  /** Adds a project on a folder and returns its id. Reuses one with the same title and folder. */
  addProject?(path: string, title: string): Promise<string>;
  /** Read-only: provider instances and models T3 knows, most used first. Best effort, never throws. */
  listModels?(): Promise<ProviderModels[]>;
  /** Read-only: pull request URLs T3 knows for a thread. Best effort. */
  pullRequests?(sessionId: string): Promise<string[]>;
  /** Read-only: what a finished thread consumed (from T3's provider log). Best effort: null when unknown, never throws. */
  usage?(threadId: string): Promise<ThreadUsage | null>;
  get(sessionId: string): Promise<{ status: AgentStatus; lastReply: string | null; url: string }>;
}

// Wave 1: agents/t3.ts exports `t3Adapter: AgentAdapter` (kind "t3") alongside `detectT3()`.
// Status mapping from `t3 thread show --json`: running → "working"; pendingRequestCount > 0 →
// "waiting"; finished OK → "done"; error → "failed". Adapters throw on CLI/IO errors; callers
// turn that into AppState.agents.error instead of crashing.
