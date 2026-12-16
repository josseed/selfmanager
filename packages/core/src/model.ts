// Domain model shared by the core and (as JSON) the UI.

export type Id = string;

/** A workspace such as "Work" or "Personal". Only the active one shows things and notifies. */
export interface Space {
  id: Id;
  name: string;
  letter: string; // shown in the sidebar
  color: string;
  order: number;
  /** The agent identity replies can be sent as instead of you (one per space). Absent/null = none. */
  agent?: AgentIdentity | null;
}

/**
 * Who a reply appears from when sent "como agente". Slack with an agent bot token posts with this
 * name and avatar; everywhere else (Slack DMs, channels without the bot, Gmail) the text is signed.
 */
export interface AgentIdentity {
  name: string;
  /** https image used as the Slack avatar. Optional. */
  avatarUrl?: string | null;
  /** Signature line added when the reply goes from your own account. Empty = "🤖 <name>". */
  signature?: string | null;
  /** The reply box starts on "agente" instead of "yo". */
  byDefault: boolean;
}

/** One login on one connector (e.g. a Gmail account). A space can have several per kind. */
export interface Account {
  id: Id;
  spaceId: Id;
  kind: string; // "slack" | "discord" | "google" | community connectors
  name: string; // workspace, server or email address
  /** How the user appears there (Slack user id, email, bot name), used to detect "me". */
  me?: string;
  /** Your own name on that account ("José Pérez"), learnt once; used to suggest "Asistente de José". */
  meName?: string | null;
  /** Slack only: team id and workspace url ("https://x.slack.com/"), used to open links in the Slack app. */
  teamId?: string;
  teamUrl?: string;
  /**
   * Slack only: the agent bot (xoxb- token of any app of the workspace, in the Keychain). Its posts
   * with `postsAs` as name (the space's agent identity) count as yours; other posts of that bot
   * (an app you also use for something else) stay third-party bot posts.
   */
  agentBot?: { botId: string; userId: string; name: string; postsAs?: string | null } | null;
  /** Last sync error shown in Ajustes; null when fine. */
  error?: string | null;
  /** Slack only, runtime (never stored): Socket Mode connection state, added to AppState.accounts. */
  live?: "off" | "connecting" | "on" | "error";
  liveError?: string;
}

/** Something inside an account that can be watched: channel, inbox, label, filter. */
export interface Place {
  id: Id;
  accountId: Id;
  name: string;
  kind: "channel" | "inbox" | "label" | "filter" | "dm";
}

/** A topic you are responsible for, fed by one or more places, with one free-text rule. */
export interface Monitor {
  id: Id;
  spaceId: Id;
  name: string;
  rule: string;
  placeIds: Id[];
  notify: boolean;
  /**
   * Wave 11: bot posts in the monitored places are read too (top-level posts only; bot replies inside
   * threads stay context). Bots listed here (by display name, case-insensitive) are skipped.
   */
  ignoredBots?: string[];
  /** Wave 12: each new "te toca" opens a T3 session with this prompt; a draft is written when it ends. */
  flow?: MonitorFlow | null;
}

/**
 * Wave 12: what a monitor does by itself with a conversation that turns "te toca": it opens a T3
 * session in `projectId` with `template` (filled with the conversation) and, when the session
 * ends, writes a draft reply. Automatic replies require explicit opt-in.
 */
export interface ReplyOptions {
  autoSend?: boolean;
  callbacks?: boolean;
}

export interface MonitorFlow extends ReplyOptions {
  enabled: boolean;
  /** ISO: last time it was switched on. Conversations waiting on you since before are left alone. */
  enabledAt: string;
  /** T3 project of the space the session runs in (in its own folder, as T3 usually works). */
  projectId: Id;
  /** The prompt, with {{variables}} (see flows.ts FLOW_VARIABLES). */
  template: string;
}

export type Verdict = "work" | "doubt" | "info" | "resolved";

