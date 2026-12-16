// HTTP contract between the UI and the core (wave 1). The core implements these routes in
// main.ts; the UI calls them through apps/desktop/src/api.ts. Every route except /health
// needs `Authorization: Bearer <token>`. Everything is scoped to the active space: the core
// never returns items, sessions or projects that belong to another space.
import type { Account, AgentIdentity, AgentProject, AgentSession, Correction, Item, Message, Monitor } from "./model";
import type { Detection } from "./agents/types";
import type { ConnectorInfo } from "./connectors/types";
import type { QueueEntry } from "./queue";

export interface SpaceView {
  id: string;
  name: string;
  letter: string;
  color: string;
  /** The space's agent identity (replies "como agente"); null when not set. */
  agent: AgentIdentity | null;
  /** Your first name as your accounts of this space know it ("José"), to suggest "Asistente de José"; null if unknown. */
  ownerName: string | null;
}

export interface MonitorView extends Monitor {
  sources: { placeId: string; name: string; placeKind: string; accountId: string; accountKind: string; accountName: string }[];
  /** Open items: `work` = te toca (yours), `waiting` = you wait on others, `doubt` = legacy unsure verdicts. */
  counts: { work: number; waiting: number; doubt: number };
  messages: Item[];
  /** Wave 11: is the monitor reading? Counters are for today (local day of the core). */
  health: MonitorHealth;
  /** Wave 11: what could not be read or analysed and is no longer retried by itself. Newest first. */
  failures: MonitorFailure[];
  /** Wave 11: bots seen posting in its places (last 7 days), to pick which to ignore. */
  botsSeen: string[];
  /** Wave 12: why its flow cannot run (project gone…), or null. */
  flowIssue: string | null;
  /** Wave 12: T3 sessions its flow opened today. */
  flowToday: number;
}

export interface MonitorHealth {
  /** ISO of the last pass that read every place of the monitor without error; null = never. */
  checkedAt: string | null;
  /** Messages read today from its places (humans + bots, top-level + replies). */
  readToday: number;
  /** Conversations analysed today that ended in te_toca. */
  forYouToday: number;
  /** Conversations the AI closed by itself today (autoClosed.at today). */
  discardedToday: number;
}

/**
 * Wave 11: one thing that failed. stage "fetch" = reading the place (nothing is lost: the cursor
 * does not move, it is retried each pass and listed here once it failed 3 passes in a row);
 * "context" = reading the thread/conversation of a message; "analysis" = the AI failed or gave no
 * verdict. "context"/"analysis" stop retrying by themselves after 3 attempts and stay here.
 */
export interface MonitorFailure {
  id: string;
  monitorId: string;
  placeId: string;
  stage: "fetch" | "context" | "analysis";
  /** Short human label: "#jurisprudencia · Dwight · 09:39 · «Segundo hallazgo…»" or "#ext-admin-scrapers · lectura del canal". */
  label: string;
  /** Error in plain words (<= 200 chars). */
  error: string;
  attempts: number;
  lastAt: string;
  /** Slack/Gmail link of the message when there is one. */
  url?: string | null;
}

/** POST /monitors/:id/retry — retry one failure (failureId) or all of the monitor now. Returns AppState. */
export interface RetryFailuresReq { failureId?: string }

