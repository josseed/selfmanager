import type { AreaView, SessionCard, TopicView } from "@/api";
import { needsAttention } from "./topics";

export type CardSize = "big" | "mid" | "small";
export const OTHERS_COLOR = "#8a8f98";
export const MAX_DOTS = 10;
export const STALE_DAYS = 7;

/** Card size by number of sessions. */
export function sizeClass(sessions: number): CardSize {
  return sessions >= 8 ? "big" : sessions >= 4 ? "mid" : "small";
}

export type DotState = "working" | "attention" | "idle";

export function dotOf(c: SessionCard): DotState {
  if (c.analysis?.dismissed || c.mergedInto) return "idle";
  if (c.status === "working") return "working";
  if (c.status === "waiting" || c.status === "failed" || c.analysis?.verdict === "olvidada") return "attention";
  return "idle";
}

/** One dot per session, working first, then attention, then the rest; capped at `max`. */
export function dotStates(sessions: SessionCard[], max = MAX_DOTS): DotState[] {
  const order: DotState[] = ["working", "attention", "idle"];
  const states = sessions.map(dotOf);
  return order.flatMap((s) => states.filter((x) => x === s)).slice(0, max);
}

/** Dimmed when nothing moved for 7+ days and the topic neither needs you nor is working. */
export function isDimmed(topic: Pick<TopicView, "sessions" | "counts" | "flags">, now = Date.now()): boolean {
  if (needsAttention(topic) || (topic.counts.working ?? 0) > 0) return false;
  let newest = -Infinity;
  for (const s of topic.sessions) newest = Math.max(newest, Date.parse(s.updatedAt));
  if (!Number.isFinite(newest)) return false;
  return now - newest > STALE_DAYS * 86_400_000;
}

/** Sessions to review in a topic: forgotten, waiting for you, or failed. */
export function attentionCount(t: Pick<TopicView, "counts" | "flags">): number {
  return t.flags.olvidadas + (t.counts.waiting ?? 0) + (t.counts.failed ?? 0);
}

export interface Panel {
  area: AreaView;
  topics: TopicView[];
}

/** Panels in area order with topics in each area's topicIds order; topics in no area come back as `others`. */
export function groupByArea(areas: AreaView[], topics: TopicView[]): { panels: Panel[]; others: TopicView[] } {
  const byId = new Map(topics.map((t) => [t.id, t]));
  const placed = new Set<string>();
  const panels = areas.map((area) => {
    const list: TopicView[] = [];
    for (const id of area.topicIds) {
      const t = byId.get(id);
      if (t && !placed.has(id)) { list.push(t); placed.add(id); }
    }
    return { area, topics: list };
  });
  return { panels, others: topics.filter((t) => !placed.has(t.id)) };
}

/** Summary numbers of a panel header. */
export function panelStats(topics: Pick<TopicView, "sessions" | "counts" | "flags">[], extraSessions = 0) {
  return {
    sessions: topics.reduce((n, t) => n + t.sessions.length, 0) + extraSessions,
    working: topics.reduce((n, t) => n + (t.counts.working ?? 0), 0),
    review: topics.reduce((n, t) => n + attentionCount(t), 0),
  };
}

const fill = (pct: number) => `color-mix(in oklab, var(--h) ${pct}%, transparent)`;

/**
 * Tint values per theme, as CSS color-mix strings of the area hex `--h`. Light uses softer fills and a title
 * darkened with black (contrast on white); dark mixes the title with white.
 */
export function tintOf(mode: "light" | "dark") {
  return mode === "light"
    ? { bg1: fill(13), bg2: fill(3), border: fill(32), title: "color-mix(in oklab, var(--h) 60%, black)", dot: "color-mix(in oklab, var(--h) 60%, #d4d4d8)", cardBorder: fill(28) }
    : { bg1: fill(16), bg2: fill(4), border: fill(30), title: "color-mix(in oklab, var(--h) 70%, white)", dot: "color-mix(in oklab, var(--h) 55%, #333)", cardBorder: fill(25) };
}

/** Inline style (custom properties) for a tinted area element; `.area-panel` in index.css picks light or dark. */
export function areaStyle(hex: string): Record<string, string> {
  const l = tintOf("light"), d = tintOf("dark");
  return {
    "--h": hex,
    "--a-bg1-l": l.bg1, "--a-bg2-l": l.bg2, "--a-border-l": l.border, "--a-title-l": l.title, "--a-dot-l": l.dot, "--a-cardb-l": l.cardBorder,
    "--a-bg1-d": d.bg1, "--a-bg2-d": d.bg2, "--a-border-d": d.border, "--a-title-d": d.title, "--a-dot-d": d.dot, "--a-cardb-d": d.cardBorder,
  };
}
