import type { Item } from "./model";

export interface Reason {
  label: string;
  weight: number;
  tone: "urgent" | "info" | "ok";
}

/** Why an item deserves your attention now. Pure and deterministic so it can be tested. */
export function reasonsFor(item: Item, now: Date): Reason[] {
  const r: Reason[] = [];
  if (item.agentRun?.status === "waiting") r.push({ label: "T3 te pregunta", weight: 90, tone: "urgent" });
  if (item.agentRun?.status === "failed") r.push({ label: "T3 falló", weight: 60, tone: "urgent" });
  if (item.agentRun?.status === "done" && item.agentRun.reply) r.push({ label: "T3 respondió", weight: 50, tone: "ok" });
  if (item.asksSomething) r.push({ label: "Te pide algo", weight: 70, tone: "urgent" });
  if (item.origin === "monitor" && item.verdict === "work") r.push({ label: "Genera trabajo", weight: 55, tone: "urgent" });
  if (item.origin === "monitor" && item.verdict === "doubt") r.push({ label: "Dudoso", weight: 25, tone: "info" });
  const hours = (now.getTime() - Date.parse(item.waitingSince)) / 3_600_000;
  if (hours >= 1) r.push({ label: `Esperando hace ${hours < 24 ? Math.floor(hours) + " h" : Math.floor(hours / 24) + " d"}`, weight: Math.min(20, Math.round(hours)), tone: "info" });
  if (item.agentRun?.status === "working") r.push({ label: "En T3", weight: -30, tone: "info" });
  const f = item.origin === "outgoing" || item.conversation ? item.followUp : null;
  if (f?.status === "respondio") r.push({ label: `${f.who} respondió`, weight: 80, tone: "ok" });
  if (f?.status === "vencido") {
    const h = (now.getTime() - Date.parse(f.sentAt)) / 3_600_000;
    r.push({ label: `Sin respuesta de ${f.who} hace ${h < 24 ? Math.max(1, Math.floor(h)) + " h" : Math.floor(h / 24) + " d"}`, weight: 60, tone: "urgent" });
  }
  return r;
}

/** Waiting on someone else: your sent questions and T3 runs still working. They live in "Esperando a otros", not in Ahora. */
export const isWaiting = (item: Item): boolean =>
  !item.supersededBy && item.state !== "done" && (item.state === "waiting" || item.agentRun?.status === "working");

export function isVisible(item: Item, now: Date): boolean {
  if (item.supersededBy || item.state === "done" || isWaiting(item)) return false;
  if (item.state === "snoozed" && item.snoozedUntil && Date.parse(item.snoozedUntil) > now.getTime()) return false;
  if (item.origin === "monitor" && (item.verdict === "info" || item.verdict === "resolved")) return false;
  return true;
}

export interface QueueEntry {
  item: Item;
  reasons: Reason[];
  score: number;
}

/** The "Ahora" queue: visible items, oldest first (by waitingSince). Reasons are labels only. */
export function buildQueue(items: Item[], now = new Date()): QueueEntry[] {
  return items
    .filter((i) => isVisible(i, now))
    .map((item) => {
      const reasons = reasonsFor(item, now);
      return { item, reasons, score: reasons.reduce((s, x) => s + x.weight, 0) };
    })
    .sort((a, b) => time(a.item.waitingSince) - time(b.item.waitingSince) || a.item.id.localeCompare(b.item.id));
}

function time(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/** "Esperando a otros": state "waiting" or a T3 run still working, oldest first. */
export function buildWaiting(items: Item[]): Item[] {
  return items.filter(isWaiting).sort((a, b) => time(a.waitingSince) - time(b.waitingSince) || a.id.localeCompare(b.id));
}

/** Postponed items still asleep (snoozedUntil in the future or none), soonest first, no date last. */
export function buildSnoozed(items: Item[], now = new Date()): Item[] {
  const until = (i: Item) => (i.snoozedUntil ? Date.parse(i.snoozedUntil) : Infinity);
  return items
    .filter((i) => !i.supersededBy && i.state === "snoozed" && (!i.snoozedUntil || Date.parse(i.snoozedUntil) > now.getTime()))
    .sort((a, b) => {
      const x = until(a), y = until(b);
      return x === y ? a.id.localeCompare(b.id) : x < y ? -1 : 1;
    });
}

/** Done items, most recently closed first (closedAt, else waitingSince), at most `limit`. */
export function buildResolved(items: Item[], limit = 50): Item[] {
  const at = (i: Item) => time(i.closedAt ?? i.waitingSince);
  return items
    .filter((i) => i.state === "done" && !i.supersededBy)
    // Wave 8: what the AI closed by itself has its own list ("Se ordenó solo hoy").
    .filter((i) => !i.conversation?.autoClosed)
    // Monitor messages the AI auto-classified as info/resolved were never "done" by the user.
    .filter((i) => !(i.origin === "monitor" && (i.verdict === "info" || i.verdict === "resolved") && !i.closedAt))
    .sort((a, b) => at(b) - at(a) || a.id.localeCompare(b.id))
    .slice(0, limit);
}
