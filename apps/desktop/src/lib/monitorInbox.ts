import type { Item, MonitorView } from "@/api";

export type InboxGroup = "te_toca" | "esperas";

export const INBOX_GROUPS: { key: InboxGroup; label: string }[] = [
  { key: "te_toca", label: "Te toca" },
  { key: "esperas", label: "Esperando a otros" },
];

/** An item of the inbox plus the monitor it belongs to. */
export interface InboxItem { item: Item; monitorId: string; monitorName: string }

/** Which inbox group an open item belongs to; null = not shown (info, resolved, closed by the AI, done). */
export function groupOf(m: Item): InboxGroup | null {
  if (m.state === "done") return null;
  const c = m.conversation;
  if (c) {
    if (c.autoClosed) return null;
    return c.status === "te_toca" ? "te_toca" : c.status === "esperas" ? "esperas" : null;
  }
  // Legacy per-message verdicts: work and doubt are yours to look at.
  return m.verdict === "work" || m.verdict === "doubt" ? "te_toca" : null;
}

/** The place (fuente) an item came from. */
export function placeOf(m: Item): string | null {
  return m.message?.placeId ?? m.conversation?.ref.placeId ?? null;
}

/** Items of the selected monitor (null = all), optionally of one fuente. */
export function scopeItems(monitors: MonitorView[], monitorId: string | null, placeId: string | null = null): InboxItem[] {
  const out: InboxItem[] = [];
  for (const mon of monitors) {
    if (monitorId && mon.id !== monitorId) continue;
    for (const item of mon.messages) {
      if (placeId && placeOf(item) !== placeId) continue;
      out.push({ item, monitorId: mon.id, monitorName: mon.name });
    }
  }
  return out;
}

export function groupItems(scope: InboxItem[]): { key: InboxGroup; label: string; items: InboxItem[] }[] {
  return INBOX_GROUPS.map((g) => ({ ...g, items: scope.filter((x) => groupOf(x.item) === g.key) }));
}

/** Flat list in the order shown (Te toca first, then Esperando). Used for ↑↓ and "next after Listo". */
export function flatOrder(scope: InboxItem[]): InboxItem[] {
  return groupItems(scope).flatMap((g) => g.items);
}

export function isSameLocalDay(iso: string, now: number): boolean {
  const a = new Date(iso), b = new Date(now);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Items the AI closed by itself; today only unless `all`. Newest first. */
export function discardedItems(scope: InboxItem[], all: boolean, now = Date.now()): InboxItem[] {
  return scope
    .filter((x) => {
      const a = x.item.conversation?.autoClosed;
      return !!a && (all || isSameLocalDay(a.at, now));
    })
    .sort((a, b) => Date.parse(b.item.conversation!.autoClosed!.at) - Date.parse(a.item.conversation!.autoClosed!.at));
}

export interface HealthTotals { checkedAt: string | null; readToday: number; forYouToday: number; discardedToday: number }

/** Sums the health of the monitors; checkedAt is the oldest pass (null if any never ran). */
export function healthTotals(monitors: MonitorView[]): HealthTotals {
  let checkedAt: string | null = null;
  let never = monitors.length === 0;
  const t = { readToday: 0, forYouToday: 0, discardedToday: 0 };
  for (const m of monitors) {
    const h = m.health;
    if (!h) { never = true; continue; }
    t.readToday += h.readToday;
    t.forYouToday += h.forYouToday;
    t.discardedToday += h.discardedToday;
    if (!h.checkedAt) never = true;
    else if (!checkedAt || Date.parse(h.checkedAt) < Date.parse(checkedAt)) checkedAt = h.checkedAt;
  }
  return { checkedAt: never ? null : checkedAt, ...t };
}

/** Number shown on a monitor tab: open te_toca items. */
export function teTocaCount(m: MonitorView): number {
  return m.messages.filter((i) => groupOf(i) === "te_toca").length;
}

/** Distinct fuentes of the monitor for the selector; only offered for one monitor with more than one. */
export function fuenteOptions(m: MonitorView | undefined): { placeId: string; name: string }[] {
  if (!m || m.sources.length < 2) return [];
  return m.sources.map((s) => ({ placeId: s.placeId, name: s.name }));
}

/** Which item to select after `doneId` leaves the list: the one that took its place, else the previous, else null. */
export function selectionAfterDone(order: string[], doneId: string): string | null {
  const i = order.indexOf(doneId);
  if (i < 0) return order[0] ?? null;
  const rest = order.filter((id) => id !== doneId);
  return rest[i] ?? rest[i - 1] ?? null;
}

/** Moves the selection by delta, clamped; no/unknown selection starts at the first. */
export function moveSelection(order: string[], current: string | null, delta: number): string | null {
  if (order.length === 0) return null;
  const i = current ? order.indexOf(current) : -1;
  if (i < 0) return order[0]!;
  return order[Math.max(0, Math.min(order.length - 1, i + delta))]!;
}

interface KeyLike {
  metaKey: boolean; ctrlKey: boolean; altKey: boolean;
  target: EventTarget | { tagName?: string; isContentEditable?: boolean } | null;
}

/** True when a shortcut must not fire: modifiers, typing in a field, or a dialog open. */
export function ignoreShortcut(e: KeyLike, dialogOpen: boolean): boolean {
  if (dialogOpen || e.metaKey || e.ctrlKey || e.altKey) return true;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || !!t.isContentEditable);
}

export const STAGE_WORDS: Record<string, string> = {
  fetch: "al leer el canal",
  context: "al leer el hilo",
  analysis: "el análisis",
};
