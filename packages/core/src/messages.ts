// Message engine: pulls new messages from every account of every space, turns them into
// items ("direct" for DMs/mentions, "monitor" for watched places) and keeps cursors.
// It only READS from connectors. Sending lives in the POST /items/:id/reply route (app.ts).
import type { AI, Classification } from "./ai/types";
import type { ConnectorRegistry } from "./connectors/registry";
import { plainText } from "./connectors/slack-text";
import type { Cursor, MessageConnector } from "./connectors/types";
import type { Account, Item, Message, Monitor, Place, Verdict } from "./model";
import type { Notices } from "./notices";
import type { Store } from "./store";

// ---- Cursors ---------------------------------------------------------------------------------

const directKey = (accountId: string) => `cursor.direct.${accountId}`;
const monitorKey = (monitorId: string, accountId: string) => `cursor.monitor.${monitorId}.${accountId}`;
export const monitorCursorPrefix = (monitorId: string) => `cursor.monitor.${monitorId}.`;
export const accountCursorKeys = (accountId: string) => [directKey(accountId)];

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
    const msgs = this.fresh(account, all);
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