/** An image attached to a message (Slack file). Only metadata; the bytes are read on demand with the account's token. */
export interface MessageFile {
  id: string;
  name: string;
  mimetype: string;
  size?: number;
  w?: number;
  h?: number;
  /** Source URL of the original (needs the account's token). */
  url: string;
  /** Smaller preview URL when the source has one. */
  thumb?: string;
}

export interface Message {
  id: Id;
  accountId: Id;
  placeId: Id | null;
  author: string;
  /**
   * Message body. For Slack it is mrkdwn kept as-is (*bold*, _italic_, ~strike~, `code`,
   * ```blocks```, > quotes, lists, :emoji:, line breaks) with every angle-bracket token's label filled in:
   *   <@U123|Display Name>   user (plain <@U123> if unresolvable)
   *   <#C123|canal>          channel
   *   <!here> <!channel> <!everyone>   specials, unchanged
   *   <!subteam^S123|@grupo> user group
   *   <https://url|label> or <https://url>, <mailto:...>   links, unchanged
   * HTML entities (&lt; &gt; &amp;) are KEPT ENCODED in the stored text, so a literal "<" typed by a
   * user is never confused with a token; the UI decodes them when rendering. Use plainText()
   * (connectors/slack-text) for the AI and list rows.
   */
  text: string;
  at: string; // ISO
  url: string;
  threadKey: string; // groups messages of one conversation/thread
  /** Where it was written, for the item source: "#canal", "DM", "grupo". Optional. */
  where?: string;
  /** Wave 8: written by the account's user (so the AI can tell "you" from others). Optional; absent = not known. */
  mine?: boolean;
  /** Wave 11: posted by a bot (a top-level post in a monitored place). `author` is the bot's display name. */
  bot?: boolean;
  /** Images attached to it (max 10). Optional. */
  files?: MessageFile[];
}

export type ItemOrigin = "direct" | "monitor" | "agent" | "outgoing";
/** "waiting": waiting on someone else (your sent question, or T3 working); shown in "Esperando a otros", not in Pendientes. */
export type ItemState = "open" | "done" | "snoozed" | "waiting";

/** Something waiting on you, shown in "Ahora". */
export interface Item {
  id: Id;
  spaceId: Id;
  origin: ItemOrigin;
  source: string; // e.g. "Slack · #infra", "Correo", "T3"
  title: string; // one-line summary written by Claude
  excerpt: string;
  url: string | null;
  waitingSince: string; // ISO: when it started waiting on you
  asksSomething: boolean; // someone explicitly asks you for something
  verdict: Verdict | null; // for monitor items
  monitorId: Id | null;
  state: ItemState;
  snoozedUntil: string | null;
  draft: string | null;
  agentRun: AgentRun | null; // when sent to an agent (T3)
  /** Wave 5: this item flags a forgotten T3 session (sessionId). Not recreated once done unless the session changes. */
  analysisOf?: string | null;
  /** The message this item came from (direct/monitor items): used for thread context, drafts and replies. */
  message?: Message | null;
  /** Set once a reply was sent from the app (by the user's click). */
  repliedAt?: string | null;
  /** Wave 7: you asked someone something (origin "outgoing"). */
  followUp?: FollowUp | null;
  /** ISO: when it was marked done. Null/absent for open items and for items closed before this existed. */
  closedAt?: string | null;
  /**
   * Wave 8: this item is one whole conversation (DM, group DM or thread), re-analysed by the AI
   * every time the conversation changes. Item id: conversationItemId(ref). Origin stays
   * "direct" (DMs/mentions) or "monitor" (monitored place; monitorId set).
   */
  conversation?: Conversation | null;
  /** Wave 8: per-message item replaced by a conversation item during migration (hidden everywhere). */
  supersededBy?: Id | null;
  /** Wave 11: ISO, first time the user opened it in Monitores ("nuevo" until then). */
  seenAt?: string | null;
  /** Wave 11: the message that started it was posted by a bot (shown with a "bot" tag). */
  fromBot?: boolean;
  /** Wave 12: the flow already handled this "te toca" (its `waitingSince`): never started twice for it. */
  flowFor?: string | null;
  /** Wave 12: the flow could not open the T3 session (short fixed text). Cleared by "Reintentar". */
  flowError?: { at: string; error: string } | null;
  /** Wave 12: ISO, you asked the flow to take this "te toca" from before it was turned on ("Lanzar flujo"). */
  flowQueued?: string | null;
}

