import type { Account, Message, Place } from "../model";

export interface Cursor {
  value: string | null;
}

/**
 * A message source (Slack, Discord, Google, …). Implement this to add a new one.
 * Secrets never pass through here in plain form: connectors read them from the
 * Keychain with `secrets.get(account.id)`.
 */
export interface MessageConnector {
  kind: string;
  displayName: string;
  /** Interactive login (OAuth or token). Stores the secret in the Keychain. */
  connect(spaceId: string): Promise<Account>;
  /** Channels, inboxes, labels or filters that a monitor can watch. */
  listPlaces(account: Account): Promise<Place[]>;
  /** New messages in the given places since the cursor. */
  fetchNew(account: Account, places: Place[], since: Cursor): Promise<{ messages: Message[]; cursor: Cursor }>;
  /** DMs and mentions addressed to you; these go straight to "Ahora". */
  directToMe(account: Account, since: Cursor): Promise<{ messages: Message[]; cursor: Cursor }>;
  /** Send a reply you approved. Never called without an explicit user action. */
  sendReply?(account: Account, inReplyTo: Message, text: string): Promise<void>;
}
