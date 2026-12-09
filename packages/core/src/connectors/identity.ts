import type { AgentIdentity } from "../model";

// How a reply "como agente" looks when it has to go from your own account (no bot can post it):
// the text stays clean and a small grey footer says what sent it, like Slack's "Sent using @Claude".

export const DEFAULT_AVATAR_EMOJI = ":robot_face:";
export const APP_NAME = "Self Manager";

/** The footer line: the custom one, else "Enviado con Self Manager" (like "Sent using Claude"). */
export function signatureOf(id: AgentIdentity): string {
  const custom = id.signature?.trim();
  return custom || `Enviado con ${APP_NAME}`;
}

/** Plain-text chat fallback (no blocks): the footer goes last, in italics. */
export function signedChat(text: string, id: AgentIdentity): string {
  return `${text}\n\n_${signatureOf(id)}_`;
}

/** Email style: the footer closes the message. */
export function signedEmail(text: string, id: AgentIdentity): string {
  return `${text}\n\n—\n${signatureOf(id)}`;
}