export interface AppState {
  /** Wave 12: what the monitor editor needs to write a flow prompt, and the flow limits. */
  flow: { defaultTemplate: string; variables: { key: string; label: string; hint: string }[]; maxRunning: number; dailyCap: number };
  demo: boolean;
  /** true until the first space exists (or demo data was loaded): the UI shows "Primer inicio". */
  needsSetup: boolean;
  spaces: SpaceView[];
  activeSpaceId: string;
  queue: QueueEntry[];
  /** Active space, postponed items still hidden, soonest wake-up first (no date last). */
  snoozed: Item[];
  /** Active space, done items, most recently closed first (max 50). */
  resolved: Item[];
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
  /** Native notifications to show now: active space only, not yet acked. Short bodies (<=140 chars). */
  notices: { id: string; itemId: string; title: string; body: string }[];
  /** Dock badge: open items of the active space that ask something, are "work" or are T3 waiting. */
  badge: number;
  /** App-wide settings. */
  settings: { notifications: boolean };
  /**
   * Wave 7: "Esperando a otros" of the active space: items in state "waiting" — your sent questions
   * (origin "outgoing", status esperando) and T3 runs still working — oldest first. Answered or
   * overdue follow-ups go back to the queue (state "open") with reasons "X respondió" /
   * "Sin respuesta de X hace 1 d"; T3 runs go back when they finish (as today).
   */
  waiting: Item[];
  /** Wave 7: business hours before an unanswered question is flagged, for the active space (default 24). */
  followUpHours: number;
  /** Wave 8: conversation triage of the active space. */
  triage: {
    /** "Cómo trabajo": free text the AI reads in every analysis (setting `triage.profile.<spaceId>`). */
    profile: string;
    /** Newest first, max 30. */
    corrections: Correction[];
    /** Conversation items the AI closed by itself since local midnight, newest first ("Se ordenó solo hoy"). */
    autoClosedToday: Item[];
    /** Conversations waiting to be (re)analysed right now. */
    pending: number;
    /** Last analysis error, null when fine. */
    error: string | null;
  };
  /** Wave 2: connectors available to connect (Slack, Google, Discord…). */
  connectors: (ConnectorInfo & { appConfigured: boolean; canReply: boolean })[];
  /**
   * AI through the user's own logged-in CLI (Claude Code or Codex), never an API key.
   * An "account" is a CLI config folder (~/.claude, ~/.claude-work, ~/.codex-personal…).
   */
  ai: {
    providers: AiProviderView[];
    /** App-wide default. */
    appDefault: AiChoice | null;
    /** Override for the active space; null = use appDefault. */
    spaceChoice: AiChoice | null;
    /** What the active space actually uses (spaceChoice ?? appDefault), if installed and logged in. */
    effective: AiChoice | null;
    ready: boolean;
    /** Last AI error (e.g. "sesión vencida en ~/.claude-work"), null when fine. */
    error: string | null;
  };
}

// ---- Requests --------------------------------------------------------------------------
// All of these return the full AppState unless noted.

/** POST /space — switch the active space. */
export interface SwitchSpaceReq { id: string }

/** POST /spaces — create a space (also the "Primer inicio" step). Becomes active. */
export interface CreateSpaceReq { name: string; letter: string; color: string }

/** POST /spaces/:id — rename / recolor; `agent` sets (or with null clears) the agent identity. */
export type UpdateSpaceReq = Partial<CreateSpaceReq> & { agent?: AgentIdentity | null };

/**
 * POST /accounts/:id/agent-bot { botToken } — Slack: the agent bot (xoxb-, same app, scopes
 * chat:write + chat:write.customize [+ chat:write.public]). Validated with auth.test, stored in the
 * Keychain; the account gains `agentBot`. POST /accounts/:id/agent-bot/remove forgets it. Returns AppState.
 */
export interface AgentBotReq { botToken: string }

/** POST /demo — load demo data (only when needsSetup). */
export type DemoReq = Record<string, never>;

/** POST /agents/projects/:id — assign a T3 project to the active space, or release it (null). */
export interface AssignProjectReq { assign: boolean }

/** POST /agents/refresh — re-read projects and sessions now instead of waiting for the poll. */
export type RefreshReq = Record<string, never>;

