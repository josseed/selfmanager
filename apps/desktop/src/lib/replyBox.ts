import type { Item } from "@/api";

/** Pure logic of the reply box under a conversation (Monitores) and of the composer in Ahora. */

/** Slack-style ids end in the message ts; a reply's thread key ends in the thread root's ts. */
const tail = (s: string | undefined | null) => (s ? s.slice(s.lastIndexOf(":") + 1) : "");

/**
 * True when answering goes into an existing thread. A message that is itself a reply, or the root of a thread
 * that already has answers, has one; a loose top-level message does not (the reply creates the thread).
 */
export function hasThread(item: Pick<Item, "message" | "conversation">, threadLength?: number): boolean {
  if (typeof threadLength === "number" && threadLength > 1 && item.conversation?.ref.kind === "thread") return true;
  const m = item.message;
  if (!m) return false;
  if (tail(m.threadKey) && tail(m.threadKey) !== tail(m.id)) return true;
  return item.conversation?.ref.kind === "thread" && (item.conversation.messages ?? 0) > 1;
}

export function replyLabels(thread: boolean): { hint: string; button: string } {
  return thread
    ? { hint: "Se envía dentro del hilo", button: "Responder" }
    : { hint: "Crea un hilo", button: "Responder en hilo" };
}

/** True from the moment a reply was sent until the AI analysed the conversation again. */
export function isReanalyzing(item: Pick<Item, "conversation" | "repliedAt">): boolean {
  const conv = item.conversation;
  if (!conv || !item.repliedAt) return false;
  const sent = Date.parse(item.repliedAt);
  if (Number.isNaN(sent)) return false;
  const done = Date.parse(conv.analyzedAt);
  return Number.isNaN(done) || done < sent;
}

export const SENT_NOTE = "Enviado · la IA vuelve a analizar la conversación";
export const SENT_NOTE_SHORT = "Enviado · la IA vuelve a analizar";

/** Only conversation items stay after a reply; the rest are done (and leave the list). */
export const staysAfterReply = (item: Pick<Item, "conversation">): boolean => !!item.conversation;

/** Which item stays selected after a refresh: the same one while it is listed, else the one that took its place. */
export function selectionAfterRefresh(prev: string[], now: string[], selected: string | null): string | null {
  if (selected && now.includes(selected)) return selected;
  if (!selected) return now[0] ?? null;
  const i = prev.indexOf(selected);
  if (i < 0) return now[0] ?? null;
  for (let j = i + 1; j < prev.length; j++) if (now.includes(prev[j])) return prev[j];
  for (let j = i - 1; j >= 0; j--) if (now.includes(prev[j])) return prev[j];
  return now[0] ?? null;
}
