import type { Item } from "@/api";

export type WaitFilter = "todos" | "personas" | "t3";

export const WORK_START = 9;
export const WORK_END = 18;

/** Business hours (Mon–Fri, 9–18 local time) between two instants. */
export function businessHoursBetween(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  const day = new Date(fromMs);
  day.setHours(0, 0, 0, 0);
  while (day.getTime() < toMs) {
    const dow = day.getDay();
    if (dow !== 0 && dow !== 6) {
      const s = new Date(day);
      s.setHours(WORK_START, 0, 0, 0);
      const e = new Date(day);
      e.setHours(WORK_END, 0, 0, 0);
      const a = Math.max(s.getTime(), fromMs);
      const b = Math.min(e.getTime(), toMs);
      if (b > a) total += (b - a) / 3_600_000;
    }
    day.setDate(day.getDate() + 1);
    day.setHours(0, 0, 0, 0);
  }
  return total;
}

export interface Elapsed {
  /** 0..1 of the deadline already used. */
  fraction: number;
  hours: number;
  total: number;
}

/** Elapsed business time vs the deadline: dueAt is sentAt + total business hours. */
export function elapsed(sentAt: string, dueAt: string, now = Date.now()): Elapsed {
  const s = Date.parse(sentAt);
  const total = businessHoursBetween(s, Date.parse(dueAt));
  const hours = businessHoursBetween(s, now);
  const fraction = total > 0 ? Math.min(1, Math.max(0, hours / total)) : hours > 0 ? 1 : 0;
  return { fraction, hours, total };
}

const fmt = (h: number) => String(Math.round(h * 10) / 10);

export function elapsedTitle(e: Elapsed): string {
  return `${fmt(e.hours)} h de ${fmt(e.total)} h hábiles`;
}

export const isT3 = (i: Item) => !i.followUp && !!i.agentRun;

export function filterWaiting(items: Item[], f: WaitFilter): Item[] {
  return f === "todos" ? items : items.filter((i) => (f === "t3" ? isT3(i) : !isT3(i)));
}

export function waitCounts(items: Item[]): Record<WaitFilter, number> {
  const t3 = items.filter(isT3).length;
  return { todos: items.length, personas: items.length - t3, t3 };
}

const KIND = { dm: "DM", mpim: "DM de grupo", thread: "hilo" } as const;
export const kindLabel = (k: keyof typeof KIND) => KIND[k];

/** "Lucas · DM": who plus the kind of conversation. */
export function whoLabel(f: { who: string; kind: keyof typeof KIND }): string {
  return `${f.who} · ${KIND[f.kind]}`;
}

const COLORS = ["#f0b35e", "#4cb782", "#a78bfa", "#5e9cf0", "#e5776e", "#46b5c9", "#d97bb6", "#9bb85a"];

export function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export const avatarColor = (name: string): string => COLORS[hash(name) % COLORS.length]!;

export function avatarInitial(name: string): string {
  const m = name.match(/[\p{L}\p{N}]/u);
  return (m?.[0] ?? "?").toUpperCase();
}

export const REMINDER = "¿Pudiste ver esto?";