/** POST /items/:id — returns the Item. */
export interface ItemActionReq {
  /**
   * Wave 7: "stopWaiting" = "Ya no espero" (done); "keepWaiting" = "Seguir esperando" (back to waiting, new dueAt).
   * Wave 8 (conversation items): "notMine" = "No es para mí…" (done + Correction not_mine with `reason`);
   * "undoAuto" = "Deshacer" on something the AI closed (open again + Correction was_mine with `reason`).
   * "done"/"reopen" on a conversation item also set conversation.userDecision.
   * Wave 11: "seen" sets seenAt (first open in Monitores); no other change, idempotent.
   */
  action: "done" | "snooze" | "reopen" | "draft" | "stopWaiting" | "keepWaiting" | "notMine" | "undoAuto" | "seen";
  until?: string;
  draft?: string;
  /** notMine / undoAuto: optional words of the user (<= 300 chars). */
  reason?: string;
}

/** POST /triage/profile — save "Cómo trabajo" of the active space (<= 6000 chars). Returns AppState. */
export interface TriageProfileReq { profile: string }

/** POST /corrections/:id/remove — forget one correction of the active space. Returns AppState. */
export type RemoveCorrectionReq = Record<string, never>;

/**
 * POST /items/:id/agent — "Enviar a T3": start a T3 thread in a project of the active space.
 * Returns the Item with `agentRun` set (status "working"). The core then polls the thread and
 * fills `agentRun.status` / `agentRun.reply`; when it ends ("done" | "waiting" | "failed") the
 * item comes back to the top of Ahora.
 */
export interface SendToAgentReq {
  projectId: string;
  prompt: string;
  title?: string;
  /** Ids of images of the conversation to give T3 (max 10): downloaded and listed with their paths at the end of the prompt. */
  files?: string[];
  draft?: boolean;
  autoSend?: boolean;
  callbacks?: boolean;
}

/**
 * GET /items/:id/files/:fileId[?thumb=1] — an image of the item's conversation (bytes, cached on disk).
 * 404 when it is not one of its images; 502 with the reason when it cannot be read (e.g. a missing permission).
 */

/**
 * Re-sending: POST /items/:id/agent also works when the item already has a run that is not
 * "working"; the new run replaces the old one (409 only while it is "working").
 *
 * POST /items/:id/agent/clear — "Quitar": detach the T3 session from the item (any status,
 * including "working": the sync stops polling it). Sets `agentRun` to null and returns the Item.
 * The session itself stays in T3 (its CLI cannot delete or archive threads). 404 if the item
 * is not in the active space.
 */

/**
 * POST /items/:id/flow/launch — Wave 12: "Lanzar flujo" on a "te toca" the flow never took (from before it was
 * turned on). 409 with the reason when it cannot. Returns the Item.
 */
/** POST /items/:id/flow/retry — Wave 12: let the monitor flow handle the item again (after a T3 error or the daily cap). Returns the Item. */

/** POST /items/:id/agent/reply — follow up in the same thread (answer a question). Returns the Item. */
export interface AgentReplyReq { text: string }

// ---- Wave 2: accounts, monitors, AI, replies ---------------------------------------------

/**
 * POST /accounts — connect an account in the active space. `fields` carries the ConnectField
 * values (tokens or the Google OAuth client); they go to the Keychain, never to SQLite.
 * Token kinds return AppState once validated; oauth kinds open the browser and return AppState
 * when the user approves (the request stays open up to ~5 min).
 */
export interface ConnectAccountReq { kind: string; fields: Record<string, string> }

/** POST /accounts/:id/remove — disconnect (deletes its places, monitors keep other sources). */
export type RemoveAccountReq = Record<string, never>;

/**
 * POST /accounts/:id/live { appToken } — Slack real time (Socket Mode). The app-level token
 * (xapp-…, scope connections:write) is validated (prefix + apps.connections.open, 400 with a
 * Spanish message otherwise), stored in the Keychain as `account:<id>:app` (never SQLite) and the
 * socket starts. Returns AppState. POST /accounts/:id/live/remove stops it and deletes the token.
 * AppState.accounts[] of Slack gain runtime-only `live` ("off" | "connecting" | "on" | "error")
 * and `liveError`. Polling stays as fallback and keeps its interval (not lengthened).
 */
export interface LiveAccountReq { appToken: string }

