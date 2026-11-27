// Message engine: pulls new messages from every account of every space and keeps cursors. Since
// Wave 8 it no longer makes items itself: every message only "touches" its conversation
// (conversations.ts), which the AI analyses as a whole after a quiet period.
// It only READS from connectors. Sending lives in the POST /items/:id/reply route (app.ts).
import type { AI } from "./ai/types";
import type { ConnectorRegistry } from "./connectors/registry";
import { plainText } from "./connectors/slack-text";
import type { Cursor, MessageConnector } from "./connectors/types";
import { ConversationEngine, type ConvOptions } from "./conversations";
import type { Account, Item, Message, Monitor, Place } from "./model";
import type { Notices } from "./notices";
import type { Store } from "./store";

// ---- Cursors ---------------------------------------------------------------------------------

const directKey = (accountId: string) => `cursor.direct.${accountId}`;
const monitorKey = (monitorId: string, accountId: string) => `cursor.monitor.${monitorId}.${accountId}`;
export const monitorCursorPrefix = (monitorId: string) => `cursor.monitor.${monitorId}.`;
const sentKey = (accountId: string) => `cursor.sent.${accountId}`;
export const accountCursorKeys = (accountId: string) => [directKey(accountId), sentKey(accountId)];

export const DEFAULT_FOLLOW_UP_HOURS = 24;

function loadCursor(store: Store, key: string): Cursor {
  const raw = store.getSetting(key);
  if (raw === null) return { value: null };
  try {
    const v = JSON.parse(raw);
    return { value: typeof v === "string" ? v : null };
  } catch {
    return { value: null };
  }
}

const saveCursor = (store: Store, key: string, c: Cursor) => store.setSetting(key, JSON.stringify(c.value));

// ---- Helpers ---------------------------------------------------------------------------------

