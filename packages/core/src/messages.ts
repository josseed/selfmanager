// Message engine: pulls new messages from every account of every space, turns them into
// items ("direct" for DMs/mentions, "monitor" for watched places) and keeps cursors.
// It only READS from connectors. Sending lives in the POST /items/:id/reply route (app.ts).
import type { AI, Classification } from "./ai/types";
import { addBusinessHours } from "./business-hours";
import type { ConnectorRegistry } from "./connectors/registry";
import { plainText } from "./connectors/slack-text";
import type { Cursor, MessageConnector, SentMessage } from "./connectors/types";
import type { Account, FollowUp, Item, Message, Monitor, Place, Verdict } from "./model";
import type { Notices } from "./notices";
import type { Store } from "./store";

// ---- Cursors ---------------------------------------------------------------------------------

const directKey = (accountId: string) => `cursor.direct.${accountId}`;
const monitorKey = (monitorId: string, accountId: string) => `cursor.monitor.${monitorId}.${accountId}`;
export const monitorCursorPrefix = (monitorId: string) => `cursor.monitor.${monitorId}.`;
const sentKey = (accountId: string) => `cursor.sent.${accountId}`;
export const accountCursorKeys = (accountId: string) => [directKey(accountId), sentKey(accountId)];

export const DEFAULT_FOLLOW_UP_HOURS = 24;
const FOLLOW_UP_CHECK_CAP = 25; // answers() calls per account and pass
export const followUpItemId = (messageId: string) => `out-${messageId}`;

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

export const messageItemId = (accountId: string, messageId: string) => `msg-${accountId}-${messageId}`;

const excerptOf = (text: string) => {
  const t = plainText(text);
  return t.length > 400 ? `${t.slice(0, 397)}...` : t;
};

const firstLine = (text: string) => {
  const line = plainText(text).split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "(sin texto)";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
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
}

export class MessageEngine {
  private running: Promise<void> | null = null;
  private last = 0;
  private lastLogged = "";