/** GET /accounts/:id/places — live list from the connector, for the monitor source picker. Returns Place[]. */

/**
 * POST /monitors — create in the active space. `places` are picked from GET /accounts/:id/places
 * (the core saves those Place records). POST /monitors/:id — update. POST /monitors/:id/remove.
 */
export interface MonitorReq {
  name: string;
  rule: string;
  places: { id: string; accountId: string; name: string; kind: string }[];
  notify: boolean;
  /** Wave 11: bot names to skip (<= 30, each <= 80 chars). Omitted = keep current. */
  ignoredBots?: string[];
  /** Wave 12: the monitor's flow. Omitted = keep current; null = remove. The project must be of the active space. */
  flow?: { autoSend?: boolean; callbacks?: boolean; enabled: boolean; projectId: string; template: string } | null;
}

/**
 * POST /monitors/flow/preview — the prompt a flow would send to T3, filled with the monitor's
 * latest conversation (`sample` = its title) or with an example (`sample` null). Sends nothing.
 * `name`/`rule` are the editor's current values (a new monitor has no id yet).
 */
export interface FlowPreviewReq { callbacks?: boolean; template: string; monitorId?: string; name?: string; rule?: string }
export interface FlowPreviewRes { prompt: string; sample: string | null }

export interface AiChoice {
  provider: "claude" | "codex";
  /** Absolute path of the CLI config folder (CLAUDE_CONFIG_DIR / CODEX_HOME). */
  account: string;
}

export interface AiProviderView {
  provider: "claude" | "codex";
  displayName: string; // "Claude Code" | "Codex"
  installed: boolean;
  version: string | null;
  /** Config folders found in $HOME, with a short label ("work" for ~/.claude-work, "por defecto" for ~/.claude). */
  accounts: { account: string; label: string; loggedIn: boolean }[];
}

/** POST /ai/choice — set the app default (scope "app") or the active space's override (scope "space"; null = use app default). Returns AppState. */
export interface AiChoiceReq { scope: "app" | "space"; choice: AiChoice | null }

/** POST /items/:id/draft/generate — ask Claude for a draft; returns the Item with `draft` set. */
export interface GenerateDraftReq {
  /** "agent": written as the space's agent identity (its assistant, not you). 400 if the space has none. Default "me". */
  as?: "me" | "agent";
}

/**
 * POST /items/:id/reply — THE ONLY route that sends a message to Slack/Discord/Gmail.
 * Called only from the user's explicit "Enviar" click / ⌘↵. Sends `text` in the original thread
 * (a top-level message gets a new thread). Never retried automatically.
 * - Conversation items (`item.conversation`): any number of replies; the item is NOT marked done.
 *   Sets repliedAt (last send), clears the draft and forces an immediate re-analysis of the
 *   conversation including the sent message; the AI then moves the item. 409 only while another
 *   send of the same item is in flight.
 * - Other items: sets repliedAt and marks the item done; a second reply is a 409.
 * Returns the Item.
 */
export interface ReplyReq {
  text: string;
  /**
   * "agent": send as the space's agent identity (400 if the space has none). Slack with an agent
   * bot posts with its name/avatar; where the bot can't (DMs, groups, channels without it) and in
   * Gmail it goes from you with a footer ("Enviado con @bot / Self Manager"). Discord already sends as its bot. Default "me".
   */
  as?: "me" | "agent";
}

/** POST /items/:id/agent/prompt — Claude writes the "Enviar a T3" instruction; returns { prompt }. */
export type AgentPromptReq = Record<string, never>;

/** POST /notices/ack — mark notices as delivered (the UI showed them). Returns AppState. */
export interface AckNoticesReq { ids: string[] }

/** POST /settings — change app settings (currently only "Avisos"). Returns AppState. */
export interface SettingsReq {
  notifications?: boolean;
  /** Wave 7: active space's follow-up deadline in business hours (1–240). */
  followUpHours?: number;
}

// ---- Context: conversation of an item ------------------------------------------------------

