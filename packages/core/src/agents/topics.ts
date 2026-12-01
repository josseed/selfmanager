// Groups the active space's agent sessions into topics (Ola 4). Three read-only steps over
// the user's own AI: a brief per project (from a few files), a one-line digest per session,
// and the grouping itself. What the user fixed always wins: pinned topics, names the user
// typed and sessions moved by hand are never touched by the AI. Errors end up in
// `progress.error`; nothing here throws into the poll loop, and nothing logs file or
// session contents.
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { AIError } from "../ai/shared";
import { MAX_FILE, MAX_FILES_TOTAL, MAX_SESSION_TEXT } from "../ai/prompts";
import type { AI } from "../ai/types";
import type { AgentMap, AreaUpdateReq, AreaView, DuplicateView, MapProgress, SessionCard, TopicUpdateReq, TopicView } from "../contract";
import type { AgentProject, AgentSession, Area, AnalysisRun, SessionAnalysis, SessionDigest, Topic } from "../model";
import type { Store } from "../store";
import { analysisProjectIds, buildAnalysisView, loadQueue, parseEntry, type AnalysisEngine } from "./analysis";
import type { AgentAdapter } from "./types";

export const NO_AI_MESSAGE = "Elige una IA en Ajustes para ordenar las sesiones";
const GENERIC_ERROR = "No se pudieron ordenar las sesiones";

export const WINDOW_DAYS = 30;
export const DIGEST_BATCH = 10;
const THREAD_MESSAGES = 20;
const RECENT_MESSAGES = 4;

/** Island grid: islands are ~250 px wide. */
export const GRID_X = 290;
export const GRID_Y = 360;
const GRID_COLS = 4;
const ISLAND_W = 250;

/** Files a project brief is written from (README* is added by name lookup). */
const BRIEF_FILES = ["CLAUDE.md", "AGENTS.md", "package.json", "Cargo.toml", "pyproject.toml", "docs/PLAN.md"];

export type RunMode = "incremental" | "full";

export interface TopicEngineOptions {
  store: Store;
  adapter: AgentAdapter;
  /** The usable AI of a space, or null (none chosen, not ready, demo). Must not throw. */
  ai: (spaceId: string) => Promise<AI | null>;
  /** Wait after the sync notices changes before an automatic run. */
  debounceMs?: number;
  windowDays?: number;
  now?: () => number;
  /** Wave 5: told when a run ends (to launch due analyses) and asked for the analysis view of the map. */
  analysis?: AnalysisEngine;
}

/** Fixed palette of area colors; an area keeps the one it got. */
export const AREA_PALETTE = ["#5e9cf0", "#4cb782", "#a78bfa", "#f0b35e", "#e879a6", "#45b5c4", "#d9725b", "#8fb35e"];

/** Next palette color not used by the given areas; when all are used, wraps around by count. */
export function nextAreaColor(used: string[]): string {
  return AREA_PALETTE.find((c) => !used.includes(c)) ?? AREA_PALETTE[used.length % AREA_PALETTE.length];
}

/**
 * Pulse of a topic: how much it needs you. Higher = earlier in the map.
 *   attention = not-dismissed "olvidada" analyses + sessions waiting + sessions failed
 *   working   = sessions working
 *   hours     = hours since the newest session's updatedAt
 *   score     = attention*1000 + working*100 + max(0, 72 - hours) + sessions*0.5
 * so attention beats working, which beats recent activity, which beats size.
 */
export function topicPulse(cards: SessionCard[], nowMs: number): number {
  let attention = 0;
  let working = 0;
  let newest = 0;
  for (const c of cards) {
    if (c.analysis?.verdict === "olvidada" && !c.analysis.dismissed) attention++;
    if (c.status === "waiting" || c.status === "failed") attention++;
    if (c.status === "working") working++;
    const at = Date.parse(c.updatedAt);
    if (!Number.isNaN(at) && at > newest) newest = at;
  }
  const hours = newest ? Math.max(0, (nowMs - newest) / 3_600_000) : Infinity;
  return attention * 1000 + working * 100 + Math.max(0, 72 - hours) + cards.length * 0.5;
}

