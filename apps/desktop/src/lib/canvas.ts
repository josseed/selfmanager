// Pure helpers of the Agentes canvas (pan/zoom math, "Sin tema" placement, optimistic moves).
import type { AgentMap, SessionCard, TopicView } from "@selfmanager/core/src/contract";

export interface View { x: number; y: number; k: number }
export interface Rect { x: number; y: number; w: number; h: number }

export const MIN_K = 0.4;
export const MAX_K = 1.6;
export const ISLAND_W = 250;
export const ISLAND_GAP = 30;
export const DEFAULT_VIEW: View = { x: 12, y: 12, k: 0.64 };

export const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

/** New view after zooming to `k` keeping the world point under (mx, my) (viewport coords) fixed. */
export function zoomAround(view: View, mx: number, my: number, k: number): View {
  const nk = clampK(k);
  return { x: mx - ((mx - view.x) * nk) / view.k, y: my - ((my - view.y) * nk) / view.k, k: nk };
}

/** Wheel zoom factor, like the mockup. */
export const wheelFactor = (deltaY: number) => Math.exp(-deltaY * 0.0015);

/** View that fits `bounds` (world coords) inside a viewport, with padding. */
export function fitView(bounds: Rect | null, vw: number, vh: number, pad = 24): View {
  if (!bounds || bounds.w <= 0 || bounds.h <= 0 || vw <= 0 || vh <= 0) return { ...DEFAULT_VIEW };
  const k = clampK(Math.min((vw - pad * 2) / bounds.w, (vh - pad * 2) / bounds.h, 1));
  return { k, x: (vw - bounds.w * k) / 2 - bounds.x * k, y: (vh - bounds.h * k) / 2 - bounds.y * k };
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x1 = Math.min(...rects.map((r) => r.x)), y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.w)), y2 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** "Sin tema" goes to the right of the rightmost topic (or at the origin when there are none). */
export function unsortedPos(topics: { x: number; y: number }[]): { x: number; y: number } {
  if (topics.length === 0) return { x: 20, y: 20 };
  const right = Math.max(...topics.map((t) => t.x));
  return { x: right + ISLAND_W + ISLAND_GAP, y: Math.min(...topics.map((t) => t.y)) };
}

export const MOVED_PX = 4;
/** true when the pointer moved enough to count as a drag instead of a click. */
export const isDrag = (dx: number, dy: number) => Math.hypot(dx, dy) >= MOVED_PX;

export const UNSORTED_ID = "__unsorted__";

/** Id of the topmost island, from the data-island ids of the elements stacked under a point (topmost first). */
export function islandAt(ids: (string | undefined | null)[]): string | null {
  return ids.find((i): i is string => !!i) ?? null;
}

export function countsOf(sessions: SessionCard[]): TopicView["counts"] {
  const c: TopicView["counts"] = {};
  for (const s of sessions) c[s.status] = (c[s.status] ?? 0) + 1;
  return c;
}

/** Optimistic version of POST /sessions/:id/topic. Returns the same map when nothing changes. */
export function moveCard(map: AgentMap, sessionId: string, topicId: string | null): AgentMap {
  const card = [...map.unsorted, ...map.topics.flatMap((t) => t.sessions)].find((s) => s.id === sessionId);
  if (!card) return map;
  const from = map.topics.find((t) => t.sessions.some((s) => s.id === sessionId))?.id ?? null;
  if (from === topicId) return map;
  if (topicId !== null && !map.topics.some((t) => t.id === topicId)) return map;
  const moved = { ...card, manual: true };
  const topics = map.topics.map((t) => {
    if (t.id !== from && t.id !== topicId) return t;
    const rest = t.sessions.filter((s) => s.id !== sessionId);
    const sessions = t.id === topicId ? [moved, ...rest] : rest;
    return { ...t, sessions, counts: countsOf(sessions) };
  });
  const unsorted = topicId === null ? [moved, ...map.unsorted] : map.unsorted.filter((s) => s.id !== sessionId);
  return { ...map, topics, unsorted };
}

/** Optimistic island move / rename / pin. */
export function patchTopic(map: AgentMap, id: string, patch: Partial<Pick<TopicView, "x" | "y" | "name" | "pinned">>): AgentMap {
  return { ...map, topics: map.topics.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}