/**
 * GET /items/:id/thread — the conversation around the item's message (connector.thread),
 * oldest first, max ~20, with mentions already resolved to readable names. 404 outside the
 * active space or when the item has no `message`. 502 with the connector's message on failure.
 */
export interface ThreadRes {
  messages: Message[];
  /** id of the item's own message inside `messages` (to highlight it). */
  focusId: string;
  /** Set when the message was deleted at the source: `messages` is only the stored copy and the conversation was closed. */
  gone?: string;
}

// ---- Wave 4: Agentes canvas ------------------------------------------------------------------

/**
 * GET /agents/map — the canvas of the active space: its topics with their sessions, the
 * sessions without topic ("Sin tema": older than 30 days or not read yet) and the progress of
 * the background ordering. Only sessions of projects assigned to the active space.
 */
export interface AgentMap {
  topics: TopicView[];
  /** Sessions with no topic, newest first. */
  unsorted: SessionCard[];
  /** Wave 6: areas of the space, ordered by pulse (highest first). Topics with areaId null go in "Otros". */
  areas: AreaView[];
  /** Analysis state of "Sin tema" (same meaning as TopicView.analyzing / queued). */
  unsortedAnalysis: { analyzing: { url: string } | null; queued: boolean };
  progress: MapProgress;
  /** Wave 5: analysis settings and state of the active space. */
  analysis: AnalysisView;
  /** Open pairs of sessions doing the same work (both sessions exist, neither merged nor working). */
  duplicates: DuplicateView[];
}

/** A pair of duplicate sessions to review in "Lista". */
export interface DuplicateView {
  id: string;
  topicId: string | null;
  a: string;
  b: string;
  reason: string;
  /** Proposal: session id to keep, or null = join both in a new session. */
  keep: string | null;
  detectedAt: string;
  /** Context for "crear sesión nueva", once requested. */
  context: { mode: "ai" | "raw"; status: "working" | "done" | "failed"; title: string; text: string; error: string | null; url: string | null } | null;
}

/** POST /duplicates/:id/context — prepare the context of the new session. Returns AgentMap (poll until done). */
export interface DuplicateContextReq { mode: "ai" | "raw" }

/**
 * POST /duplicates/:id/merge — resolve a pair. `keep`: the other session is joined into it (nothing is created in T3).
 * Otherwise a new T3 session is started with `title` + `context`; both are joined into it. Returns AgentMap.
 */
export type DuplicateMergeReq =
  | { keep: string }
  | { title: string; context: string; start: "wait" | "go" };

/** POST /duplicates/:id/reject — "No son lo mismo" (rejected: true) or undo. Returns AgentMap. */
export interface DuplicateRejectReq { rejected: boolean }

/** POST /duplicates/:id/undo — undoes a "keep" merge (a new T3 session cannot be undone). Returns AgentMap. */
export type DuplicateUndoReq = Record<string, never>;

export interface AnalysisView {
  enabled: boolean;
  contextPath: string | null;
  /** Suggested default (root of the space's main T3 project). */
  suggestedContextPath: string | null;
  /** effort omitted = the model's default reasoning in T3. */
  model: { provider: string; model: string; effort?: string };
  /**
   * Accounts T3 can run the analysis with (provider instances: the ones configured in T3 with their own
   * account folder, then T3's built-in ones) and their models. Defaults when T3's state is unreadable.
   */
  providers: {
    id: string; name: string; models: string[]; driver?: string; home?: string | null; builtin?: boolean;
    /** Reasoning levels per model and T3's default for it; models missing here take no reasoning option. */
    efforts?: Record<string, { options: string[]; default: string | null }>;
  }[];
  /** T3 project "<espacio>-analisis" once created (link to open it is not needed). */
  projectName: string | null;
  /** Analysis threads running now. */
  running: number;
  /** Last analysis error (e.g. T3 not running), null when fine. */
  error: string | null;
}

