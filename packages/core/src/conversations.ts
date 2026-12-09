// Conversation engine (Wave 8): every DM, group DM or thread is ONE item (`conv-…`) that the AI
// re-reads as a whole each time the conversation changes (a message arrives, you answer, someone
// else resolves it). Inputs only `touch()` a conversation; a debounced worker analyses the due ones
// in batches against the user's profile ("Cómo trabajo"), the monitor rule and past corrections.
// It only READS from connectors. The AI never sends anything.
import type { AI, ConversationInput, ConversationVerdict } from "./ai/types";
import { addBusinessHours } from "./business-hours";
import type { ConnectorRegistry } from "./connectors/registry";
import { plainText } from "./connectors/slack-text";
import { isGone, type MessageConnector } from "./connectors/types";
import type { MonitorFailure } from "./contract";
import type { Account, ConvRef, ConvStatus, Conversation, Correction, FollowUp, Item, Message, Monitor } from "./model";
import type { Notices } from "./notices";
import type { Store } from "./store";

export const DEFAULT_PROFILE = `Soy una persona que trabaja con su equipo por mensajes (Slack u otros). No sabes mi rol: deduce lo que puedas de las conversaciones.

Es trabajo mío cuando:
- Alguien me pide algo directamente: una acción, una respuesta, una decisión, una revisión o una aprobación.
- Alguien espera algo de mí que prometí o que me corresponde.
- Yo pedí algo a otros y estoy esperando su respuesta (lo sigo como "espero").

No es trabajo mío:
- Saludos, gracias, "ok", "dale", emojis, reacciones.
- Avisos informativos (FYI) que no piden nada.
- Charla entre otras personas donde no me piden nada.
- Preguntas que ya respondió un bot o que no son para mí.

Cierra la conversación (resuelto) cuando ya respondí, cuando otra persona lo resolvió o cuando el tema quedó terminado. Ante la duda, prefiere no molestarme.`;