// ---- Wave 8: conversations analysed as a whole -----------------------------------------------

/**
 * te_toca: someone needs something from you (state "open").
 * esperas: you asked/promised and are waiting on others (state "waiting", followUp set).
 * resuelto: done — you answered, someone else handled it, or it closed (state "done", autoClosed).
 * info: nothing for you — greetings, thanks, FYI (state "done", autoClosed).
 */
export type ConvStatus = "te_toca" | "esperas" | "resuelto" | "info";

export interface ConvRef {
  accountId: Id;
  /** Stable key of the conversation: DMs/group DMs → placeId ("acc:D123"); threads → `${accountId}:${threadKey}`. */
  key: string;
  kind: "dm" | "group" | "thread";
  /** Connector thread key ("C123:1700.1") — for DMs, of the newest message seen. */
  threadKey: string;
  placeId: Id | null;
}

export interface Conversation {
  ref: ConvRef;
  status: ConvStatus;
  /** 1-2 lines, Spanish: why it is in this state (shown under the title). */
  why: string;
  /** Other people involved: "Daniel", "Nati, Domi". */
  who: string;
  /** Messages read in the last analysis. */
  messages: number;
  /** Newest message seen (any author, yours included) — a different id means "changed, analyse again". */
  lastMessageId: string;
  lastMessageAt: string;
  analyzedAt: string;
  /** Set when the AI closed it by itself ("Se ordenó solo"); null once reopened or closed by the user. */
  autoClosed?: { at: string; reason: string } | null;
  /**
   * Last manual decision. The AI never overrides it until a message newer than `at` arrives
   * (then it analyses again from scratch, with the decision as context).
   */
  userDecision?: { at: string; kind: "done" | "not_mine" | "reopen" } | null;
}

/** Wave 8: "No es para mí…" / "Deshacer" — kept per space and shown to the AI as examples. */
export interface Correction {
  id: Id;
  spaceId: Id;
  at: string;
  /** not_mine: the AI said te_toca, the user disagreed. was_mine: the AI closed it, the user reopened it. */
  kind: "not_mine" | "was_mine";
  /** The user's words (optional, <= 300 chars). */
  reason: string;
  /** What the AI saw/said, short: enough to learn from, never the whole conversation. */
  sample: { who: string; where: string; title: string; text: string };
}

export interface AgentRun {
  adapter: string; // "t3"
  sessionId: string;
  projectName: string;
  status: AgentStatus;
  reply: string | null;
  url: string;
  startedAt: string;
  /** Delivery preferences and turn state for manual tasks and monitors. */
  flow?: FlowRun | null;
}

export interface AgentResult {
  status: string;
  draft?: string;
  followUpMinutes?: number;
}

export interface FlowRun {
  autoSend?: boolean;
  monitorId: Id | null;
  messageId?: string;
  callbackId?: string;
  progress?: string;
  result?: AgentResult;
  resumeAt?: number;
  resumes?: number;
  activating?: boolean;
  delivery?: "sending" | "sent" | "review";
  /** pending: waiting for T3 to end; done: draft written; skipped: no draft (T3 asks or failed, you replied, a draft of yours…); failed: the AI could not write it. */
  draft: "pending" | "done" | "skipped" | "failed";
  /** Short fixed text when skipped or failed. */
  note?: string | null;
}

export type AgentStatus = "working" | "waiting" | "done" | "failed";

export interface AgentProject {
  id: Id;
  adapter: string;
  name: string;
  path: string;
  spaceId: Id | null; // a project belongs to at most one space
}

export interface AgentSession {
  id: Id;
  adapter: string;
  projectId: Id;
  title: string;
  status: AgentStatus;
  lastMessage: string;
  updatedAt: string;
  url: string;
}