export interface TopicView {
  id: string;
  name: string;
  summary: string;
  pinned: boolean;
  x: number;
  y: number;
  /** Newest first. */
  sessions: SessionCard[];
  /** Count per status, for the island header. */
  counts: Partial<Record<AgentSession["status"], number>>;
  /** Wave 5: summary from the latest analysis thread of this topic, null until analyzed. */
  analysisSummary: string | null;
  analyzedAt: string | null;
  /** Not-dismissed sessions flagged by the analysis. */
  flags: { olvidadas: number; innecesarias: number };
  /** Analysis thread currently running for this topic, if any. */
  analyzing: { url: string } | null;
  /** "Analizar ahora" was pressed while the space already had its maximum of analyses running: it starts when one ends. */
  queued: boolean;
  /** Wave 6: area of this topic, null when not grouped yet. */
  areaId: string | null;
  /** Wave 6: "pulse" used for ordering: higher = needs you more (attention > working > recent > quiet). */
  pulse: number;
}

export interface SessionCard {
  id: string;
  title: string;
  status: AgentSession["status"];
  /** AI one-liner; falls back to the session's lastMessage until it is read. */
  summary: string;
  projectId: string;
  projectName: string;
  updatedAt: string;
  url: string;
  /** The user put it in this topic by hand. */
  manual: boolean;
  /** Wave 5: last analysis of this session (only for sessions older than 1 day), null if none yet. */
  analysis: SessionAnalysisView | null;
  /** Joined into another session ("unida en …"): out of the attention lists. */
  mergedInto: { id: string; title: string } | null;
}

export interface SessionAnalysisView {
  verdict: "terminada" | "vigente" | "innecesaria" | "olvidada";
  reason: string;
  evidence: string;
  nextStep: string;
  analyzedAt: string;
  /** Link to the analysis thread in T3 ("Ver análisis"). */
  url: string;
  dismissed: boolean;
}

export interface MapProgress {
  /** "idle" | "briefing" (reading projects) | "reading" (digests) | "grouping" (topics). */
  phase: "idle" | "briefing" | "reading" | "grouping";
  done: number;
  total: number;
  /** Last error of the ordering (e.g. no AI chosen), null when fine. */
  error: string | null;
  /** ISO of the last finished ordering, null if never. */
  lastRunAt: string | null;
}

/** POST /agents/map/reorder — regroup everything now (keeps pinned topics, user names and manual moves). Returns AgentMap. */
export type ReorderReq = Record<string, never>;

/** POST /topics/:id — rename (sets nameByUser), pin/unpin, or move the island. Returns AgentMap. */
export interface TopicUpdateReq { name?: string; pinned?: boolean; x?: number; y?: number }

/** POST /topics/merge — move every session of `from` into `into` and delete `from`. Returns AgentMap. */
export interface TopicMergeReq { from: string; into: string }

/** POST /sessions/:id/topic — move a session by hand (manual = true); topicId null = "Sin tema". Returns AgentMap. */
export interface SessionTopicReq { topicId: string | null }

// ---- Wave 4: open links in their native app ---------------------------------------------------

/**
 * POST /open — open a link the UI shows (T3 session, Slack message, original email…).
 * The core validates it (https only, known hosts) and opens it in the native app when
 * installed: app.t3.codes → T3 Code, *.slack.com permalinks → Slack (slack:// deep link).
 * Anything else opens in the default browser. Returns { ok: true }.
 */
export interface OpenReq { url: string }

// ---- Wave 5: analysis routes -----------------------------------------------------------------

/**
 * POST /analysis/settings — per active space. Enabling it (with a contextPath) creates the
 * "<espacio>-analisis" T3 project on an own folder of the app (symlinks to the context folder) if missing.
 * Returns AgentMap.
 */
export interface AnalysisSettingsReq { enabled?: boolean; contextPath?: string | null; model?: { provider: string; model: string; effort?: string } }