/** Pulse of an area: its hottest topic plus a tenth of all of them. */
export function areaPulse(topicPulses: number[]): number {
  return topicPulses.length ? Math.max(...topicPulses) + 0.1 * topicPulses.reduce((a, b) => a + b, 0) : 0;
}

const idle = (): MapProgress => ({ phase: "idle", done: 0, total: 0, error: null, lastRunAt: null });

/** Reads up to `max` bytes of a file as text; null if it looks binary. */
function readHead(path: string, size: number, max: number): string | null {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(Math.min(size, max));
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString("utf8");
    return text.includes("\u0000") ? null : text;
  } finally {
    closeSync(fd);
  }
}

/**
 * The brief files of a project folder: only regular files whose real path stays inside the
 * folder (symlinks pointing out are skipped), each capped at 8 KB and all at 24 KB. Read-only.
 */
export function readProjectFiles(dir: string): { path: string; text: string }[] {
  let root: string;
  try {
    root = realpathSync(dir);
  } catch {
    return [];
  }
  let readmes: string[] = [];
  try {
    readmes = readdirSync(root).filter((n) => /^readme(\.[a-z0-9]+)?$/i.test(n)).sort().slice(0, 2);
  } catch {
    readmes = [];
  }
  const out: { path: string; text: string }[] = [];
  let left = MAX_FILES_TOTAL;
  for (const rel of [...readmes, ...BRIEF_FILES]) {
    if (left <= 0) break;
    try {
      const real = realpathSync(join(root, rel));
      if (!real.startsWith(root + sep)) continue;
      const st = statSync(real);
      if (!st.isFile()) continue;
      const text = readHead(real, st.size, Math.min(MAX_FILE, left));
      if (text === null || !text.trim()) continue;
      out.push({ path: rel, text });
      left -= text.length;
    } catch {
      /* missing or unreadable: skip */
    }
  }
  return out;
}

const hashFiles = (files: { path: string; text: string }[]) =>
  createHash("sha256").update(files.map((f) => `${f.path}\u0000${f.text}`).join("\u0001")).digest("hex");

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** First free cell of the island grid (row-major), given the islands already placed. */
export function freeSpot(taken: { x: number; y: number }[]): { x: number; y: number } {
  for (let i = 0; ; i++) {
    const x = (i % GRID_COLS) * GRID_X;
    const y = Math.floor(i / GRID_COLS) * GRID_Y;
    if (!taken.some((t) => Math.abs(t.x - x) < ISLAND_W && Math.abs(t.y - y) < GRID_Y)) return { x, y };
  }
}

export class TopicEngine {
  private progresses = new Map<string, MapProgress>();
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private store: Store;
  private adapter: AgentAdapter;
  private aiFor: TopicEngineOptions["ai"];
  private debounceMs: number;
  private windowMs: number;
  private now: () => number;
  private analysis: AnalysisEngine | null;

  constructor(o: TopicEngineOptions) {
    this.store = o.store;
    this.adapter = o.adapter;
    this.aiFor = o.ai;
    this.debounceMs = o.debounceMs ?? 20_000;
    this.windowMs = (o.windowDays ?? WINDOW_DAYS) * 86_400_000;
    this.now = o.now ?? Date.now;
    this.analysis = o.analysis ?? null;
  }

  // ---- progress and scheduling ---------------------------------------------------------------

  progress(spaceId: string): MapProgress {
    return { ...(this.progresses.get(spaceId) ?? idle()) };
  }

  isRunning(spaceId: string): boolean {
    return this.running.has(spaceId);
  }

