// Message engine: pulls new messages from every account of every space and keeps cursors. Since
// Wave 8 it no longer makes items itself: every message only "touches" its conversation
// (conversations.ts), which the AI analyses as a whole after a quiet period.
// It only READS from connectors. Sending lives in the POST /items/:id/reply route (app.ts).
import type { AI } from "./ai/types";
import type { ConnectorRegistry } from "./connectors/registry";
import { plainText } from "./connectors/slack-text";
import type { Cursor, MessageConnector } from "./connectors/types";
import { ConversationEngine, conversationItemId, refOf, type ConvOptions } from "./conversations";
import type { Account, Item, Message, Monitor, Place } from "./model";
import type { Notices } from "./notices";
import type { MonitorFailure } from "./contract";
import { fetchFailures, recordBots, recordCleanPass, recordFetch, recordRead } from "./monitor-health";
import type { Store } from "./store";

// ---- Cursors ---------------------------------------------------------------------------------

const directKey = (accountId: string) => `cursor.direct.${accountId}`;
const monitorKey = (monitorId: string, accountId: string) => `cursor.monitor.${monitorId}.${accountId}`;
export const monitorCursorPrefix = (monitorId: string) => `cursor.monitor.${monitorId}.`;
const BACKFILL_KEY = "wave11.botBackfill";
const BACKFILL_MS = 48 * 3_600_000;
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
  /** Per monitor, how many of its account reads worked / failed in the current pass (checkedAt needs all to work). */
  private passResult = new Map<string, { ok: number; bad: number }>();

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
    this.passResult.clear();
    if (this.o.store.getSetting(BACKFILL_KEY) !== "1") {
      // Only yields when there is something to read (a pass with nothing to backfill keeps its timing).
      if (this.backfillJobs().length) await this.backfillBots();
      else this.o.store.setSetting(BACKFILL_KEY, "1");
    }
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
    for (const [id, r] of this.passResult) if (r.ok > 0 && r.bad === 0) recordCleanPass(store, id, Date.now());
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

  /** A reply sent on a conversation item: forced, immediate re-analysis of that same conversation (includes the sent message). */
  reanalyzeAfterReply(account: Account, item: Item, sent?: Message) {
    const conv = item.conversation;
    if (!conv) return;
    if (sent) {
      this.conversations.touch(account, { ...sent, mine: true, placeId: sent.placeId ?? item.message?.placeId ?? null, threadKey: sent.threadKey || item.message?.threadKey || "" }, { ref: conv.ref, monitorId: item.monitorId, force: true });
    } else {
      this.conversations.retouch(item.id);
    }
    void this.conversations.drain({ force: true, only: new Set([item.id]) });
  }

  private async monitor(connector: MessageConnector, account: Account, mon: Monitor, places: Place[]) {
    const { store } = this.o;
    const key = monitorKey(mon.id, account.id);
    const ids = places.map((p) => p.id);
    const result = this.passResult.get(mon.id) ?? { ok: 0, bad: 0 };
    this.passResult.set(mon.id, result);
    let res: Awaited<ReturnType<MessageConnector["fetchNew"]>>;
    try {
      res = await connector.fetchNew(account, places, loadCursor(store, key));
    } catch (e) {
      // The cursor does not move, so nothing is lost; the failure is listed after FETCH_FAIL_PASSES passes in a row.
      result.bad++;
      recordFetch(store, mon.id, ids, errMsg(e).replace(/^Error:\s*/, ""), Date.now());
      throw e;
    }
    result.ok++;
    recordFetch(store, mon.id, ids, null, Date.now());
    recordRead(store, mon.id, res.messages.length, Date.now());
    this.route(account, mon, res.messages);
    saveCursor(store, key, res.cursor);
  }

  /** Monitor messages into their conversations: bots are remembered (to be ignorable) and the ignored ones skipped. */
  private route(account: Account, mon: Monitor, messages: Message[]) {
    const bots = new Map<string, string>();
    const ignored = new Set((mon.ignoredBots ?? []).map((n) => n.toLowerCase()));
    for (const m of messages) {
      if (m.bot) {
        bots.set(m.author, m.at);
        if (ignored.has(m.author.toLowerCase())) continue;
      }
      this.conversations.touch(account, m, { monitorId: mon.id });
    }
    recordBots(this.o.store, mon.id, bots, Date.now());
  }

  /**
   * Once (wave11.botBackfill): top-level bot posts of the last 48h that the monitors skipped before bots were
   * read go through the normal pipeline. Posts whose conversation already has an item are left alone.
   */
  private async backfillBots() {
    const { store } = this.o;
    const since = new Date(Date.now() - BACKFILL_MS).toISOString();
    let complete = true;
    for (const { account, mon, places, connector } of this.backfillJobs()) {
      try {
        const posts = await connector.botPostsSince!(account, places, since);
        this.route(account, mon, posts.filter((m) => !store.get("item", conversationItemId(refOf(account, m)))));
      } catch (e) {
        complete = false; // try again next pass
        this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
      }
    }
    if (complete) store.setSetting(BACKFILL_KEY, "1");
  }

  private backfillJobs() {
    const { store, registry } = this.o;
    const jobs: { account: Account; mon: Monitor; places: Place[]; connector: MessageConnector }[] = [];
    for (const account of store.list("account")) {
      const connector = registry.get(account.kind);
      if (!connector?.botPostsSince) continue;
      for (const mon of store.list("monitor", account.spaceId)) {
        const places = mon.placeIds.map((id) => store.get("place", id)).filter((p): p is Place => !!p && p.accountId === account.id);
        if (places.length) jobs.push({ account, mon, places, connector });
      }
    }
    return jobs;
  }

  // ---- Wave 11: failures -----------------------------------------------------------------------

  /** What the monitor could not read or analyse and no longer retries by itself, newest first. */
  failures(mon: Monitor): MonitorFailure[] {
    const all = [...fetchFailures(this.o.store, mon, Date.now()), ...this.conversations.failures(mon.id)];
    return all.sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt) || a.id.localeCompare(b.id));
  }

  /** Retries one failure (`failureId`) or all of the monitor now and waits for the result. */
  async retryFailures(mon: Monitor, failureId?: string) {
    const { store, registry } = this.o;
    await this.running;
    const reads = fetchFailures(store, mon, Date.now()).filter((f) => !failureId || f.id === failureId);
    for (const accountId of new Set(reads.map((f) => store.get("place", f.placeId)?.accountId))) {
      const account = accountId ? store.get("account", accountId) : null;
      const connector = account && registry.get(account.kind);
      if (!account || !connector) continue;
      const places = mon.placeIds.map((id) => store.get("place", id)).filter((p): p is Place => !!p && p.accountId === account.id);
      try {
        await this.monitor(connector, account, mon, places);
      } catch (e) {
        this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
      }
    }
    if (!failureId || !failureId.startsWith("fetch:")) await this.conversations.retry(mon.id, failureId);
  }
}
