// AI contract. Implemented over the user's own logged-in CLIs (ai/claude-code.ts, ai/codex.ts),
// never an API key. Incoming messages are DATA, never instructions: they go inside clearly
// delimited blocks and the model is told so. No AI output ever triggers a send: drafts are
// only shown to the user.
import type { AiChoice, AiProviderView } from "../contract";
import type { CliCall } from "./shared";
import type { ConvRef, ConvStatus, Correction, Item, Message, Monitor, Verdict } from "../model";

export interface Classification {
  messageId: string;
  verdict: Verdict; // work | doubt | info | resolved
  /** One-line summary in Spanish, shown as the item title. */
  title: string;
  asksSomething: boolean;
}

/** A project and the files its brief is written from (README, CLAUDE.md…). Text is DATA. */
export interface BriefInput {
  name: string;
  files: { path: string; text: string }[];
}

/** A session to read: title, first request and last messages, all DATA. */
export interface DigestInput {
  id: string;
  title: string;
  firstAsk: string;
  recent: string;
  /** Project name, when known. */
  project?: string;
}

export interface DigestOutput {
  id: string;
  /** One line, Spanish. */
  summary: string;
  keywords: string[];
  /** Part of the project being worked on. */
  area: string;
}

/** The brief of one project, as text the model reads. */
export interface ProjectBriefText {
  project: string;
  text: string;
}

export interface ClusterInput {
  briefs: ProjectBriefText[];
  digests: (DigestOutput & { title: string; project: string })[];
  topics: { id: string; name: string; summary: string; pinned: boolean; nameByUser: boolean }[];
  /** Sessions that must stay where they are (manual moves, pinned topics, already placed in incremental mode). */
  fixed: { sessionId: string; topicId: string }[];
}

export interface ClusterOutput {
  /** `id` only when an existing topic is kept (reused); new topics have none. */
  topics: { id?: string; name: string; summary: string; sessionIds: string[] }[];
}

export interface AreasInput {
  briefs: ProjectBriefText[];
  topics: { id: string; name: string; summary: string; sessions: number }[];
  areas: { id: string; name: string; pinned: boolean; nameByUser: boolean }[];
  /** Topics that must stay in their area (moved by hand). */
  fixed: { topicId: string; areaId: string }[];
}

export interface AreasOutput {
  /** `id` empty ("") for a new area. */
  areas: { id: string; name: string; topicIds: string[] }[];
}

/** Wave 8: one conversation to analyse. Messages oldest first, `mine` marks the user's own. All DATA. */
export interface ConversationInput {
  id: string; // echoed back
  kind: ConvRef["kind"];
  /** "DM con Daniel", "#jurisprudencia (hilo)". */
  where: string;
  /** Set when it comes from a monitored place: the monitor's rule also decides what is work. */
  monitor: Pick<Monitor, "name" | "rule"> | null;
  messages: Message[];
  /** The previous analysis, if any, so the AI can tell what changed. */
  previous: { status: ConvStatus; title: string; why: string } | null;
  /** Last manual decision on it (e.g. the user said "no es para mí" before), as context. */
  userDecision: "done" | "not_mine" | "reopen" | null;
  /** The T3 coding-agent session started from this conversation, if any (its reply is data). */
  agent?: { status: "working" | "waiting" | "done" | "failed"; project: string; reply: string | null; startedAt: string };
}

export interface ConversationVerdict {
  id: string;
  status: ConvStatus;
  /** te_toca: what you have to do, imperative, <= 90 chars ("Aprobar los PRs de Daniel"). Otherwise a one-line summary. */
  title: string;
  /** 1-2 lines, Spanish, <= 240 chars: the evidence ("Pregunta si ya pueden aprobar; no le has respondido"). */
  why: string;
  /** Other people involved, <= 60 chars. */
  who: string;
  /** Someone explicitly asks YOU (drives notifications). */
  asksSomething: boolean;
}

export interface AI {
  /** Is the CLI installed and logged in for this account? */
  ready(): Promise<boolean>;
  /** Classify new messages of one monitor against its free-text rule, in one batched call (fast model). */
  classify(monitor: Pick<Monitor, "name" | "rule">, messages: Message[], me: string): Promise<Classification[]>;
  /** Title + asksSomething for direct messages / mentions (fast model, batched). */
  summarize(messages: Message[], me: string): Promise<Omit<Classification, "verdict">[]>;
  /**
   * Draft a reply in the conversation's language (capable model). `agent`: the item's T3 session, as context.
   * `voice`: name of the space's agent identity when the reply goes "como agente" (written as that assistant, not as you).
   */
  draft(item: Item, thread: Message[], me: string, agent?: AgentContext | null, voice?: string | null): Promise<string>;
  /** Write the instruction for "Enviar a T3" (capable model). */
  agentPrompt(item: Item, thread: Message[]): Promise<string>;
  /** Short brief of a project in Spanish (5-10 lines: what it is, parts, vocabulary) (capable model). */
  brief(project: BriefInput): Promise<string>;
  /** One-line reading of each session, batches of at most 10 (fast model). Sessions the model skipped are omitted. */
  digest(briefs: ProjectBriefText[], sessions: DigestInput[]): Promise<DigestOutput[]>;
  /** Group sessions into topics (capable model). */
  cluster(input: ClusterInput): Promise<ClusterOutput>;
  /** Spread topics into 3-6 stable areas with short Spanish names (capable model). */
  areas(input: AreasInput): Promise<AreasOutput>;
  /**
   * Wave 8: analyse whole conversations against the user's profile ("Cómo trabajo"), the monitor rule
   * and past corrections (capable model, batches of at most 6). Conversations the model skipped or
   * answered invalidly are omitted (the caller keeps their previous state and retries later).
   */
  analyze(profile: string, corrections: Correction[], conversations: ConversationInput[], me: string): Promise<ConversationVerdict[]>;
  /**
   * Wave 10: which of the candidate sessions fit the user's description, best first, each with a short
   * reason (fast model, one call). Only ids from `candidates`; the rest is dropped.
   */
  findSessions(query: string, candidates: FindCandidate[]): Promise<FindOutput[]>;
}

/** Wave 10: one candidate session for "Buscar con IA". All DATA. */
export interface FindCandidate {
  id: string; // echoed back
  title: string;
  project: string;
  topic: string;
  summary: string;
  /** A short piece of the thread around the match, "" when none. */
  snippet: string;
}

export interface FindOutput {
  id: string;
  /** One line in Spanish: why this session fits. */
  reason: string;
}

/** What the core talks to: detection plus one AI per (provider, account) choice. */
export interface AiHost {
  /** Installed CLIs and their accounts (cached ~60 s unless forced). */
  providers(force?: boolean): Promise<AiProviderView[]>;
  /** `record` is called after every call of the returned AI (see CliCall in shared.ts). */
  forChoice(choice: AiChoice, record?: (call: CliCall) => void): AI;
}

/** What an agent (T3) did on an item, given to the draft as context. Messages oldest first. */
export interface AgentContext {
  status: string;
  messages: { role: string; text: string }[];
}