  stop() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers.clear();
  }

  /** The sync saw new or changed sessions of this space: run incrementally soon, if its AI is ready. */
  notifyChanged(spaceId: string) {
    const prev = this.timers.get(spaceId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.timers.delete(spaceId);
      void this.aiFor(spaceId)
        .then((ai) => (ai ? this.start(spaceId, "incremental") : undefined))
        .catch(() => undefined);
    }, this.debounceMs);
    (t as { unref?: () => void }).unref?.();
    this.timers.set(spaceId, t);
  }

  /** Starts a run in the background unless one is already going (then a rerun is queued). Never rejects. */
  start(spaceId: string, mode: RunMode): Promise<void> {
    const cur = this.running.get(spaceId);
    if (cur) {
      if (mode === "incremental") this.again.add(spaceId);
      return cur;
    }
    this.set(spaceId, { phase: "briefing", done: 0, total: 0, error: null });
    const p = this.loop(spaceId, mode).finally(() => this.running.delete(spaceId));
    this.running.set(spaceId, p);
    return p;
  }

  private async loop(spaceId: string, mode: RunMode) {
    await this.run(spaceId, mode);
    while (this.again.delete(spaceId)) await this.run(spaceId, "incremental");
  }

  private set(spaceId: string, patch: Partial<MapProgress>) {
    this.progresses.set(spaceId, { ...(this.progresses.get(spaceId) ?? idle()), ...patch });
  }

  // ---- the run -------------------------------------------------------------------------------

  projectsOf(spaceId: string): AgentProject[] {
    const hidden = analysisProjectIds(this.store); // the "<espacio>-analisis" project is not a topic source
    return this.store.list("agentProject").filter((p) => p.spaceId === spaceId && !hidden.has(p.id));
  }

  sessionsOf(projects: AgentProject[]): AgentSession[] {
    const ids = new Set(projects.map((p) => p.id));
    return this.store.list("agentSession").filter((s) => ids.has(s.projectId));
  }

  private async run(spaceId: string, mode: RunMode) {
    try {
      const ai = await this.aiFor(spaceId);
      if (!ai) {
        this.set(spaceId, { phase: "idle", done: 0, total: 0, error: NO_AI_MESSAGE });
        return;
      }
      this.set(spaceId, { error: null });
      this.cleanup(spaceId);
      await this.briefs(spaceId, ai);
      await this.digests(spaceId, ai);
      await this.group(spaceId, ai, mode);
      this.set(spaceId, { phase: "idle", done: 0, total: 0, error: null, lastRunAt: new Date(this.now()).toISOString() });
      void this.analysis?.afterTopics(spaceId);
    } catch (e) {
      this.set(spaceId, { phase: "idle", done: 0, total: 0, error: e instanceof AIError ? e.message : GENERIC_ERROR });
    }
  }

  /** 1. A brief per project, rewritten only when the hash of its files changes. */
  private async briefs(spaceId: string, ai: AI) {
    const projects = this.projectsOf(spaceId);
    this.set(spaceId, { phase: "briefing", done: 0, total: projects.length });
    for (const p of projects) {
      const files = readProjectFiles(p.path);
      const hash = hashFiles(files);
      const cur = this.store.get("projectBrief", p.id);
      if (cur && cur.hash === hash) {
        if (cur.spaceId !== spaceId) this.store.put("projectBrief", { ...cur, spaceId });
      } else {
        const text = files.length ? await ai.brief({ name: p.name, files }) : "";
        this.store.put("projectBrief", { id: p.id, spaceId, hash, text, updatedAt: new Date(this.now()).toISOString() });
      }
      this.set(spaceId, { done: this.progress(spaceId).done + 1 });
    }
  }

  private briefTexts(projects: AgentProject[]) {
    return projects.flatMap((p) => {
      const b = this.store.get("projectBrief", p.id);
      return b?.text ? [{ project: p.name, text: b.text }] : [];
    });
  }

  private inWindow(s: AgentSession): boolean {
    const at = Date.parse(s.updatedAt);
    return !Number.isNaN(at) && at >= this.now() - this.windowMs;
  }

  /** Sessions the user sent to "Sin tema" by hand: the AI leaves them alone. */
  private unsortedByUser(spaceId: string): Set<string> {
    return new Set(this.store.list("sessionTopic", spaceId).filter((s) => s.manual && s.topicId === "").map((s) => s.id));
  }

  private async thread(s: AgentSession): Promise<{ firstAsk: string; recent: string }> {
    const fallback = { firstAsk: s.title, recent: s.lastMessage };
    if (!this.adapter.readThread) return fallback;
    try {
      const msgs = (await this.adapter.readThread(s.id, THREAD_MESSAGES)).filter((m) => m.text.trim());
      if (!msgs.length) return fallback;
      const first = msgs.find((m) => m.role === "user") ?? msgs[0];
      const recent = msgs.slice(-RECENT_MESSAGES).map((m) => `${m.role}: ${m.text}`).join("\n");
      return { firstAsk: clip(first.text, 1000), recent: clip(recent, MAX_SESSION_TEXT) };
    } catch {
      return fallback;
    }
  }

  /** 2. A digest per session of the last 30 days whose updatedAt changed since its digest. */
  private async digests(spaceId: string, ai: AI) {
    const projects = this.projectsOf(spaceId);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const skip = this.unsortedByUser(spaceId);
    const todo = this.sessionsOf(projects)
      .filter((s) => this.inWindow(s) && !skip.has(s.id))
      .filter((s) => this.store.get("sessionDigest", s.id)?.sessionUpdatedAt !== s.updatedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    this.set(spaceId, { phase: "reading", done: 0, total: todo.length });
    const briefs = this.briefTexts(projects);
    for (let i = 0; i < todo.length; i += DIGEST_BATCH) {
      const batch = todo.slice(i, i + DIGEST_BATCH);
      const inputs = [];
      for (const s of batch) inputs.push({ id: s.id, title: s.title, ...(await this.thread(s)), project: names.get(s.projectId) });
      const got = new Map((await ai.digest(briefs, inputs)).map((d) => [d.id, d]));
      for (const s of batch) {
        const d = got.get(s.id);
        if (!d) continue; // skipped by the model: tried again next run
        this.store.put("sessionDigest", {
          id: s.id, spaceId, projectId: s.projectId, sessionUpdatedAt: s.updatedAt, summary: d.summary, keywords: d.keywords, area: d.area,
        });
      }
      this.set(spaceId, { done: this.progress(spaceId).done + batch.length });
    }
  }

  /** 3. Topics. Incremental: only when digested sessions have no topic yet. Full: regroup everything. */
  private async group(spaceId: string, ai: AI, mode: RunMode) {
    const projects = this.projectsOf(spaceId);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const skip = this.unsortedByUser(spaceId);
    const assigned = new Map(this.store.list("sessionTopic", spaceId).map((s) => [s.id, s]));
    const eligible = this.sessionsOf(projects).filter((s) => {
      if (skip.has(s.id)) return false;
      const d = this.store.get("sessionDigest", s.id);
      return Boolean(d) && (this.inWindow(s) || assigned.has(s.id));
    });
    if (!(mode === "incremental" && !eligible.some((s) => !assigned.has(s.id))) && eligible.length) {
      await this.cluster(spaceId, ai, mode, projects, names, eligible, assigned);
    }
    await this.areas(spaceId, ai, projects);
  }

  private async cluster(
    spaceId: string, ai: AI, mode: RunMode, projects: AgentProject[], names: Map<string, string>,
    eligible: AgentSession[], assigned: Map<string, { id: string; topicId: string; manual: boolean }>,
  ) {
    const topics = this.store.list("topic", spaceId);
    const pinned = new Set(topics.filter((t) => t.pinned).map((t) => t.id));
    const known = new Set(topics.map((t) => t.id));
    const fixed = [...assigned.values()]
      .filter((a) => known.has(a.topicId) && eligible.some((s) => s.id === a.id))
      .filter((a) => mode === "incremental" || a.manual || pinned.has(a.topicId))
      .map((a) => ({ sessionId: a.id, topicId: a.topicId }));

    this.set(spaceId, { phase: "grouping", done: 0, total: 1 });
    const digests = eligible.map((s) => {
      const d = this.store.get("sessionDigest", s.id)!;
      return { id: s.id, title: s.title, project: names.get(s.projectId) ?? "", summary: d.summary, keywords: d.keywords, area: d.area };
    });
    const out = await ai.cluster({
      briefs: this.briefTexts(projects),
      digests,
      topics: topics.map((t) => ({ id: t.id, name: t.name, summary: t.summary, pinned: t.pinned, nameByUser: t.nameByUser })),
      fixed,
    });
    this.apply(spaceId, out.topics, new Set(eligible.map((s) => s.id)), mode === "incremental");
    this.set(spaceId, { done: 1 });
  }

  /** 4. Areas: when a topic has no area yet or the set of topics changed since the last time. */
  private async areas(spaceId: string, ai: AI, projects: AgentProject[]) {
    const { store } = this;
    const topics = store.list("topic", spaceId);
    const sigKey = `areasSig:${spaceId}`;
    const sig = topics.map((t) => t.id).sort().join(",");
    const lacking = topics.some((t) => t.areaId === undefined && !t.areaByUser);
    if (!topics.length) {
      this.cleanup(spaceId);
      store.setSetting(sigKey, sig);
      return;
    }
    if (!lacking && store.getSetting(sigKey) === sig) return;

    this.set(spaceId, { phase: "grouping", done: 0, total: 1 });
    const areas = store.list("area", spaceId);
    const known = new Set(areas.map((a) => a.id));
    const counts = new Map<string, number>();
    for (const st of store.list("sessionTopic", spaceId)) counts.set(st.topicId, (counts.get(st.topicId) ?? 0) + 1);
    const out = await ai.areas({
      briefs: this.briefTexts(projects),
      topics: topics.map((t) => ({ id: t.id, name: t.name, summary: t.summary, sessions: counts.get(t.id) ?? 0 })),
      areas: areas.map((a) => ({ id: a.id, name: a.name, pinned: a.pinned, nameByUser: a.nameByUser })),
      fixed: topics.flatMap((t) => (t.areaByUser && t.areaId && known.has(t.areaId) ? [{ topicId: t.id, areaId: t.areaId }] : [])),
    });
    this.applyAreas(spaceId, out.areas);
    store.setSetting(sigKey, sig);
    this.set(spaceId, { done: 1 });
  }

  /**
   * Applies the AI's areas on top of fresh store state. Pinned areas and names typed by the user
   * keep their name; topics moved by hand never move; colors are assigned once; unknown topic ids
   * are ignored and an area id unknown to this space counts as a new area.
   */
  private applyAreas(spaceId: string, out: { id: string; name: string; topicIds: string[] }[]) {
    const { store } = this;
    const areas = new Map(store.list("area", spaceId).map((a) => [a.id, a]));
    const topics = new Map(store.list("topic", spaceId).map((t) => [t.id, t]));
    const placed = new Set<string>();
    const reused = new Set<string>();
    for (const o of out) {
      const ids = o.topicIds.filter((id) => {
        const t = topics.get(id);
        return t && !t.areaByUser && !placed.has(id);
      });
      let area = o.id && areas.has(o.id) && !reused.has(o.id) ? areas.get(o.id)! : undefined;
      if (area) {
        reused.add(area.id);
        if (!area.pinned && !area.nameByUser && o.name && o.name !== area.name) area = store.update("area", area.id, { name: o.name }) ?? area;
      } else {
        if (!ids.length || !o.name) continue; // a new area is born only with topics
        area = store.put("area", {
          id: crypto.randomUUID(), spaceId, name: o.name, color: nextAreaColor([...areas.values()].map((a) => a.color)),
          pinned: false, nameByUser: false, createdAt: new Date(this.now()).toISOString(),
        });
      }
      areas.set(area.id, area);
      for (const id of ids) {
        placed.add(id);
        store.update("topic", id, { areaId: area.id });
      }
    }
    // Topics the AI left out keep their area; never-placed ones are marked "Otros" (null).
    for (const t of topics.values()) {
      if (!placed.has(t.id) && t.areaId === undefined && !t.areaByUser) store.update("topic", t.id, { areaId: null });
    }
    this.cleanup(spaceId);
  }

  /** Applies the AI's grouping on top of fresh store state, respecting everything the user fixed. */
  private apply(spaceId: string, out: { id?: string; name: string; summary: string; sessionIds: string[] }[], eligible: Set<string>, keepPlaced: boolean) {
    const { store } = this;
    const topics = new Map(store.list("topic", spaceId).map((t) => [t.id, t]));
    const placed = new Set<string>();
    for (const t of out) {
      let topic = t.id ? topics.get(t.id) : undefined;
      if (topic) {
        const patch: Partial<Topic> = {};
        if (!topic.pinned && !topic.nameByUser && t.name !== topic.name) patch.name = t.name;
        if (t.summary && t.summary !== topic.summary) patch.summary = t.summary;
        if (Object.keys(patch).length) topic = store.update("topic", topic.id, patch) ?? topic;
      } else {
        topic = store.put("topic", {
          id: crypto.randomUUID(), spaceId, name: t.name, summary: t.summary, pinned: false, nameByUser: false,
          ...freeSpot([...topics.values()]), createdAt: new Date(this.now()).toISOString(),
        });
      }
      topics.set(topic.id, topic);
      for (const sid of t.sessionIds) {
        if (!eligible.has(sid) || placed.has(sid)) continue;
        placed.add(sid);
        const cur = store.get("sessionTopic", sid);
        if (cur?.manual || (keepPlaced && cur)) continue; // incremental: only sessions without topic are placed
        if (cur && cur.topicId !== topic.id && topics.get(cur.topicId)?.pinned) continue; // never emptied
        store.put("sessionTopic", { id: sid, spaceId, topicId: topic.id, manual: false });
      }
    }
    this.cleanup(spaceId);
  }

  /** Drops assignments of vanished sessions/topics and non-pinned topics left without sessions. */
  cleanup(spaceId: string) {
    const { store } = this;
    const sessions = new Set(this.sessionsOf(this.projectsOf(spaceId)).map((s) => s.id));
    const topics = new Set(store.list("topic", spaceId).map((t) => t.id));
    const used = new Set<string>();
    for (const st of store.list("sessionTopic", spaceId)) {
      const orphan = !sessions.has(st.id) || (st.topicId !== "" && !topics.has(st.topicId));
      if (orphan) store.delete("sessionTopic", st.id);
      else used.add(st.topicId);
    }
    for (const t of store.list("topic", spaceId)) if (!t.pinned && !used.has(t.id)) store.delete("topic", t.id);
    // Areas: topics pointing to a missing area go to "Otros"; non-pinned areas left empty are deleted.
    const areaIds = new Set(store.list("area", spaceId).map((a) => a.id));
    const inUse = new Set<string>();
    for (const t of store.list("topic", spaceId)) {
      if (t.areaId && !areaIds.has(t.areaId)) store.update("topic", t.id, { areaId: null });
      else if (t.areaId) inUse.add(t.areaId);
    }
    for (const a of store.list("area", spaceId)) if (!a.pinned && !inUse.has(a.id)) store.delete("area", a.id);
  }

  // ---- the map and the user's edits ----------------------------------------------------------

  /** Builds the SessionCard of a session of this space (shared by the map and the session search). */
  cardBuilder(spaceId: string): (s: AgentSession) => SessionCard {
    const { store } = this;
    const names = new Map(this.projectsOf(spaceId).map((p) => [p.id, p.name]));
    const sts = new Map(store.list("sessionTopic", spaceId).map((s) => [s.id, s]));
    const digests = new Map<string, SessionDigest>(store.list("sessionDigest", spaceId).map((d) => [d.id, d]));
    const analyses = new Map<string, SessionAnalysis>(store.list("sessionAnalysis", spaceId).map((a) => [a.id, a]));
    const runs = new Map<string, AnalysisRun>(store.list("analysisRun", spaceId).map((r) => [r.id, r]));
    const merges = new Map(store.list("sessionMerge", spaceId).map((m) => [m.id, m]));
    return (s) => {
      const a = analyses.get(s.id);
      const m = merges.get(s.id);
      const into = m ? store.get("agentSession", m.into) : null;
      return {
        id: s.id, title: s.title, status: s.status, summary: digests.get(s.id)?.summary || s.lastMessage, projectId: s.projectId,
        projectName: names.get(s.projectId) ?? "", updatedAt: s.updatedAt, url: s.url, manual: sts.get(s.id)?.manual ?? false,
        analysis: a
          ? { verdict: a.verdict, reason: a.reason, evidence: a.evidence, nextStep: a.nextStep, analyzedAt: a.analyzedAt, url: runs.get(a.runId)?.url ?? "", dismissed: a.dismissed }
          : null,
        mergedInto: m ? { id: m.into, title: into?.title ?? "otra sesión" } : null,
      };
    };
  }

  map(spaceId: string): AgentMap {
    const { store } = this;
    const projects = this.projectsOf(spaceId);
    const sts = new Map(store.list("sessionTopic", spaceId).map((s) => [s.id, s]));
    const topics = store.list("topic", spaceId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const runs = new Map<string, AnalysisRun>(store.list("analysisRun", spaceId).map((r) => [r.id, r]));
    const card = this.cardBuilder(spaceId);
    const sessions = this.sessionsOf(projects).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const by = new Map<string, SessionCard[]>();
    const unsorted: SessionCard[] = [];
    const topicIds = new Set(topics.map((t) => t.id));
    for (const s of sessions) {
      const tid = sts.get(s.id)?.topicId;
      if (tid && topicIds.has(tid)) by.set(tid, [...(by.get(tid) ?? []), card(s)]);
      else unsorted.push(card(s));
    }
    const queued = new Set(loadQueue(store, spaceId).map((k) => parseEntry(k).topicId ?? ""));
    const nowMs = this.now();
    const areaRows = store.list("area", spaceId);
    const areaIds = new Set(areaRows.map((a) => a.id));
    const views = topics.map((t): TopicView => {
      const list = by.get(t.id) ?? [];
      const active = list.filter((c) => !c.mergedInto); // joined sessions no longer count
      const counts: TopicView["counts"] = {};
      for (const c of active) counts[c.status] = (counts[c.status] ?? 0) + 1;
      const mine = [...runs.values()].filter((r) => r.topicId === t.id);
      const latest = mine.filter((r) => r.status === "done").sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))[0];
      const live = active.flatMap((c) => (c.analysis && !c.analysis.dismissed ? [c.analysis.verdict] : []));
      const working = mine.find((r) => r.status === "working");
      return {
        id: t.id, name: t.name, summary: t.summary, pinned: t.pinned, x: t.x, y: t.y, sessions: list, counts,
        analysisSummary: latest?.topicSummary ?? null, analyzedAt: latest?.finishedAt ?? null,
        flags: { olvidadas: live.filter((v) => v === "olvidada").length, innecesarias: live.filter((v) => v === "innecesaria").length },
        analyzing: working ? { url: working.url } : null,
        queued: !working && queued.has(t.id),
        areaId: t.areaId && areaIds.has(t.areaId) ? t.areaId : null,
        pulse: topicPulse(active, nowMs),
      };
    });
    views.sort((a, b) => b.pulse - a.pulse); // stable: ties keep creation order
    const areaViews = areaRows
      .map((a): AreaView => {
        const mine = views.filter((v) => v.areaId === a.id);
        return { id: a.id, name: a.name, color: a.color, pinned: a.pinned, topicIds: mine.map((v) => v.id), pulse: areaPulse(mine.map((v) => v.pulse)) };
      })
      .sort((a, b) => b.pulse - a.pulse || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const analysis = this.analysis?.view(spaceId) ?? buildAnalysisView(store, spaceId, null);
    const unsortedRun = [...runs.values()].find((r) => r.topicId === null && r.status === "working");
    const unsortedAnalysis = { analyzing: unsortedRun ? { url: unsortedRun.url } : null, queued: !unsortedRun && queued.has("") };
    const status = new Map(sessions.map((s) => [s.id, s.status]));
    const duplicates = store.list("sessionDuplicate", spaceId)
      .filter((d) => d.status === "open" && [d.a, d.b].every((id) => status.has(id) && status.get(id) !== "working" && !store.get("sessionMerge", id)))
      .sort((x, y) => x.detectedAt.localeCompare(y.detectedAt) || x.id.localeCompare(y.id))
      .map((d): DuplicateView => ({
        id: d.id, topicId: d.topicId, a: d.a, b: d.b, reason: d.reason, keep: d.keep, detectedAt: d.detectedAt,
        context: d.context ? { mode: d.context.mode, status: d.context.status, title: d.context.title, text: d.context.text, error: d.context.error, url: d.context.url } : null,
      }));
    return { topics: views, unsorted, areas: areaViews, unsortedAnalysis, progress: this.progress(spaceId), analysis, duplicates };
  }

  topicOf(spaceId: string, id: string): Topic | null {
    const t = this.store.get("topic", id);
    return t && t.spaceId === spaceId ? t : null;
  }

  /** Rename (the AI keeps the name from then on), pin/unpin, or move the island. False if unknown. */
  updateTopic(spaceId: string, id: string, req: TopicUpdateReq): boolean {
    const t = this.topicOf(spaceId, id);
    if (!t) return false;
    const patch: Partial<Topic> = {};
    if (req.name !== undefined) Object.assign(patch, { name: req.name, nameByUser: true });
    if (req.pinned !== undefined) patch.pinned = req.pinned;
    if (req.x !== undefined) patch.x = req.x;
    if (req.y !== undefined) patch.y = req.y;
    this.store.update("topic", id, patch);
    this.cleanup(spaceId);
    return true;
  }

  areaOf(spaceId: string, id: string): Area | null {
    const a = this.store.get("area", id);
    return a && a.spaceId === spaceId ? a : null;
  }

  /** Rename (the AI keeps the name from then on) or pin/unpin an area. False if unknown. */
  updateArea(spaceId: string, id: string, req: AreaUpdateReq): boolean {
    if (!this.areaOf(spaceId, id)) return false;
    const patch: Partial<Area> = {};
    if (req.name !== undefined) Object.assign(patch, { name: req.name, nameByUser: true });
    if (req.pinned !== undefined) patch.pinned = req.pinned;
    this.store.update("area", id, patch);
    this.cleanup(spaceId); // unpinning an empty area deletes it
    return true;
  }

  /** Moves a topic to an area by hand (the AI never moves it again); null = "Otros". False if unknown. */
  setTopicArea(spaceId: string, topicId: string, areaId: string | null): boolean {
    if (!this.topicOf(spaceId, topicId) || (areaId !== null && !this.areaOf(spaceId, areaId))) return false;
    this.store.update("topic", topicId, { areaId, areaByUser: true });
    this.cleanup(spaceId);
    return true;
  }

  /** Moves every session of `from` into `into` (as manual) and deletes `from`. False if either is unknown. */
  mergeTopics(spaceId: string, from: string, into: string): boolean {
    if (from === into || !this.topicOf(spaceId, from) || !this.topicOf(spaceId, into)) return false;
    for (const st of this.store.list("sessionTopic", spaceId)) {
      if (st.topicId === from) this.store.put("sessionTopic", { ...st, topicId: into, manual: true });
    }
    this.store.delete("topic", from);
    this.cleanup(spaceId);
    return true;
  }

  /** Moves a session by hand; `topicId` null sends it to "Sin tema" (kept there by the AI). False if unknown. */
  moveSession(spaceId: string, sessionId: string, topicId: string | null): boolean {
    const s = this.sessionsOf(this.projectsOf(spaceId)).find((x) => x.id === sessionId);
    if (!s || (topicId !== null && !this.topicOf(spaceId, topicId))) return false;
    this.store.put("sessionTopic", { id: sessionId, spaceId, topicId: topicId ?? "", manual: true });
    this.cleanup(spaceId);
    return true;
  }
}
