/** Pure layout of the "Burbujas" view: topic circles packed inside area circles, areas laid out in wrapping rows. */

export const MIN_TOPIC_R = 14;
export const TOPIC_K = 9;
export const AREA_PAD = 10;
export const TOPIC_GAP = 3;
export const MIN_AREA_R = 28;
export const LABEL_H = 34;
export const CELL_GAP = 16;
export const OTHERS_ID = "__otros__";

export interface BubbleTopicIn { id: string; sessions: number }
export interface BubbleGroupIn { id: string; label: string; topics: BubbleTopicIn[] }
export interface LaidTopic { id: string; cx: number; cy: number; r: number }
export interface LaidGroup {
  id: string;
  cx: number; cy: number; r: number;
  /** Total sessions of the group's topics. */
  sessions: number;
  /** Center x and top y of the label block above the circle, plus its max width. */
  labelX: number; labelY: number; labelW: number;
  topics: LaidTopic[];
}
export interface BubbleLayout { width: number; height: number; groups: LaidGroup[] }

/** Radius of a topic bubble: proportional to sqrt(sessions), never below the clickable minimum. */
export function topicRadius(sessions: number): number {
  return Math.max(MIN_TOPIC_R, TOPIC_K * Math.sqrt(Math.max(0, sessions)));
}

/** Rough text width in px (average glyph is about 0.58em). */
export function textWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.58;
}

/** Text that fits `maxWidth`, ellipsized; null when fewer than 3 characters would remain. */
export function fitLabel(text: string, fontSize: number, maxWidth: number): string | null {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const chars = Math.floor(maxWidth / (fontSize * 0.58)) - 1;
  return chars >= 3 ? `${text.slice(0, chars).trimEnd()}…` : null;
}

/**
 * Packs circles without overlap: biggest first, each at the closest free spot on a spiral around the first one.
 * Returns centers in input order, relative to the first (biggest) circle.
 */
export function packCircles(radii: number[], gap = TOPIC_GAP): { x: number; y: number }[] {
  const order = radii.map((_, i) => i).sort((a, b) => radii[b] - radii[a] || a - b);
  const out: { x: number; y: number }[] = new Array(radii.length);
  const placed: number[] = [];
  for (const i of order) {
    if (placed.length === 0) { out[i] = { x: 0, y: 0 }; placed.push(i); continue; }
    let found: { x: number; y: number } | null = null;
    for (let rho = 0; !found; rho += 2) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * rho) / 3));
      for (let k = 0; k < n; k++) {
        const ang = (k * 2 * Math.PI) / n + rho * 0.37;
        const x = rho * Math.cos(ang), y = rho * Math.sin(ang);
        if (placed.every((j) => Math.hypot(x - out[j].x, y - out[j].y) >= radii[i] + radii[j] + gap)) { found = { x, y }; break; }
      }
    }
    out[i] = found;
    placed.push(i);
  }
  return out;
}

/** Enclosing circle (approximate: centered on the bounding box or the weighted centroid, whichever is tighter). */
export function enclose(pts: { x: number; y: number }[], radii: number[]): { x: number; y: number; r: number } {
  if (pts.length === 0) return { x: 0, y: 0, r: 0 };
  const rOf = (cx: number, cy: number) => Math.max(...pts.map((p, i) => Math.hypot(p.x - cx, p.y - cy) + radii[i]));
  const minX = Math.min(...pts.map((p, i) => p.x - radii[i])), maxX = Math.max(...pts.map((p, i) => p.x + radii[i]));
  const minY = Math.min(...pts.map((p, i) => p.y - radii[i])), maxY = Math.max(...pts.map((p, i) => p.y + radii[i]));
  const a = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  let w = 0, sx = 0, sy = 0;
  pts.forEach((p, i) => { const m = radii[i] * radii[i]; w += m; sx += p.x * m; sy += p.y * m; });
  const b = { x: sx / w, y: sy / w };
  const ra = rOf(a.x, a.y), rb = rOf(b.x, b.y);
  return ra <= rb ? { ...a, r: ra } : { ...b, r: rb };
}

interface Cell { g: BubbleGroupIn; r: number; w: number; h: number; topics: LaidTopic[]; sessions: number }

function buildCell(g: BubbleGroupIn): Cell {
  const radii = g.topics.map((t) => topicRadius(t.sessions));
  const pts = packCircles(radii);
  const c = enclose(pts, radii);
  const r = Math.max(MIN_AREA_R, c.r + AREA_PAD);
  const topics = g.topics.map((t, i) => ({ id: t.id, cx: pts[i].x - c.x, cy: pts[i].y - c.y, r: radii[i] }));
  const labelW = Math.min(240, textWidth(g.label, 12.5) + 8);
  return { g, r, w: Math.max(2 * r, labelW), h: LABEL_H + 2 * r, topics, sessions: g.topics.reduce((n, t) => n + t.sessions, 0) };
}

/**
 * Lays out the groups in the given order (the caller puts "Otros" last): each group becomes a circle sized to enclose
 * its packed topics; the circles go into centered rows that wrap at `width`. If the widest group does not fit,
 * everything is scaled down uniformly. Groups without topics keep a minimum circle; the caller filters them.
 */
export function layoutBubbles(groups: BubbleGroupIn[], width: number): BubbleLayout {
  const W = Math.max(1, width);
  const cells = groups.map(buildCell);
  const widest = Math.max(0, ...cells.map((c) => c.w));
  const scale = widest > W ? W / widest : 1;
  const gap = CELL_GAP * scale;

  const rows: Cell[][] = [];
  let row: Cell[] = [], used = 0;
  for (const c of cells) {
    const w = c.w * scale;
    if (row.length > 0 && used + gap + w > W) { rows.push(row); row = []; used = 0; }
    used += (row.length > 0 ? gap : 0) + w;
    row.push(c);
  }
  if (row.length > 0) rows.push(row);

  const laid: LaidGroup[] = [];
  let y = 0;
  for (const rw of rows) {
    const rowW = rw.reduce((n, c) => n + c.w * scale, 0) + gap * (rw.length - 1);
    const rowH = Math.max(...rw.map((c) => c.h * scale));
    let x = Math.max(0, (W - rowW) / 2);
    for (const c of rw) {
      const w = c.w * scale;
      const cx = x + w / 2, r = c.r * scale;
      const cy = y + rowH - r; // bottoms aligned within the row
      laid.push({
        id: c.g.id, cx, cy, r, sessions: c.sessions,
        labelX: cx, labelY: cy - r - LABEL_H * scale, labelW: w,
        topics: c.topics.map((t) => ({ id: t.id, cx: cx + t.cx * scale, cy: cy + t.cy * scale, r: t.r * scale })),
      });
      x += w + gap;
    }
    y += rowH + gap;
  }
  return { width: W, height: Math.max(0, y - (rows.length > 0 ? gap : 0)), groups: laid };
}