  constructor(private o: EngineOptions) {}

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
    for (const account of store.list("account")) {
      await this.migrateText(registry.get(account.kind), account);
      let error: string | null = null;
      const connector = registry.get(account.kind);
      if (!connector) {
        error = "Conector no disponible";
      } else {
        const steps: (() => Promise<void>)[] = [() => this.direct(connector, account)];
        if (connector.sentByMe) steps.push(() => this.outgoing(connector, account));
        if (this.followUps(account.spaceId).some((i) => i.message!.accountId === account.id)) {
          steps.push(() => this.checkFollowUps(connector, account));
        }
        for (const m of store.list("monitor", account.spaceId)) {
          const places = m.placeIds
            .map((id) => store.get("place", id))
            .filter((p): p is Place => p !== null && p.accountId === account.id);
          if (places.length) steps.push(() => this.monitor(connector, account, m, places));
        }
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

  private fresh(account: Account, msgs: Message[]): Message[] {
    const seen = new Set<string>();
    return msgs.filter((m) => {
      if (seen.has(m.id) || this.o.store.get("item", messageItemId(account.id, m.id))) return false;
      seen.add(m.id);
      return true;
    });
  }

  private async direct(connector: MessageConnector, account: Account) {
    const { store } = this.o;
    const key = directKey(account.id);
    const res = await connector.directToMe(account, loadCursor(store, key));
    await this.ingestDirect(connector, account, res.messages);
    saveCursor(store, key, res.cursor);
  }

  private liveChain: Promise<void> = Promise.resolve();

  /**
   * Real-time entry point (Slack Socket Mode): the same pipeline as directToMe results
   * (dedup by id, AI summary, items, notices) without touching cursors. Calls are
   * serialized and never throw.
   */
  ingest(account: Account, messages: Message[], origin: "direct"): Promise<void> {
    void origin;
    const run = async () => {
      const connector = this.o.registry.get(account.kind);
      if (!connector || this.o.store.getSetting("demo") === "1" || !this.o.store.get("account", account.id)) return;
      await this.ingestDirect(connector, account, messages);
    };
    this.liveChain = this.liveChain.then(run).catch((e) => this.log(`${account.kind}/${account.id}: ${errMsg(e)}`));
    return this.liveChain;
  }

  private async ingestDirect(connector: MessageConnector, account: Account, all: Message[]) {
    const { store } = this.o;
    // An incoming message that answers a follow-up updates that item instead of becoming a second one.
    const msgs = this.fresh(account, all).filter((m) => !this.absorbAnswer(account, m));
    const me = account.me ?? account.name;
    const ai = msgs.length ? await this.o.ai(account.spaceId) : null;
    let sums = new Map<string, Omit<Classification, "verdict">>();
    if (ai) {
      try {
        sums = new Map((await ai.summarize(msgs, me)).map((s) => [s.messageId, s]));
      } catch (e) {
        this.log(`IA: ${errMsg(e)}`);
      }
    }
    for (const m of msgs) {
      if (store.get("item", messageItemId(account.id, m.id))) continue; // another path stored it meanwhile
      const s = sums.get(m.id);
      const it = store.put("item", this.item(connector, account, m, {
        origin: "direct", title: s?.title || firstLine(m.text), asksSomething: s?.asksSomething ?? false,
        verdict: null, monitorId: null, state: "open",
      }));
      if (it.asksSomething) this.o.notices?.add(it, "new", it.source, it.title);
    }
  }

  // ---- Wave 7: waiting on others ------------------------------------------------------------

  followUpHours(spaceId: string): number {
    const n = Number(this.o.store.getSetting(`followUpHours.${spaceId}`));
    return Number.isInteger(n) && n >= 1 && n <= 240 ? n : DEFAULT_FOLLOW_UP_HOURS;
  }

  setFollowUpHours(spaceId: string, hours: number) {
    this.o.store.setSetting(`followUpHours.${spaceId}`, String(hours));
  }

  /** Same DM/group or same thread as the follow-up's own message. */
  private sameConversation(f: Item, m: Message): boolean {
    const mine = f.message;
    if (!mine || mine.accountId !== m.accountId) return false;
    return f.followUp?.kind === "thread" ? mine.threadKey === m.threadKey : !!mine.placeId && mine.placeId === m.placeId;
  }

  private followUps(spaceId: string): Item[] {
    return this.o.store.list("item", spaceId).filter((i) => i.origin === "outgoing" && !!i.followUp && !!i.message);
  }

  /** True when `m` answers a follow-up (the item is updated), or was already recorded as its answer. */
  private absorbAnswer(account: Account, m: Message): boolean {
    for (const it of this.followUps(account.spaceId)) {
      const f = it.followUp!;
      if (f.reply?.id === m.id) return true;
      const live = it.state === "waiting" || (it.state === "open" && f.status === "vencido");
      const after = Date.parse(f.reply?.at ?? f.sentAt);
      if (live && this.sameConversation(it, m) && Date.parse(m.at) > after) {
        this.markAnswered(it, m);
        return true;
      }
    }
    return false;
  }

  private markAnswered(it: Item, reply: Message) {
    const next = this.o.store.update("item", it.id, {
      state: "open", snoozedUntil: null, waitingSince: Number.isNaN(Date.parse(reply.at)) ? new Date().toISOString() : reply.at,
      followUp: { ...it.followUp!, status: "respondio", reply },
    });
    if (next) this.o.notices?.add(next, `answered-${reply.id}`, `${it.followUp!.who} respondió`, it.title);
  }

  /** Your own messages: those that ask something become "waiting" items. The cursor only moves when the AI could look at them. */
  private ownTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * You just sent something (Slack live event): run the follow-up pass for that account soon,
   * after Slack's search index catches up (sentByMe uses search). Debounced per account.
   */
  ownMessageSoon(account: Account, delayMs = 20_000) {
    clearTimeout(this.ownTimers.get(account.id));
    this.ownTimers.set(account.id, setTimeout(() => {
      this.ownTimers.delete(account.id);
      const connector = this.o.registry.get(account.kind);
      const current = this.o.store.get("account", account.id);
      if (!connector || !current || this.o.store.getSetting("demo") === "1") return;
      void this.outgoing(connector, current).catch((e) => this.log(`${account.kind}/${account.id}: ${errMsg(e)}`));
    }, delayMs));
  }

  private async outgoing(connector: MessageConnector, account: Account) {
    const { store } = this.o;
    if (!connector.sentByMe) return;
    const key = sentKey(account.id);
    const res = await connector.sentByMe(account, loadCursor(store, key));
    const msgs = res.messages.filter((m) => !store.get("item", followUpItemId(m.id)));
    if (msgs.length) {
      const ai = await this.o.ai(account.spaceId);
      if (!ai) return; // no AI: do not guess, try again when it is ready
      if (!(await this.createFollowUps(connector, account, ai, msgs))) return;
    }
    saveCursor(store, key, res.cursor);
  }

  /** A reply sent from Self Manager: follow it when it asks something. */
  async trackReply(account: Account, to: Item, sent: Message) {
    const connector = this.o.registry.get(account.kind);
    const ai = await this.o.ai(to.spaceId);
    if (!connector || !ai || this.o.store.get("item", followUpItemId(sent.id))) return;
    const f = to.origin === "outgoing" ? to.followUp : null;
    const kind: SentMessage["kind"] = f?.kind ?? (to.message?.where === "DM" ? "dm" : to.message?.where === "grupo" ? "mpim" : "thread");
    const who = f?.who ?? to.message?.author ?? "?";
    await this.createFollowUps(connector, account, ai, [{ ...sent, kind, who }]);
  }

  /** Asks the AI which of your messages ask something and creates the waiting items. False when the AI failed. */
  private async createFollowUps(connector: MessageConnector, account: Account, ai: AI, msgs: SentMessage[]): Promise<boolean> {
    const { store } = this.o;
    const byWho = new Map<string, SentMessage[]>();
    for (const m of msgs) byWho.set(m.who, [...(byWho.get(m.who) ?? []), m]);
    const hours = this.followUpHours(account.spaceId);
    for (const [who, group] of byWho) {
      let sums: Map<string, Omit<Classification, "verdict">>;
      try {
        // The summarizer reads "who asks <yo> something": the recipient goes in <yo>, so asksSomething means "my message asks them".
        sums = new Map((await ai.summarize(group.map((m) => ({ ...m, author: "Yo" })), who)).map((s) => [s.messageId, s]));
      } catch (e) {
        this.log(`IA: ${errMsg(e)}`);
        return false;
      }
      for (const sent of group) {
        const id = followUpItemId(sent.id);
        const s = sums.get(sent.id);
        if (!s?.asksSomething || store.get("item", id)) continue;
        const { kind, who: to, ...message } = sent;
        const at = Number.isNaN(Date.parse(sent.at)) ? new Date() : new Date(sent.at);
        const followUp: FollowUp = { kind, who: to, sentText: sent.text, sentAt: at.toISOString(), dueAt: addBusinessHours(at, hours).toISOString(), status: "esperando", reply: null };
        const base = this.item(connector, account, message, {
          origin: "outgoing", title: s.title || firstLine(sent.text), asksSomething: false, verdict: null, monitorId: null, state: "waiting",
        });
        store.put("item", { ...base, id, waitingSince: at.toISOString(), followUp });
      }
    }
    return true;
  }

  /** Looks for answers to the waiting questions and flags the ones past their deadline. */
  private async checkFollowUps(connector: MessageConnector, account: Account) {
    const { store } = this.o;
    const now = Date.now();
    const mine = this.followUps(account.spaceId)
      .filter((i) => i.message!.accountId === account.id && (i.state === "waiting" || (i.state === "open" && i.followUp!.status === "vencido")))
      .sort((a, b) => Date.parse(a.followUp!.sentAt) - Date.parse(b.followUp!.sentAt));
    let calls = 0;
    let stop = false;
    for (const it of mine) {
      const f = it.followUp!;
      if (connector.answers && !stop && calls < FOLLOW_UP_CHECK_CAP) {
        calls++;
        try {
          const reply = await connector.answers(account, f.reply ?? it.message!);
          if (reply) {
            this.markAnswered(it, reply);
            continue;
          }
        } catch (e) {
          this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
          stop = true; // do not hammer a failing or rate-limited API
        }
      }
      if (it.state === "waiting" && f.status === "esperando" && now > Date.parse(f.dueAt)) {
        const next = store.update("item", it.id, { state: "open", snoozedUntil: null, waitingSince: f.dueAt, followUp: { ...f, status: "vencido" } });
        if (next) this.o.notices?.add(next, `overdue-${f.dueAt}`, `Sin respuesta de ${f.who}`, it.title);
      }
    }
  }

  private async monitor(connector: MessageConnector, account: Account, mon: Monitor, places: Place[]) {
    const { store } = this.o;
    const key = monitorKey(mon.id, account.id);
    const res = await connector.fetchNew(account, places, loadCursor(store, key));
    const msgs = this.fresh(account, res.messages);
    const me = account.me ?? account.name;
    const ai = msgs.length ? await this.o.ai(account.spaceId) : null;
    let cls = new Map<string, Classification>();
    if (ai) {
      try {
        cls = new Map((await ai.classify(mon, msgs, me)).map((c) => [c.messageId, c]));
      } catch (e) {
        this.log(`IA: ${errMsg(e)}`);
      }
    }
    for (const m of msgs) {
      const c = cls.get(m.id);
      const verdict: Verdict = c?.verdict ?? "doubt";
      const it = store.put("item", this.item(connector, account, m, {
        origin: "monitor", title: c?.title || firstLine(m.text), asksSomething: c?.asksSomething ?? false,
        verdict, monitorId: mon.id,
        // "info" and "resolved" stay visible in the monitor but never clutter Ahora.
        state: verdict === "info" || verdict === "resolved" ? "done" : "open",
      }));
      if (verdict === "work" && mon.notify) this.o.notices?.add(it, "new", `${mon.name} · ${it.source}`, it.title);
    }
    saveCursor(store, key, res.cursor);
  }

  private item(
    connector: MessageConnector,
    account: Account,
    m: Message,
    f: Pick<Item, "origin" | "title" | "asksSomething" | "verdict" | "monitorId" | "state">,
  ): Item {
    const place = m.placeId ? this.o.store.get("place", m.placeId) : null;
    return {
      id: messageItemId(account.id, m.id), spaceId: account.spaceId,
      source: `${connector.info.displayName} · ${m.where ?? place?.name ?? account.name}`,
      excerpt: excerptOf(m.text), url: m.url || null,
      waitingSince: Number.isNaN(Date.parse(m.at)) ? new Date().toISOString() : m.at,
      snoozedUntil: null, draft: null, agentRun: null, message: m, repliedAt: null, ...f,
    };
  }
}
