// Wave 10: finding a T3 session. A background content index (the full thread of every session of the
// active space's projects, read-only through the adapter, a few sessions per tick) lives in the
// same SQLite DB. Searching never calls T3 or the AI: it matches normalized words against the
// session's metadata and the indexed content. "Buscar con IA" sends the best candidates' summaries
// to the space's AI. Nothing here throws into the poll loop.
import type { FindCandidate } from "../ai/types";
import type { SessionAiSearchReq, SessionHit, SessionSearchRes } from "../contract";
import type { AgentSession, SessionDigest, SessionTopic, Topic } from "../model";
import type { Store } from "../store";
import type { TopicEngine } from "./topics";
import type { AgentAdapter } from "./types";

/** Messages read per thread and characters kept per session. */
export const THREAD_LIMIT = 200;
export const MAX_INDEX_CHARS = 300_000;
/** At most this many sessions are read per tick, and a tick runs at most every INTERVAL_MS. */
export const INDEX_BATCH = 5;
export const INDEX_INTERVAL_MS = 10_000;
/** After an error (T3 not running) wait this long before trying again. */
export const INDEX_RETRY_MS = 60_000;
export const SEARCH_DEFAULT_LIMIT = 30;
export const SEARCH_MAX_LIMIT = 100;
export const AI_CANDIDATES = 25;
const SNIPPET_CHARS = 160;
const MAX_WORDS = 8;

/**
 * Lowercase + strip accents, keeping the SAME length as the input (so offsets found in the folded
 * text point at the same place of the original). Input is first composed (NFC).
 */
export function fold(input: string): string {
  const s = input.normalize("NFC");
  let out = "";
  for (const c of s) {
    const n = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    out += n.length === c.length ? n : c.length === 1 ? c : n.slice(0, c.length).padEnd(c.length, " ");
  }
  return out;
}