// ---- Wave 4: agent sessions grouped by topic ----------------------------------------------

/** What the AI knows about a T3 project, written from its README/CLAUDE.md/AGENTS.md/manifest/PLAN. */
export interface ProjectBrief {
  id: Id; // = projectId
  spaceId: Id;
  /** Hash of the files it was written from; rewritten when it changes. */
  hash: string;
  text: string;
  updatedAt: string;
}

/** One-line reading of a session (fast model). Recomputed when the session's updatedAt changes. */
export interface SessionDigest {
  id: Id; // = sessionId
  spaceId: Id;
  projectId: Id;
  /** The session's updatedAt this digest was made from. */
  sessionUpdatedAt: string;
  summary: string;
  keywords: string[];
  /** Part of the project it touches ("conector Slack", "UI de Ahora"…). */
  area: string;
}

/** A group of sessions on the Agentes canvas. */
export interface Topic {
  id: Id;
  spaceId: Id;
  name: string;
  /** What is being done in this topic (1–2 lines), written by the AI. */
  summary: string;
  /** Pinned topics are never renamed, merged or emptied by the AI. */
  pinned: boolean;
  /** The user renamed it: the AI keeps the name. */
  nameByUser: boolean;
  /** Island position on the canvas (world coordinates). */
  x: number;
  y: number;
  createdAt: string;
  /** Wave 6: the area this topic belongs to (null until grouped). */
  areaId?: Id | null;
  /** Wave 6: the user moved it to this area by hand; the AI never moves it again. */
  areaByUser?: boolean;
}

/** Which topic a session belongs to. `manual` = moved by the user; the AI never moves it again. */
export interface SessionTopic {
  id: Id; // = sessionId
  spaceId: Id;
  topicId: Id;
  manual: boolean;
}

// ---- Wave 5: analysis of stale sessions ------------------------------------------------------

export type AnalysisVerdict = "terminada" | "vigente" | "innecesaria" | "olvidada";

/** Result of analyzing one session older than 1 day, written by an analysis thread in T3. */
export interface SessionAnalysis {
  id: Id; // = sessionId
  spaceId: Id;
  topicId: Id | null;
  verdict: AnalysisVerdict;
  reason: string;
  evidence: string;
  nextStep: string;
  /** The session's updatedAt when analyzed: a newer updatedAt means re-analyze. */
  sessionUpdatedAt: string;
  analyzedAt: string;
  runId: Id;
  /** The user said "Descartar": treat as not needed, hide from attention lists. */
  dismissed: boolean;
}

/** One analysis thread in the space's "<espacio>-analisis" T3 project (one per topic per run). */
export interface AnalysisRun {
  id: Id;
  spaceId: Id;
  topicId: Id | null; // null = "Sin tema"
  threadId: string;
  url: string;
  status: "working" | "done" | "failed";
  sessionIds: string[];
  startedAt: string;
  finishedAt: string | null;
  /** Short reason when failed (never thread contents). */
  error: string | null;
  /** Topic summary returned by the analysis. */
  topicSummary: string | null;
  /** Account (T3 provider instance), model and effort the thread was started with (runs before this field: unknown). */
  model?: { provider: string; model: string; effort?: string };
}

/** Context for the new session of a merge ("Unir… → crear sesión nueva"). */
export interface MergeContext {
  /** "ai": written by a read-only thread in the analysis project; "raw": built from both threads, no AI. */
  mode: "ai" | "raw";
  status: "working" | "done" | "failed";
  threadId: string | null;
  url: string | null;
  startedAt: string;
  title: string;
  text: string;
  /** Short fixed text when failed (never thread contents). */
  error: string | null;
}