/**
 * POST /topics/:id/analyze — analyze that topic's stale sessions now (id "unsorted" = Sin tema).
 * `includeOld` also takes sessions older than 30 days that are in no topic. Returns AgentMap.
 */
export interface AnalyzeTopicReq { includeOld?: boolean }

/** POST /sessions/:id/dismiss — "Descartar" (true) or undo (false). Returns AgentMap. */
export interface DismissReq { dismissed: boolean }

// ---- Wave 6: areas ---------------------------------------------------------------------------

export interface AreaView {
  id: string;
  name: string;
  /** Hex color, stable for the area. */
  color: string;
  pinned: boolean;
  /** Topic ids in this area, ordered by pulse (highest first). */
  topicIds: string[];
  pulse: number;
}

/** POST /areas/:id — rename (sets nameByUser) or pin/unpin. Returns AgentMap. */
export interface AreaUpdateReq { name?: string; pinned?: boolean }

/** POST /topics/:id/area — move a topic to an area by hand (areaByUser = true); null = "Otros". Returns AgentMap. */
export interface TopicAreaReq { areaId: string | null }

// ---- Wave 10: searching T3 sessions ----------------------------------------------------------

/**
 * GET /agents/search?q=…&status=working|waiting|done|failed&limit=30 — T3 sessions of the active
 * space (all ages) where EVERY word of `q` appears (case- and accent-insensitive) in its title,
 * project, topic, digest (summary/keywords/area), last message or indexed content (the full
 * thread, read-only, built in the background). Ranked: title/summary/topic matches before content
 * matches, then most recent. Empty `q` returns the most recent sessions. Never calls the AI.
 */
export interface SessionHit {
  session: SessionCard;
  topicId: string | null;
  topicName: string | null;
  /** Where the best match is. */
  field: "title" | "summary" | "topic" | "project" | "lastMessage" | "content";
  /** ~160 chars around the match (content/lastMessage/summary), null when only the title matched. */
  snippet: string | null;
  /** Only in AI search: why the AI thinks this is the session. */
  reason?: string;
}

export interface SessionSearchRes {
  hits: SessionHit[];
  /** Background content index progress for the active space. */
  index: { indexed: number; total: number; running: boolean };
}

/**
 * POST /agents/search/ai — "Buscar con IA" (only on the user's click): the AI reads the summaries
 * of the best ~25 candidates (text matches first, then most recent) and returns the ones that fit
 * the description, best first, each with a short `reason`. Returns SessionSearchRes. 409 without AI.
 */
export interface SessionAiSearchReq { q: string; status?: AgentSession["status"] }

// ---- Uso ------------------------------------------------------------------------------------------

export type UsageGroup = "analisis" | "temas" | "mensajes" | "borradores" | "busqueda";

export interface UsageTotals { costUsd: number; calls: number; failed: number; inputTokens: number; outputTokens: number; durationMs: number }

/** Tokens in/out of a row (cache tokens are counted in `input`). */
export interface UsageTokens { input: number; output: number }

export interface UsageRecent {
  id: string;
  at: string;
  operation: string;
  label: string;
  source: "cli" | "t3";
  provider: string;
  account: string | null;
  model: string | null;
  effort: string | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  ok: boolean;
  error: string | null;
  url: string | null;
}

/**
 * GET /usage?days=7|30|90 (default 30) — AI consumed by Self Manager in the active space plus global
 * events. Calls that create the user's own sessions ("mergeSession") are only in `userSessions`.
 */
export interface UsageView {
  days: number;
  totals: UsageTotals;
  byDay: { date: string; costUsd: number; calls: number; byGroup: Record<string, number> }[];
  byOperation: { operation: string; label: string; group: UsageGroup; calls: number; failed: number; costUsd: number; tokens: UsageTokens; durationMs: number }[];
  byModel: { provider: string; account: string | null; model: string | null; effort: string | null; calls: number; costUsd: number; tokens: UsageTokens }[];
  recent: UsageRecent[];
  userSessions: { calls: number; costUsd: number };
}
