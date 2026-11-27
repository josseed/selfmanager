import type { Correction, Item } from "@/api";
import { ago } from "../util";

const KIND: Record<string, string> = { dm: "DM", group: "grupo", thread: "hilo" };

/** Header line of a conversation item: `who · DM/grupo/#canal (hilo) · N mensajes · último hace X`. */
export function convMeta(item: Item, now = Date.now()): string {
  const c = item.conversation;
  if (!c) return "";
  const parts: string[] = [];
  if (c.who) parts.push(c.who);
  if (c.ref.kind === "thread") {
    const channel = item.source.startsWith("#") ? item.source : "";
    parts.push(channel ? `${channel} (hilo)` : "hilo");
  } else parts.push(KIND[c.ref.kind] ?? c.ref.kind);
  parts.push(`${c.messages} ${c.messages === 1 ? "mensaje" : "mensajes"}`);
  parts.push(`último ${ago(c.lastMessageAt, now)}`);
  return parts.join(" · ");
}

/** "Se ordenó solo hoy": first `limit` rows visible, the rest behind "Ver las N de hoy". */
export function splitAutoClosed<T>(items: T[], expanded: boolean, limit = 4): { visible: T[]; hidden: number } {
  if (expanded || items.length <= limit) return { visible: items, hidden: 0 };
  return { visible: items.slice(0, limit), hidden: items.length - limit };
}

export const correctionLabel = (k: Correction["kind"]) => (k === "not_mine" ? "No era para mí" : "Sí era trabajo");

/** Trims the reason to the 300 chars the core accepts; empty becomes undefined. */
export function cleanReason(text: string): string | undefined {
  const t = text.trim().slice(0, 300);
  return t === "" ? undefined : t;
}

/** True when the item should look "closed" (AI resolved it by itself). */
export const isAutoClosed = (item: Item) => !!item.conversation?.autoClosed;
