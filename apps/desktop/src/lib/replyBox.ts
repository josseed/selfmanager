import type { AgentIdentity, AppState, Item } from "@/api";
import { signatureOf } from "@selfmanager/core/src/connectors/identity";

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

/** True when the reply could go "como agente" but the item's space has no identity yet (the box shows a hint). */
export function agentIdentityMissing(state: Pick<AppState, "spaces" | "activeSpaceId" | "accounts" | "connectors">, item: Pick<Item, "spaceId" | "message">): boolean {
  const space = state.spaces.find((s) => s.id === (item.spaceId ?? state.activeSpaceId));
  const m = item.message;
  if (!space || space.agent || !m) return false;
  const account = state.accounts.find((a) => a.id === m.accountId);
  const connector = account && state.connectors.find((c) => c.kind === account.kind);
  return !!connector && connector.sendsAs !== "bot";
}

export const AGENT_MISSING_HINT = "Para responder como agente, crea su identidad en Ajustes → Identidad del agente.";

/** The space's agent identity offered in the reply box, with where the reply will appear from. */
export interface AgentReplyOption {
  identity: AgentIdentity;
  /** One line under the switch: how "como agente" looks for this account. */
  note: string;
}

/**
 * Null when the item's space has no agent identity or its connector already replies as a bot (Discord).
 * Slack with an agent bot posts with the identity's name/avatar; everything else goes from you with a footer.
 */
export function agentReplyOption(state: Pick<AppState, "spaces" | "activeSpaceId" | "accounts" | "connectors">, item: Pick<Item, "spaceId" | "message">): AgentReplyOption | null {
  const space = state.spaces.find((s) => s.id === (item.spaceId ?? state.activeSpaceId));
  const identity = space?.agent ?? null;
  const m = item.message;
  if (!identity || !m) return null;
  const account = state.accounts.find((a) => a.id === m.accountId);
  const connector = account && state.connectors.find((c) => c.kind === account.kind);
  if (!account || !connector || connector.sendsAs === "bot") return null;
  const sig = signatureOf(identity);
  if (account.kind === "slack" && account.agentBot) {
    return { identity, note: `Sale como ${identity.name} (bot). En DMs y canales sin el bot va desde tu cuenta con la nota «${identity.signature?.trim() || `Enviado con @${account.agentBot.name}`}».` };
  }
  if (account.kind === "slack") return { identity, note: `Desde tu cuenta, con la nota «${sig}» al pie. Agrega el bot del agente en Ajustes para que salga con su nombre.` };
  return { identity, note: `Desde tu cuenta, con «${sig}» al final.` };
}