const excerptOf = (text: string) => {
  const t = plainText(text);
  return t.length > 400 ? `${t.slice(0, 397)}...` : t;
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface EngineOptions {
  store: Store;
  registry: ConnectorRegistry;
  /** The usable AI of a space (its effective choice), or null when there is none. */
  ai: (spaceId: string) => Promise<AI | null>;
  /** Minimum ms between passes when not forced. */
  interval?: number;
  /** Where to record notices for new items that should interrupt the user. */
  notices?: Notices;
  /** Tuning of the conversation worker (tests). */
  conversations?: Pick<ConvOptions, "quietMs" | "capMs" | "tickMs" | "retryMs" | "now">;
}

export class MessageEngine {
  private running: Promise<void> | null = null;
  private last = 0;
  private lastLogged = "";

  readonly conversations: ConversationEngine;

  constructor(private o: EngineOptions) {
    this.conversations = new ConversationEngine({
      store: o.store, registry: o.registry, ai: o.ai, notices: o.notices,
      followUpHours: (spaceId) => this.followUpHours(spaceId), ...o.conversations,
    });
  }

  /** Runs a pass when forced or when `interval` elapsed. Never throws. */
  maybeRun(force: boolean): Promise<void> {
    if (this.running) return this.running;
    if (!force && Date.now() - this.last < (this.o.interval ?? 60_000)) return Promise.resolve();
    this.running = this.run()
      .catch((e) => this.log(errMsg(e)))
      .finally(() => {
        this.last = Date.now();
        this.running = null;
      });
    return this.running;
  }

  private log(msg: string) {
    if (msg !== this.lastLogged) console.error(`[messages] ${msg}`);
    this.lastLogged = msg;
  }

  private async run() {
    const { store, registry } = this.o;
    if (store.getSetting("demo") === "1") return; // demo data never touches connectors or AI
    this.conversations.migrate();
    for (const account of store.list("account")) {
      await this.migrateText(registry.get(account.kind), account);
      let error: string | null = null;
      const connector = registry.get(account.kind);
      if (!connector) {
        error = "Conector no disponible";
      } else {
        const steps: (() => Promise<void>)[] = [() => this.direct(connector, account)];
        if (connector.sentByMe) steps.push(() => this.outgoing(connector, account));
        for (const m of store.list("monitor", account.spaceId)) {
          const places = m.placeIds
            .map((id) => store.get("place", id))
            .filter((p): p is Place => p !== null && p.accountId === account.id);
          if (places.length) steps.push(() => this.monitor(connector, account, m, places));
        }
        steps.push(() => this.conversations.refresh(account, connector));
        // One failing step never stops the others; the first error is shown on the account.
        for (const step of steps) {
          try {
            await step();
          } catch (e) {
            error ??= errMsg(e);
            this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
          }
        }
      }
      const cur = store.get("account", account.id);
      if (cur && (cur.error ?? null) !== error) store.update("account", account.id, { error });
    }
    this.conversations.checkOverdue();
  }

  /** Items stored with unlabeled tokens (<@U…>, <#C…>, <!subteam^…>) get their labels filled (idempotent). */
  private async migrateText(connector: MessageConnector | undefined, account: Account) {
    const { store } = this.o;
    if (!connector?.resolveText) return;
    const raw = /<[@#][^|<>\n]+>|<!subteam\^[^|<>\n]+>/;
    for (const it of store.list("item", account.spaceId)) {
      const m = it.message;
      if (it.state !== "open" || !m || m.accountId !== account.id || !raw.test(m.text)) continue;
      try {
        const text = await connector.resolveText(account, m.text);
        if (text === m.text) continue;
        const title = raw.test(it.title) ? plainText(await connector.resolveText(account, it.title)) : it.title;
        store.update("item", it.id, { title, excerpt: excerptOf(text), message: { ...m, text } });
      } catch {
        /* best effort */
      }
    }
  }

  private async direct(connector: MessageConnector, account: Account) {
    const { store } = this.o;
    const key = directKey(account.id);
    const res = await connector.directToMe(account, loadCursor(store, key));
    this.ingestDirect(account, res.messages);
    saveCursor(store, key, res.cursor);
  }

  private liveChain: Promise<void> = Promise.resolve();

  /**
   * Real-time entry point (Slack Socket Mode): the same pipeline as directToMe results (the
   * messages touch their conversations) without touching cursors. Calls are serialized and never throw.
   */
  ingest(account: Account, messages: Message[], origin: "direct"): Promise<void> {
    void origin;
    const run = async () => {
      const connector = this.o.registry.get(account.kind);
      if (!connector || this.o.store.getSetting("demo") === "1" || !this.o.store.get("account", account.id)) return;
      this.ingestDirect(account, messages);
    };
    this.liveChain = this.liveChain.then(run).catch((e) => this.log(`${account.kind}/${account.id}: ${errMsg(e)}`));
    return this.liveChain;
  }

  private ingestDirect(account: Account, msgs: Message[]) {
    for (const m of msgs) this.conversations.touch(account, m);
  }

  /** You just wrote something (Slack live event): its conversation is analysed again right after the quiet period. */
  touchOwn(account: Account, m: Message) {
    if (this.o.store.getSetting("demo") === "1") return;
    this.conversations.touch(account, { ...m, mine: true });
  }

  // ---- Wave 7: waiting on others ------------------------------------------------------------

  followUpHours(spaceId: string): number {
    const n = Number(this.o.store.getSetting(`followUpHours.${spaceId}`));
    return Number.isInteger(n) && n >= 1 && n <= 240 ? n : DEFAULT_FOLLOW_UP_HOURS;
  }

  setFollowUpHours(spaceId: string, hours: number) {
    this.o.store.setSetting(`followUpHours.${spaceId}`, String(hours));
  }

  /** Your own messages (search by sender): their conversations are analysed again (you may be waiting on someone now). */
  private async outgoing(connector: MessageConnector, account: Account) {
    const { store } = this.o;
    if (!connector.sentByMe) return;
    const key = sentKey(account.id);
    const res = await connector.sentByMe(account, loadCursor(store, key));
    for (const sent of res.messages) {
      const { kind, who, ...m } = sent;
      void kind;
      void who;
      this.conversations.touch(account, { ...m, mine: true });
    }
    saveCursor(store, key, res.cursor);
  }

  /** A reply sent from Self Manager: its conversation is analysed again (it may leave you waiting on someone). */
  trackReply(account: Account, to: Item, sent: Message) {
    const o = to.message;
    this.conversations.touch(account, {
      ...sent, mine: true,
      placeId: sent.placeId ?? o?.placeId ?? null, threadKey: sent.threadKey || o?.threadKey || "", where: sent.where ?? o?.where,
    });
  }

  private async monitor(connector: MessageConnector, account: Account, mon: Monitor, places: Place[]) {
    const { store } = this.o;
    const key = monitorKey(mon.id, account.id);
    const res = await connector.fetchNew(account, places, loadCursor(store, key));
    for (const m of res.messages) this.conversations.touch(account, m, { monitorId: mon.id });
    saveCursor(store, key, res.cursor);
  }
}
