// HTTP contract between the UI and the core (wave 1). The core implements these routes in
// main.ts; the UI calls them through apps/desktop/src/api.ts. Every route except /health
// needs `Authorization: Bearer <token>`. Everything is scoped to the active space: the core
// never returns items, sessions or projects that belong to another space.
import type { Account, AgentProject, AgentSession, Item, Monitor } from "./model";
import type { Detection } from "./agents/types";
import type { QueueEntry } from "./queue";

export interface SpaceView {
  id: string;
  name: string;
  letter: string;
  color: string;
}

export interface MonitorView extends Monitor {
  sources: { placeId: string; name: string; accountKind: string; accountName: string }[];
  counts: { work: number; doubt: number };
  messages: Item[];
}

export interface AppState {
  demo: boolean;
  /** true until the first space exists (or demo data was loaded): the UI shows "Primer inicio". */
  needsSetup: boolean;
  spaces: SpaceView[];
  activeSpaceId: string;
  queue: QueueEntry[];
  monitors: MonitorView[];
  accounts: Account[];
  agents: {
    /** Projects assigned to the active space. */
    projects: AgentProject[];
    /** Sessions of those projects, newest first. */
    sessions: AgentSession[];
    /** T3 projects not assigned to any space (to pick in Ajustes / Primer inicio). Never another space's. */
    unassigned: AgentProject[];
    /** Set when the project list could not be read (e.g. T3's local schema changed). */
    error: string | null;
  };
  tools: { t3: Detection };
}

// ---- Requests --------------------------------------------------------------------------
// All of these return the full AppState unless noted.

/** POST /space — switch the active space. */
export interface SwitchSpaceReq { id: string }

/** POST /spaces — create a space (also the "Primer inicio" step). Becomes active. */
export interface CreateSpaceReq { name: string; letter: string; color: string }

/** POST /spaces/:id — rename / recolor. */
export type UpdateSpaceReq = Partial<CreateSpaceReq>;

/** POST /demo — load demo data (only when needsSetup). */
export type DemoReq = Record<string, never>;

/** POST /agents/projects/:id — assign a T3 project to the active space, or release it (null). */
export interface AssignProjectReq { assign: boolean }

/** POST /agents/refresh — re-read projects and sessions now instead of waiting for the poll. */
export type RefreshReq = Record<string, never>;

/** POST /items/:id — returns the Item. */
export interface ItemActionReq {
  action: "done" | "snooze" | "reopen" | "draft";
  until?: string;
  draft?: string;
}

/**
 * POST /items/:id/agent — "Enviar a T3": start a T3 thread in a project of the active space.
 * Returns the Item with `agentRun` set (status "working"). The core then polls the thread and
 * fills `agentRun.status` / `agentRun.reply`; when it ends ("done" | "waiting" | "failed") the
 * item comes back to the top of Ahora.
 */
export interface SendToAgentReq { projectId: string; prompt: string; title?: string }

/** POST /items/:id/agent/reply — follow up in the same thread (answer a question). Returns the Item. */
export interface AgentReplyReq { text: string }