const DEFAULT_QUIET_MS = 45_000;
const DEFAULT_CAP_MS = 180_000;
const DEFAULT_TICK_MS = 5_000;
const DEFAULT_RETRY_MS = 120_000;
const BATCH = 6;
const CONTEXT = 25;
const REFRESH_CAP = 10;
const REFRESH_CLOSED_CAP = 5;
const CLOSED_WINDOW_MS = 3 * 24 * 3_600_000;
const REFRESH_LIMIT = 3;
const AGENT_REPLY_MAX = 1500;
const MAX_ATTEMPTS = 3;
const RETRY_WAIT_MS = 90_000;
const SEEN_MAX = 5000;
const CORRECTIONS_KEPT = 100;
const PENDING_KEY = "conv.pending";
const MIGRATED_KEY = "triage.migrated.v1";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const time = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};
const excerptOf = (text: string) => {
  const t = plainText(text);
  return t.length > 400 ? `${t.slice(0, 397)}...` : t;
};
const firstLine = (text: string) => {
  const line = plainText(text).split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "(sin texto)";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

// ---- Identity --------------------------------------------------------------------------------

/** Which conversation a message belongs to. */
export function refOf(account: Account, m: Message): ConvRef {
  if (m.where === "DM" || m.where === "grupo") {
    const channel = m.threadKey.split(":")[0] || m.threadKey;
    return {
      accountId: account.id,
      key: m.placeId ?? `${account.id}:${channel}`,
      kind: m.where === "DM" ? "dm" : "group",
      threadKey: m.threadKey,
      placeId: m.placeId,
    };
  }
  return { accountId: account.id, key: `${account.id}:${m.threadKey}`, kind: "thread", threadKey: m.threadKey, placeId: m.placeId };
}

/** Item id of a conversation (only id-safe characters). */
export const conversationItemId = (ref: ConvRef) => `conv-${ref.key.replace(/[^A-Za-z0-9_.:-]/g, "_")}`;

// ---- Engine ----------------------------------------------------------------------------------

export interface ConvOptions {
  store: Store;
  registry: ConnectorRegistry;
  /** The usable AI of a space, or null. */
  ai: (spaceId: string) => Promise<AI | null>;
  notices?: Notices;
  followUpHours: (spaceId: string) => number;
  /** Quiet time after the last touch before analysing. Default 45 s. */
  quietMs?: number;
  /** Max wait since the first touch. Default 3 min. */
  capMs?: number;
  /** Worker period. 0 disables the timer (tests call drain()). Default 5 s. */
  tickMs?: number;
  /** Backoff after an AI/connector failure. Default 2 min. */
  retryMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

interface Pending {
  id: string;
  spaceId: string;
  accountId: string;
  ref: ConvRef;
  /** Newest message seen by a touch (fallback context and ref). */
  message: Message;
  monitorId: string | null;
  first: number;
  due: number;
  nextTry: number;
  attempts: number;
  rev: number;
  /** Wave 11: a monitor's entry that gave up after MAX_ATTEMPTS. It keeps its payload, is skipped by the worker and is listed as a failure until retried. */
  failed?: { stage: "context" | "analysis"; error: string; lastAt: string };
}

export interface TouchOpts {
  monitorId?: string | null;
  /** Use this ref instead of deriving it from the message (refresh pass). */
  ref?: ConvRef;
  /** Skip the "already seen in this process" check (refresh pass: the conversation really changed). */
  bypassSeen?: boolean;
  /** Re-queue even when the message is the stored `lastMessageId` (the T3 session changed, not the chat). */
  force?: boolean;
}

export class ConversationEngine {
  private pending = new Map<string, Pending>();
  private seen = new Map<string, true>();
  private errors = new Map<string, string>();
  private rr = new Map<string, number>();
  private chain: Promise<void> = Promise.resolve();
  private busy = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private rev = 0;

  constructor(private o: ConvOptions) {
    this.load();
    if (this.pending.size) this.ensureTimer();
  }

  private now = () => (this.o.now ?? Date.now)();
  private log = (m: string) => (this.o.log ?? ((x: string) => console.error(`[conversations] ${x}`)))(m);
  private demo = () => this.o.store.getSetting("demo") === "1";

  // ---- Pending persistence -----------------------------------------------------------------

  private load() {
    try {
      const v = JSON.parse(this.o.store.getSetting(PENDING_KEY) ?? "[]");
      if (Array.isArray(v)) for (const p of v as Pending[]) if (p?.id && p.ref && p.message) this.pending.set(p.id, { ...p, rev: ++this.rev });
    } catch {
      /* corrupt: start empty; the refresh pass recovers changed conversations */
    }
  }

  private save() {
    this.o.store.setSetting(PENDING_KEY, JSON.stringify([...this.pending.values()]));
  }

  // ---- Touch -------------------------------------------------------------------------------

  /** Records that a conversation changed. Debounced: analysed after `quietMs` without new touches (max `capMs`). */
  touch(account: Account, message: Message, opts: TouchOpts = {}) {
    if (this.demo()) return;
    const ref = opts.ref ?? refOf(account, message);
    const id = conversationItemId(ref);
    const sk = `${account.id}:${message.id}`;
    const item = this.o.store.get("item", id);
    if (!opts.force && item?.conversation?.lastMessageId === message.id) return;
    if (!opts.force && !opts.bypassSeen && this.seen.has(sk)) return;
    this.seen.delete(sk);
    this.seen.set(sk, true);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value!);

    const now = this.now();
    const cur = this.pending.get(id);
    const first = cur?.first ?? now;
    const newer = !cur || Number.isNaN(Date.parse(message.at)) || time(message.at) >= time(cur.message.at);
    this.pending.set(id, {
      id, spaceId: account.spaceId, accountId: account.id, ref: cur?.ref ?? ref,
      message: newer ? message : cur!.message,
      monitorId: cur?.monitorId ?? opts.monitorId ?? item?.monitorId ?? this.monitorOfPlace(account.spaceId, ref.placeId),
      first, due: Math.min(now + (this.o.quietMs ?? DEFAULT_QUIET_MS), first + (this.o.capMs ?? DEFAULT_CAP_MS)),
      nextTry: cur?.nextTry ?? 0, attempts: 0, rev: ++this.rev,
    });
    this.save();
    this.ensureTimer();
  }

  /** Re-queues a conversation whose T3 session changed: same debounce, bypassing the "already analysed" checks. */
  retouch(itemId: string) {
    const item = this.o.store.get("item", itemId);
    const conv = item?.conversation;
    if (!item || !conv || !item.message || item.supersededBy) return;
    const account = this.o.store.get("account", conv.ref.accountId);
    if (!account) return;
    this.touch(account, item.message, { ref: conv.ref, monitorId: item.monitorId, force: true });
  }

  /** A message of a monitored place (your own, or a mention) still follows that monitor's rule. */
  private monitorOfPlace(spaceId: string, placeId: string | null): string | null {
    if (!placeId) return null;
    return this.o.store.list("monitor", spaceId).find((mon) => mon.placeIds.includes(placeId))?.id ?? null;
  }

  pendingCount(spaceId: string): number {
    let n = 0;
    for (const p of this.pending.values()) if (p.spaceId === spaceId && !p.failed) n++;
    return n;
  }

  error(spaceId: string): string | null {
    return this.errors.get(spaceId) ?? null;
  }

  /** The account was removed: forget its pending work. */
  dropAccount(accountId: string) {
    for (const [id, p] of this.pending) if (p.accountId === accountId) this.pending.delete(id);
    this.save();
  }

  private ensureTimer() {
    const ms = this.o.tickMs ?? DEFAULT_TICK_MS;
    if (this.timer || ms <= 0) return;
    this.timer = setInterval(() => {
      if (!this.busy) void this.drain();
    }, ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- Profile and corrections ---------------------------------------------------------------

  profileOf(spaceId: string): string {
    return this.o.store.getSetting(`triage.profile.${spaceId}`)?.trim() || DEFAULT_PROFILE;
  }

  setProfile(spaceId: string, profile: string) {
    this.o.store.setSetting(`triage.profile.${spaceId}`, profile.trim());
  }

  /** Newest first. */
  corrections(spaceId: string, max = 30): Correction[] {
    return this.o.store.list("correction", spaceId).sort((a, b) => time(b.at) - time(a.at) || b.id.localeCompare(a.id)).slice(0, max);
  }

  removeCorrection(spaceId: string, id: string): boolean {
    const c = this.o.store.get("correction", id);
    if (!c || c.spaceId !== spaceId) return false;
    this.o.store.delete("correction", id);
    return true;
  }

  private addCorrection(item: Item, kind: Correction["kind"], reason: string) {
    const { store } = this.o;
    store.put("correction", {
      id: `cor-${crypto.randomUUID().slice(0, 8)}`, spaceId: item.spaceId, at: new Date(this.now()).toISOString(), kind,
      reason: clip(reason.trim(), 300),
      sample: { who: clip(item.conversation?.who ?? item.message?.author ?? "", 120), where: clip(item.source, 120), title: clip(item.title, 200), text: clip(item.excerpt, 300) },
    });
    const all = this.corrections(item.spaceId, Infinity);
    for (const old of all.slice(CORRECTIONS_KEPT)) store.delete("correction", old.id);
  }

  // ---- Item actions of the user ----------------------------------------------------------------

  /** "No es para mí": closes it and teaches the AI. */
  notMine(item: Item, reason: string): Item {
    const at = new Date(this.now()).toISOString();
    this.addCorrection(item, "not_mine", reason);
    return this.o.store.put("item", {
      ...item, state: "done", closedAt: at, snoozedUntil: null,
      conversation: { ...item.conversation!, autoClosed: null, userDecision: { at, kind: "not_mine" } },
    });
  }

  /** "Deshacer" on something the AI closed. */
  undoAuto(item: Item, reason: string): Item {
    const at = new Date(this.now()).toISOString();
    this.addCorrection(item, "was_mine", reason);
    return this.o.store.put("item", {
      ...item, state: "open", closedAt: null, snoozedUntil: null,
      conversation: { ...item.conversation!, autoClosed: null, userDecision: { at, kind: "reopen" } },
    });
  }

  /** Done/reopen by hand on a conversation item: the AI will not override it until something newer arrives. */
  decide(item: Item, kind: "done" | "reopen", patch: Partial<Item>): Item {
    const at = new Date(this.now()).toISOString();
    return this.o.store.put("item", {
      ...item, ...patch,
      conversation: { ...item.conversation!, autoClosed: null, userDecision: { at, kind } },
    });
  }

  autoClosedToday(spaceId: string): Item[] {
    const d = new Date(this.now());
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return this.o.store.list("item", spaceId)
      .filter((i) => !i.supersededBy && i.conversation?.autoClosed && time(i.conversation.autoClosed.at) >= midnight)
      .sort((a, b) => time(b.conversation!.autoClosed!.at) - time(a.conversation!.autoClosed!.at) || a.id.localeCompare(b.id));
  }

  // ---- Refresh pass ----------------------------------------------------------------------------

  /** Notices conversations that changed while nobody told us (your replies, others resolving it). */
  async refresh(account: Account, connector: MessageConnector) {
    if (!connector.conversation || this.demo()) return;
    const mine = this.o.store.list("item", account.spaceId)
      .filter((i) => i.conversation?.ref.accountId === account.id && !i.supersededBy && !this.pending.has(i.id));
    const active = mine.filter((i) => i.state === "open" || i.state === "waiting").sort((a, b) => a.id.localeCompare(b.id));
    const since = this.now() - CLOSED_WINDOW_MS;
    const closed = mine
      .filter((i) => i.state === "done" && time(i.closedAt ?? i.conversation!.analyzedAt) >= since)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!(await this.recheck(account, connector, active, account.id, REFRESH_CAP))) return;
    await this.recheck(account, connector, closed, `${account.id}:closed`, REFRESH_CLOSED_CAP);
  }

  /** Round-robin over `items`, `cap` per pass. False when the connector failed (stop hammering it). */
  private async recheck(account: Account, connector: MessageConnector, items: Item[], rrKey: string, cap: number): Promise<boolean> {
    if (!items.length) return true;
    const start = (this.rr.get(rrKey) ?? 0) % items.length;
    const n = Math.min(cap, items.length);
    this.rr.set(rrKey, (start + n) % items.length);
    for (let k = 0; k < n; k++) {
      const it = items[(start + k) % items.length];
      const conv = it.conversation!;
      try {
        const msgs = sortMessages(await connector.conversation!(account, conv.ref, REFRESH_LIMIT));
        const newest = msgs[msgs.length - 1];
        if (newest && newest.id !== conv.lastMessageId) this.touch(account, newest, { ref: conv.ref, monitorId: it.monitorId, bypassSeen: true });
      } catch (e) {
        if (isGone(e)) {
          this.gone(it);
          continue;
        }
        this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
        return false;
      }
    }
    return true;
  }

  /**
   * The conversation's message was deleted at the source: nothing left to answer, so it closes by itself
   * ("descartados", undoable). Never while T3 works on it. Returns the item as it is now.
   */
  gone(item: Item): Item {
    const cur = this.o.store.get("item", item.id) ?? item;
    if (!cur.conversation || cur.agentRun?.status === "working") return cur;
    if (cur.state === "done") return cur;
    const at = new Date(this.now()).toISOString();
    const account = cur.message ? this.o.store.get("account", cur.message.accountId) : undefined;
    const source = (account && this.o.registry.get(account.kind)?.info.displayName) || "la fuente";
    const why = `El mensaje fue borrado en ${source}.`;
    return this.o.store.put("item", {
      ...cur, state: "done", closedAt: at, snoozedUntil: null,
      conversation: { ...cur.conversation, status: "resuelto", why, autoClosed: { at, reason: why } },
    });
  }

  // ---- Overdue ---------------------------------------------------------------------------------

  /** Waiting items whose deadline passed become "vencido" and come back to Ahora. */
  checkOverdue() {
    const { store } = this.o;
    const now = this.now();
    for (const it of store.list("item")) {
      const f = it.followUp;
      if (it.supersededBy || it.state !== "waiting" || !f || f.status !== "esperando" || now <= time(f.dueAt)) continue;
      const next = store.update("item", it.id, { state: "open", snoozedUntil: null, waitingSince: f.dueAt, followUp: { ...f, status: "vencido" } });
      if (next) this.o.notices?.add(next, `overdue-${f.dueAt}`, `Sin respuesta de ${f.who}`, it.title);
    }
  }

  // ---- Migration -------------------------------------------------------------------------------

  /** Once: per-message items still alive become conversation items (the old ones are superseded). */
  migrate() {
    const { store } = this.o;
    if (this.demo() || store.getSetting(MIGRATED_KEY) === "1") return;
    const at = new Date(this.now()).toISOString();
    for (const it of store.list("item")) {
      const m = it.message;
      if (!m || it.conversation || it.supersededBy) continue;
      if (it.origin !== "direct" && it.origin !== "monitor" && it.origin !== "outgoing") continue;
      if (it.state !== "open" && it.state !== "waiting" && it.state !== "snoozed") continue;
      const account = store.get("account", m.accountId);
      if (!account) continue;
      const ref = refOf(account, m);
      this.touch(account, it.origin === "outgoing" ? { ...m, mine: true } : m, { monitorId: it.monitorId });
      store.update("item", it.id, { state: "done", closedAt: at, supersededBy: conversationItemId(ref) });
    }
    store.setSetting(MIGRATED_KEY, "1");
  }

  // ---- Worker ----------------------------------------------------------------------------------

  /** Analyses the due conversations now (`force`: all of them, ignoring debounce and backoff). Serialized; never throws. */
  drain(opts: { force?: boolean; only?: Set<string> } = {}): Promise<void> {
    this.chain = this.chain
      .then(async () => {
        this.busy = true;
        try {
          await this.pass(!!opts.force, opts.only);
        } finally {
          this.busy = false;
        }
      })
      .catch((e) => this.log(errMsg(e)));
    return this.chain;
  }

  private async pass(force: boolean, only?: Set<string>) {
    if (this.demo()) return;
    const now = this.now();
    const due = [...this.pending.values()]
      .filter((p) => (!only || only.has(p.id)) && (force || (!p.failed && p.due <= now && p.nextTry <= now))).sort((a, b) => a.first - b.first || a.id.localeCompare(b.id));
    const groups = new Map<string, Pending[]>();
    for (const p of due) groups.set(`${p.spaceId}|${p.accountId}`, [...(groups.get(`${p.spaceId}|${p.accountId}`) ?? []), p]);
    for (const group of groups.values()) {
      for (let i = 0; i < group.length; i += BATCH) {
        try {
          await this.analyzeBatch(group.slice(i, i + BATCH));
        } catch (e) {
          this.log(errMsg(e));
        }
      }
    }
  }

  /**
   * One more failed attempt for each entry. A monitor's entry gives up after MAX_ATTEMPTS (kept as a failure,
   * never dropped); direct conversations just keep backing off.
   */
  private fail(ps: Pending[], stage: "context" | "analysis", error: string) {
    const lastAt = new Date(this.now()).toISOString();
    for (const p of ps) {
      const cur = this.pending.get(p.id);
      if (!cur) continue;
      cur.attempts++;
      if (cur.monitorId && (cur.failed || cur.attempts >= MAX_ATTEMPTS)) cur.failed = { stage, error: clip(error, 200), lastAt };
      else cur.nextTry = this.now() + (this.o.retryMs ?? DEFAULT_RETRY_MS);
    }
    this.save();
  }

  /** Wave 11: the monitor's entries that stopped retrying by themselves, newest first. */
  failures(monitorId: string): MonitorFailure[] {
    return [...this.pending.values()]
      .filter((p) => p.failed && p.monitorId === monitorId)
      .map((p): MonitorFailure => {
        const m = p.message;
        const where = m.where && m.where !== "DM" && m.where !== "grupo" ? m.where : (this.o.store.get("place", m.placeId ?? "")?.name ?? m.where ?? "");
        const t = new Date(m.at);
        const hhmm = Number.isNaN(t.getTime()) ? "" : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
        const head = [where, m.author, hhmm].filter(Boolean).join(" · ");
        const full = `${head} · «${firstLine(m.text)}»`;
        return {
          id: p.id, monitorId, placeId: m.placeId ?? p.ref.placeId ?? "", stage: p.failed!.stage, label: full.length > 120 ? `${full.slice(0, 118)}…»` : full,
          error: p.failed!.error, attempts: p.attempts, lastAt: p.failed!.lastAt, url: m.url || null,
        };
      })
      .sort((a, b) => time(b.lastAt) - time(a.lastAt) || a.id.localeCompare(b.id));
  }

  /** Wave 11: analyses the monitor's failed entries now (all, or `id`). Waits for the result, at most RETRY_WAIT_MS. */
  async retry(monitorId: string, id?: string) {
    const ids = new Set([...this.pending.values()].filter((p) => p.failed && p.monitorId === monitorId && (!id || p.id === id)).map((p) => p.id));
    if (!ids.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.drain({ force: true, only: ids }), new Promise<void>((r) => (timer = setTimeout(r, RETRY_WAIT_MS)))]);
    clearTimeout(timer);
  }

  private backoff(ps: Pending[]) {
    const t = this.now() + (this.o.retryMs ?? DEFAULT_RETRY_MS);
    for (const p of ps) {
      const cur = this.pending.get(p.id);
      if (cur) cur.nextTry = t;
    }
    this.save();
  }

  private async analyzeBatch(batch: Pending[]) {
    const { store, registry } = this.o;
    const account = store.get("account", batch[0].accountId);
    if (!account) {
      batch.forEach((p) => this.pending.delete(p.id));
      this.save();
      return;
    }
    const connector = registry.get(account.kind);
    if (!connector) return this.backoff(batch);
    const ai = await this.o.ai(account.spaceId);
    if (!ai) {
      this.errors.set(account.spaceId, "No hay una IA lista para analizar las conversaciones");
      return this.fail(batch, "analysis", "No hay una IA lista para analizar (revisa la cuenta de Claude en Ajustes)");
    }

    const contexts = new Map<string, Message[]>();
    const failed: Pending[] = [];
    let readError = "";
    for (const p of batch) {
      try {
        const got = connector.conversation ? await connector.conversation(account, p.ref, CONTEXT) : await connector.thread(account, p.message);
        const all = got.some((m) => m.id === p.message.id) ? got : [...got, p.message];
        contexts.set(p.id, sortMessages(all));
      } catch (e) {
        this.log(`${account.kind}/${account.id}: ${errMsg(e)}`);
        readError = errMsg(e);
        failed.push(p);
      }
    }
    if (failed.length) this.fail(failed, "context", `No se pudo leer la conversación: ${readError}`);
    const ready = batch.filter((p) => contexts.has(p.id));
    if (!ready.length) return;

    const monitors = new Map<string, Monitor | null>();
    const monitorOf = (p: Pending) => {
      if (!p.monitorId) return null;
      if (!monitors.has(p.monitorId)) monitors.set(p.monitorId, store.get("monitor", p.monitorId));
      return monitors.get(p.monitorId)!;
    };
    const inputs: ConversationInput[] = ready.map((p) => {
      const prev = store.get("item", p.id);
      const msgs = contexts.get(p.id)!;
      const mon = monitorOf(p);
      return {
        id: p.id, kind: p.ref.kind, where: whereOf(p.ref, msgs, p.message, store.get("place", p.message.placeId ?? "")?.name),
        monitor: mon ? { name: mon.name, rule: mon.rule } : null, messages: msgs,
        previous: prev?.conversation ? { status: prev.conversation.status, title: prev.title, why: prev.conversation.why } : null,
        userDecision: prev?.conversation?.userDecision?.kind ?? null,
        ...(prev?.agentRun ? { agent: { status: prev.agentRun.status, project: prev.agentRun.projectName, reply: prev.agentRun.reply ? clip(prev.agentRun.reply, AGENT_REPLY_MAX) : null, startedAt: prev.agentRun.startedAt } } : {}),
      };
    });
    const me = [...contexts.values()].flat().find((m) => m.mine && m.author)?.author ?? account.name;

    let verdicts: ConversationVerdict[];
    try {
      verdicts = await ai.analyze(this.profileOf(account.spaceId), this.corrections(account.spaceId, 15), inputs, me);
    } catch (e) {
      this.errors.set(account.spaceId, errMsg(e));
      this.log(`IA: ${errMsg(e)}`);
      return this.fail(ready, "analysis", `La IA falló: ${errMsg(e)}`);
    }
    this.errors.delete(account.spaceId);

    for (const p of ready) {
      const v = verdicts.find((x) => x.id === p.id);
      if (!v || !isStatus(v.status)) {
        this.fail([p], "analysis", "La IA no devolvió veredicto");
        continue;
      }
      try {
        this.apply(account, connector, p, contexts.get(p.id)!, v, monitorOf(p));
      } catch (e) {
        this.log(`${p.id}: ${errMsg(e)}`);
        continue;
      }
      // Touched again while the AI was working: it stays pending for another round.
      if (this.pending.get(p.id)?.rev === p.rev) this.pending.delete(p.id);
    }
    this.save();
  }

  // ---- Applying a verdict ----------------------------------------------------------------------

  private apply(account: Account, connector: MessageConnector, p: Pending, msgs: Message[], v: ConversationVerdict, mon: Monitor | null) {
    const { store } = this.o;
    const nowIso = new Date(this.now()).toISOString();
    const prev = store.get("item", p.id);
    const newest = msgs[msgs.length - 1];
    const others = msgs.filter((m) => !m.mine);
    const lastOther = others[others.length - 1];
    const lastMineIdx = msgs.map((m) => !!m.mine).lastIndexOf(true);
    const lastMine = lastMineIdx >= 0 ? msgs[lastMineIdx] : undefined;
    const iso = (m: Message) => (Number.isNaN(Date.parse(m.at)) ? nowIso : m.at);

    const decision = prev?.conversation?.userDecision;
    if (prev?.conversation && decision && !msgs.some((m) => !m.mine && time(m.at) > time(decision.at))) {
      // Your manual decision stands until someone else writes something newer (your own messages keep it): metadata only.
      store.put("item", {
        ...prev,
        conversation: { ...prev.conversation, messages: msgs.length, lastMessageId: newest.id, lastMessageAt: iso(newest), analyzedAt: nowIso },
      });
      return;
    }

    const status: ConvStatus = v.status;
    const closing = status === "resuelto" || status === "info";
    if (closing && !prev && !lastOther) return; // nothing from others: nothing to show

    const monitorId = prev?.monitorId ?? mon?.id ?? null;
    const monitor = mon ?? (monitorId ? store.get("monitor", monitorId) : null);
    const origin = monitorId ? "monitor" : "direct";
    const msg = lastOther ?? newest;
    const place = msg.placeId ? store.get("place", msg.placeId) : null;
    const title = clip(v.title?.trim() || firstLine(msg.text), 200);
    const hours = this.o.followUpHours(account.spaceId);
    const prevStatus = prev?.conversation?.status;
    const sameMessage = prev?.message?.id === msg.id;

    let state: Item["state"] = prev?.state ?? "done";
    let waitingSince = prev?.waitingSince ?? iso(msg);
    let followUp: FollowUp | null = prev?.followUp ?? null;
    let closedAt = prev?.closedAt ?? null;
    let autoClosed: Conversation["autoClosed"] = null;
    let snoozedUntil = prev?.snoozedUntil ?? null;
    let notice: { key: string; title: string; body: string } | null = null;
    const becameTeToca = !prev || prevStatus !== "te_toca" || prev.state === "done";

    if (status === "te_toca") {
      state = prev?.state === "snoozed" && snoozedUntil && time(snoozedUntil) > this.now() ? "snoozed" : "open";
      if (state === "open") snoozedUntil = null;
      closedAt = null;
      const firstAfter = lastMine ? msgs.slice(lastMineIdx + 1).find((m) => !m.mine) : undefined;
      waitingSince = iso(firstAfter ?? newest);
      if (prevStatus === "esperas" || prev?.followUp?.status === "esperando" || prev?.followUp?.status === "vencido") {
        followUp = prev?.followUp && lastOther ? { ...prev.followUp, status: "respondio", reply: lastOther } : (prev?.followUp ?? null);
        if (followUp?.status === "respondio" && lastOther) notice = { key: `answered-${lastOther.id}`, title: `${followUp.who} respondió`, body: title };
      } else if (followUp?.status !== "respondio") {
        followUp = null;
      }
      if (!notice && becameTeToca && state === "open" && (v.asksSomething || (monitor?.notify ?? false))) {
        const source = `${connector.info.displayName} · ${msg.where ?? place?.name ?? account.name}`;
        notice = { key: `conv-${newest.id}`, title: monitor ? `${monitor.name} · ${source}` : source, body: title };
      }
    } else if (status === "esperas") {
      const sent = lastMine ?? newest;
      const sentAt = Number.isNaN(Date.parse(sent.at)) ? new Date(this.now()) : new Date(sent.at);
      const pf = prev?.followUp;
      const same = !!pf && pf.sentAt === sentAt.toISOString();
      const overdue = same && pf!.status === "vencido" && prev!.state === "open";
      followUp = {
        kind: p.ref.kind === "dm" ? "dm" : p.ref.kind === "group" ? "mpim" : "thread",
        who: v.who || pf?.who || "?", sentText: sent.text, sentAt: sentAt.toISOString(),
        dueAt: same ? pf!.dueAt : addBusinessHours(sentAt, hours).toISOString(),
        status: overdue ? "vencido" : "esperando", reply: null,
      };
      state = overdue ? "open" : "waiting";
      waitingSince = overdue ? prev!.waitingSince : sentAt.toISOString();
      snoozedUntil = null;
      closedAt = null;
    } else {
      // resuelto / info (never while T3 is still working on it: it stays as it was)
      if (prev?.agentRun?.status === "working") {
        autoClosed = null;
      } else if (!prev || prev.state === "open" || prev.state === "waiting" || prev.state === "snoozed") {
        state = "done";
        closedAt = nowIso;
        autoClosed = { at: nowIso, reason: v.why };
        snoozedUntil = null;
      } else {
        autoClosed = prev.conversation?.autoClosed ?? null; // already done: keep who closed it
      }
    }

    const conversation: Conversation = {
      ref: { ...p.ref, threadKey: newest.threadKey || p.ref.threadKey },
      status, why: clip(v.why ?? "", 400), who: clip(v.who ?? "", 120), messages: msgs.length,
      lastMessageId: newest.id, lastMessageAt: iso(newest), analyzedAt: nowIso, autoClosed,
      userDecision: prev?.conversation?.userDecision ?? null,
    };
    const base: Item = prev ?? {
      id: p.id, spaceId: account.spaceId, origin, source: "", title, excerpt: "", url: null, waitingSince, asksSomething: false,
      verdict: null, monitorId, state, snoozedUntil: null, draft: null, agentRun: null, message: msg, repliedAt: null,
    };
    const fromBot = msgs[0]?.bot === true || base.fromBot === true;
    const item = store.put("item", {
      ...base, ...(fromBot ? { fromBot } : {}), origin, monitorId, title, state, waitingSince, snoozedUntil, followUp, closedAt, conversation,
      source: `${connector.info.displayName} · ${msg.where ?? place?.name ?? account.name}`,
      excerpt: excerptOf(msg.text), url: msg.url || null, message: msg, asksSomething: v.asksSomething === true,
      verdict: monitorId ? (status === "te_toca" || status === "esperas" ? "work" : status === "info" ? "info" : "resolved") : null,
      // A new message makes the old draft and the "already replied" lock stale.
      draft: sameMessage ? base.draft : null, repliedAt: sameMessage ? base.repliedAt ?? null : null,
      // Wave 12: a conversation that turns "te toca" again (after you answered or it closed) is a new job for its monitor flow.
      ...(status === "te_toca" && becameTeToca && prev ? { flowFor: null, flowError: null } : {}),
    });
    if (notice) this.o.notices?.add(item, notice.key, notice.title, notice.body);
  }
}

function isStatus(s: unknown): s is ConvStatus {
  return s === "te_toca" || s === "esperas" || s === "resuelto" || s === "info";
}

/** Oldest first, unique by id (stable for equal times). */
function sortMessages(msgs: Message[]): Message[] {
  const seen = new Set<string>();
  return msgs
    .filter((m) => !seen.has(m.id) && !!seen.add(m.id))
    .map((m, i) => ({ m, i }))
    .sort((a, b) => time(a.m.at) - time(b.m.at) || a.i - b.i)
    .map((x) => x.m);
}

function whereOf(ref: ConvRef, msgs: Message[], last: Message, placeName?: string): string {
  const people = [...new Set(msgs.filter((m) => !m.mine && m.author).map((m) => m.author))].slice(0, 5).join(", ");
  if (ref.kind === "dm") return people ? `DM con ${people}` : "DM";
  if (ref.kind === "group") return people ? `grupo con ${people}` : "grupo";
  const place = last.where && last.where !== "DM" && last.where !== "grupo" ? last.where : placeName;
  return place ? `${place} (hilo)` : "hilo";
}