/** Two sessions of a space that do the same work, detected by an analysis run. id = "a|b" (sorted). */
export interface SessionDuplicate {
  id: Id;
  spaceId: Id;
  topicId: Id | null;
  a: Id;
  b: Id;
  reason: string;
  /** Proposal of the analysis: session to keep, or null = join both in a new session. */
  keep: Id | null;
  runId: Id;
  detectedAt: string;
  /** open = to review; rejected = "No son lo mismo" (never proposed again); resolved = merged. */
  status: "open" | "rejected" | "resolved";
  context: MergeContext | null;
}

/** A session that was joined into another one ("unida en …"). id = the merged session. */
export interface SessionMerge {
  id: Id;
  spaceId: Id;
  into: Id;
  pairId: Id;
  at: string;
}

/** Per-space analysis settings (stored as a setting, not a doc). */
export interface AnalysisSettings {
  enabled: boolean;
  /** The space's context folder (CLAUDE.md, AGENTS.md, skills). The T3 project lives in an own folder that links to it. */
  contextPath: string | null;
  /** T3 provider instance, model and reasoning effort (omitted = the model's default) the analysis threads use. */
  model: { provider: string; model: string; effort?: string };
  /** T3 project id of "<espacio>-analisis", once created. Excluded from topics. */
  t3ProjectId: string | null;
}

// ---- Wave 6: areas (a level above topics) ----------------------------------------------------

/** A stable group of topics with its own color, e.g. "Scraping y fuentes". 3–6 per space. */
export interface Area {
  id: Id;
  spaceId: Id;
  name: string;
  /** Hex color from a fixed palette, assigned once and kept across runs. */
  color: string;
  /** Pinned areas are never renamed, merged or deleted by the AI. */
  pinned: boolean;
  nameByUser: boolean;
  createdAt: string;
}

// ---- Wave 7: waiting on others ---------------------------------------------------------------

/** A message you sent that asks or requests something, followed until someone answers. */
export interface FollowUp {
  kind: "dm" | "mpim" | "thread";
  /** Who you are waiting on ("Lucas", "Javier, Ana", "#scrapers"). */
  who: string;
  /** Your message (mrkdwn with labels, like Message.text). */
  sentText: string;
  sentAt: string;
  /** When to tell you "sin respuesta" (sentAt + the space's business-hours deadline). */
  dueAt: string;
  /** "esperando" → "respondio" (someone else wrote after you) | "vencido" (past dueAt, no answer). */
  status: "esperando" | "respondio" | "vencido";
  /** The first answer, when status is "respondio". */
  reply?: Message | null;
}

// ---- Uso: how much AI Self Manager consumes ----------------------------------------------------

/** One AI call (CLI) or one T3 thread, recorded locally. NEVER holds prompt or response text. */
export interface UsageEvent {
  id: Id;
  /** null = not tied to a space (global). */
  spaceId: Id | null;
  at: string;
  source: "cli" | "t3";
  /** "classify", "analysis", "mergeContext", "mergeSession"… (see usage.ts). */
  operation: string;
  /** "claude" | "codex" for CLI calls; the T3 provider instance id for threads. */
  provider: string;
  /** Config folder (CLI) or T3 instance display name; null when unknown. */
  account: string | null;
  model: string | null;
  effort: string | null;
  tier: "fast" | "smart" | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  ok: boolean;
  /** Short fixed text only. */
  error: string | null;
  threadId: string | null;
  url: string | null;
}

/** What a T3 thread reports in its provider log (best effort; every field may be missing). */
export interface ThreadUsage {
  costUsd: number | null;
  durationMs: number | null;
  numTurns: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  model: string | null;
  /** T3 provider instance (account) the thread ran with, from the log's provider session id. */
  provider?: string | null;
}

/** Existing conversations that can be resumed without replacing a session or an active follow-up. */
export function canActivateFollowUp(item: Item): boolean {
  const run = item.agentRun;
  return !!item.message && !!item.conversation && !item.supersededBy && item.state === "open" &&
    item.conversation.status === "te_toca" && run?.status === "done" && !run.flow?.resumeAt &&
    run.flow?.draft !== "pending" && run.flow?.delivery !== "sending" && !item.flowQueued &&
    (!run.flow?.messageId || run.flow.messageId === item.message.id);
}