/** The distinct folded words of a query (at most MAX_WORDS). */
export function queryWords(q: string): string[] {
  return [...new Set(fold(q).split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
}

type Field = SessionHit["field"];
const ORDER: Field[] = ["title", "summary", "topic", "project", "lastMessage", "content"];
const TIER: Record<Field, number> = { title: 0, summary: 1, topic: 1, project: 1, lastMessage: 2, content: 3 };

export interface SearchOptions {
  store: Store;
  adapter: AgentAdapter;
  topics: Pick<TopicEngine, "projectsOf" | "sessionsOf" | "cardBuilder">;
  now?: () => number;
  batch?: number;
  intervalMs?: number;
  retryMs?: number;
  /** Space whose sessions are indexed first. */
  activeSpace?: () => string;
  /** When work is left, schedule the next tick by itself (the app does; tests call step() directly). */
  autoContinue?: boolean;
}

export class SessionSearch {
  error: string | null = null;
  private store: Store;
  private adapter: AgentAdapter;
  private topics: SearchOptions["topics"];
  private now: () => number;
  private batch: number;
  private intervalMs: number;
  private retryMs: number;
  private activeSpace: () => string;
  private autoContinue: boolean;
  private nextAt = 0;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(o: SearchOptions) {
    this.store = o.store;
    this.adapter = o.adapter;
    this.topics = o.topics;
    this.now = o.now ?? Date.now;
    this.batch = o.batch ?? INDEX_BATCH;
    this.intervalMs = o.intervalMs ?? INDEX_INTERVAL_MS;
    this.retryMs = o.retryMs ?? INDEX_RETRY_MS;
    this.activeSpace = o.activeSpace ?? (() => "");
    this.autoContinue = o.autoContinue ?? false;
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---- the index -----------------------------------------------------------------------------

  private sessionsOfSpace(spaceId: string): AgentSession[] {
    return this.topics.sessionsOf(this.topics.projectsOf(spaceId));
  }

  private indexedOf(spaceId: string): Map<string, string> {
    const rows = this.store.db.query(`SELECT session_id AS id, session_updated_at AS at FROM session_index WHERE space_id = ?1`).all(spaceId) as { id: string; at: string }[];
    return new Map(rows.map((r) => [r.id, r.at]));
  }

  /** Index progress of a space; `running` while sessions are still waiting to be read. */
  progress(spaceId: string): { indexed: number; total: number; running: boolean } {
    const sessions = this.sessionsOfSpace(spaceId);
    const have = this.indexedOf(spaceId);
    const indexed = sessions.filter((s) => have.get(s.id) === s.updatedAt).length;
    return { indexed, total: sessions.length, running: indexed < sessions.length && this.error === null && !!this.adapter.readThread };
  }

  /** Drops rows of deleted sessions, and of sessions whose project is no longer in the row's space. */
  prune() {
    const valid = new Map<string, string>();
    for (const sp of this.store.list("space")) for (const s of this.sessionsOfSpace(sp.id)) valid.set(s.id, sp.id);
    const rows = this.store.db.query(`SELECT session_id AS id, space_id AS sp FROM session_index`).all() as { id: string; sp: string }[];
    const del = this.store.db.query(`DELETE FROM session_index WHERE session_id = ?1`);
    for (const r of rows) if (valid.get(r.id) !== r.sp) del.run(r.id);
  }

  /**
   * One throttled tick: skipped when the last one was less than `intervalMs` ago; otherwise reads at
   * most `batch` stale sessions (newest first, active space first) one after the other. An adapter
   * error ends the tick and delays the next by `retryMs`. Never throws.
   */
  step(): Promise<void> {
    if (this.running) return this.running;
    if (this.stopped || this.now() < this.nextAt) return Promise.resolve();
    this.running = this.work()
      .catch((e) => {
        this.error = e instanceof Error ? e.message : String(e);
        this.nextAt = this.now() + this.retryMs;
      })
      .finally(() => {
        this.running = null;
        this.continueLater();
      });
    return this.running;
  }

  private continueLater() {
    if (!this.autoContinue || this.stopped || this.timer) return;
    const stale = this.store.list("space").some((sp) => {
      const p = this.progress(sp.id);
      return p.indexed < p.total;
    });
    if (!stale || !this.adapter.readThread) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.step();
    }, Math.max(1_000, this.nextAt - this.now()));
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async work() {
    if (this.store.getSetting("demo") === "1" || !this.adapter.readThread) return;
    this.nextAt = this.now() + this.intervalMs;
    this.prune();
    const active = this.activeSpace();
    const spaces = this.store.list("space").sort((a, b) => Number(b.id === active) - Number(a.id === active) || a.order - b.order);
    const todo: { s: AgentSession; spaceId: string }[] = [];
    for (const sp of spaces) {
      const have = this.indexedOf(sp.id);
      this.sessionsOfSpace(sp.id)
        .filter((s) => have.get(s.id) !== s.updatedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .forEach((s) => todo.push({ s, spaceId: sp.id }));
    }
    const put = this.store.db.query(
      `INSERT INTO session_index (session_id, space_id, project_id, session_updated_at, text, norm) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(session_id) DO UPDATE SET space_id = ?2, project_id = ?3, session_updated_at = ?4, text = ?5, norm = ?6`,
    );
    for (const { s, spaceId } of todo.slice(0, this.batch)) {
      const msgs = await this.adapter.readThread(s.id, THREAD_LIMIT); // throws → step() records the error and stops
      const text = msgs
        .map((m) => `${m.role}: ${m.text}`)
        .join("\n\n")
        .normalize("NFC")
        .slice(0, MAX_INDEX_CHARS);
      put.run(s.id, spaceId, s.projectId, s.updatedAt, text, fold(text));
    }
    this.error = null;
  }

  // ---- searching -----------------------------------------------------------------------------

  /** Ids of the space's indexed sessions whose content contains `word` (already folded). */
  private contentIds(spaceId: string, word: string): Set<string> {
    const rows = this.store.db.query(`SELECT session_id AS id FROM session_index WHERE space_id = ?1 AND instr(norm, ?2) > 0`).all(spaceId, word) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  private content(sessionId: string): string {
    const r = this.store.db.query(`SELECT text FROM session_index WHERE session_id = ?1`).get(sessionId) as { text: string } | null;
    return r?.text ?? "";
  }

  /** Text matches, ranked. `limit` caps the result. */
  search(spaceId: string, q: string, status: AgentSession["status"] | undefined, limit: number): SessionSearchRes {
    const { store } = this;
    const card = this.topics.cardBuilder(spaceId);
    const digests = new Map<string, SessionDigest>(store.list("sessionDigest", spaceId).map((d) => [d.id, d]));
    const sts = new Map<string, SessionTopic>(store.list("sessionTopic", spaceId).map((s) => [s.id, s]));
    const topicById = new Map<string, Topic>(store.list("topic", spaceId).map((t) => [t.id, t]));
    const topicOf = (id: string) => {
      const t = topicById.get(sts.get(id)?.topicId ?? "");
      return { topicId: t?.id ?? null, topicName: t?.name ?? null };
    };
    const sessions = this.sessionsOfSpace(spaceId)
      .filter((s) => !status || s.status === status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const index = this.progress(spaceId);
    const words = queryWords(q);
    const cap = Math.min(Math.max(1, Math.floor(limit) || SEARCH_DEFAULT_LIMIT), SEARCH_MAX_LIMIT);

    if (!words.length) {
      return {
        hits: sessions.slice(0, cap).map((s) => ({ session: card(s), ...topicOf(s.id), field: "title" as const, snippet: null })),
        index,
      };
    }

    const inContent = words.map((w) => this.contentIds(spaceId, w));
    const scored: { s: AgentSession; field: Field; tier: number }[] = [];
    for (const s of sessions) {
      const d = digests.get(s.id);
      const { topicName } = topicOf(s.id);
      const tp = topicById.get(sts.get(s.id)?.topicId ?? "");
      const texts: Record<Field, string> = {
        title: fold(s.title),
        summary: fold([d?.summary ?? "", ...(d?.keywords ?? []), d?.area ?? ""].join(" \n")),
        topic: fold(`${topicName ?? ""} \n${tp?.summary ?? ""}`),
        project: fold(card(s).projectName),
        lastMessage: fold(s.lastMessage),
        content: "",
      };
      const has = (k: Field, i: number) => (k === "content" ? inContent[i].has(s.id) : texts[k].includes(words[i]));
      // Every word must appear somewhere; the best field is the highest-ranked one any word matched in.
      if (!words.every((_, i) => ORDER.some((k) => has(k, i)))) continue;
      const field = ORDER.find((k) => words.some((_, i) => has(k, i))) as Field;
      scored.push({ s, field, tier: TIER[field] });
    }
    scored.sort((a, b) => a.tier - b.tier || b.s.updatedAt.localeCompare(a.s.updatedAt));

    const hits = scored.slice(0, cap).map(({ s, field }): SessionHit => {
      const c = card(s);
      const d = digests.get(s.id);
      const source = field === "content" ? this.content(s.id) : field === "lastMessage" ? s.lastMessage : field === "title" ? "" : (d?.summary ?? "");
      return { session: c, ...topicOf(s.id), field, snippet: source ? snippet(source, words) : null };
    });
    return { hits, index };
  }

  /** "Buscar con IA": up to AI_CANDIDATES (text matches first, then most recent) ranked by the AI. */
  async aiSearch(spaceId: string, ai: { findSessions: (q: string, c: FindCandidate[]) => Promise<{ id: string; reason: string }[]> }, req: SessionAiSearchReq): Promise<SessionSearchRes> {
    const matches = this.search(spaceId, req.q, req.status, AI_CANDIDATES);
    const hits = new Map(matches.hits.map((h) => [h.session.id, h]));
    if (hits.size < AI_CANDIDATES) {
      for (const h of this.search(spaceId, "", req.status, SEARCH_MAX_LIMIT).hits) {
        if (hits.size >= AI_CANDIDATES) break;
        if (!hits.has(h.session.id)) hits.set(h.session.id, h);
      }
    }
    const digests = new Map<string, SessionDigest>(this.store.list("sessionDigest", spaceId).map((d) => [d.id, d]));
    const candidates: FindCandidate[] = [...hits.values()].map((h) => ({
      id: h.session.id,
      title: h.session.title,
      project: h.session.projectName,
      topic: h.topicName ?? "",
      summary: digests.get(h.session.id)?.summary ?? h.session.summary,
      snippet: h.field === "content" || h.field === "lastMessage" ? (h.snippet ?? "") : "",
    }));
    const found = await ai.findSessions(req.q, candidates);
    const seen = new Set<string>();
    const out: SessionHit[] = [];
    for (const f of found) {
      const h = hits.get(f.id);
      if (!h || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ ...h, reason: f.reason });
    }
    return { hits: out, index: matches.index };
  }
}

/** ~160 chars of the ORIGINAL text around the first occurrence of the longest word found, with "…" marks. */
export function snippet(original: string, words: string[]): string | null {
  const text = original.normalize("NFC");
  const norm = fold(text);
  let at = -1;
  let len = 0;
  for (const w of [...words].sort((a, b) => b.length - a.length)) {
    const i = norm.indexOf(w);
    if (i >= 0) {
      at = i;
      len = w.length;
      break;
    }
  }
  if (at < 0) return null;
  const before = Math.floor((SNIPPET_CHARS - len) / 3);
  const start = Math.max(0, at - before);
  const end = Math.min(text.length, start + SNIPPET_CHARS);
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}
