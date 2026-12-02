import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost, Classification, ConversationInput, ConversationVerdict } from "../src/ai/types";
import { createApp } from "../src/app";
import { ConnectorRegistry } from "../src/connectors/registry";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { AppState } from "../src/contract";
import { ConversationEngine, DEFAULT_PROFILE, conversationItemId, refOf } from "../src/conversations";
import { MessageEngine } from "../src/messages";
import type { Account, ConvRef, Correction, Item, Message } from "../src/model";
import { buildQueue, buildResolved, buildSnoozed, buildWaiting } from "../src/queue";
import { badgeCount } from "../src/notices";
import { Store } from "../src/store";

const idle: AgentAdapter = {
  kind: "t3", displayName: "Fake",
  detect: async () => ({ installed: true, running: true }),
  listProjects: async () => [], listSessions: async () => [],
  get: async () => ({ status: "done", lastReply: null, url: "u" }),
};

const MIN = 60_000;
const T0 = Date.parse("2026-11-24T14:00:00Z");
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

interface MOpts { mine?: boolean; ch?: string; where?: string; author?: string; thread?: string }
/** A message `min` minutes after T0. Default: a DM (channel D1) from Lucas. */
const m = (id: string, text: string, min: number, o: MOpts = {}): Message => {
  const ch = o.ch ?? "D1";
  const where = o.where ?? "DM";
  return {
    id: `a1:${ch}:${id}`, accountId: "a1", placeId: where === "DM" || where === "grupo" ? `a1:${ch}` : `a1:${ch}`,
    author: o.mine ? "Yo" : (o.author ?? "Lucas"), text, at: at(min), url: `https://x/${id}`,
    threadKey: o.thread ?? `${ch}:${id}`, where, ...(o.mine ? { mine: true } : {}),
  };
};

class Conn implements MessageConnector {
  info = { kind: "fake", displayName: "Slack", auth: "token" as const, fields: [], sendsAs: "you" as const };
  /** Everything said so far: what conversation() reads. */
  log: Message[] = [];
  direct: Message[] = [];
  placed: Message[] = [];
  sent: Message[] = [];
  convCalls: { key: string; limit: number }[] = [];
  convFails = false;
  withConversation = true;
  async connect(): Promise<Account> { throw new Error("no"); }
  async disconnect() {}
  async listPlaces(a: Account) { return [{ id: `${a.id}:C1`, accountId: a.id, name: "#infra", kind: "channel" as const }]; }
  async fetchNew(_a: Account, _p: unknown, _c: Cursor) { return { messages: this.placed, cursor: { value: "f" } }; }
  async directToMe(_a: Account, _c: Cursor) { return { messages: this.direct, cursor: { value: "d" } }; }
  async sentByMe(_a: Account, _c: Cursor) { return { messages: this.sent.map((x) => ({ ...x, kind: "dm" as const, who: "x" })), cursor: { value: "s" } }; }
  async thread(_a: Account, msg: Message) { return this.log.filter((x) => x.threadKey === msg.threadKey).concat(this.log.some((x) => x.id === msg.id) ? [] : [msg]); }
  conversation?: (a: Account, ref: ConvRef, limit: number) => Promise<Message[]> = async (a, ref, limit) => {
    this.convCalls.push({ key: ref.key, limit });
    if (this.convFails) throw new Error("boom");
    return this.log.filter((x) => refOf(a, x).key === ref.key).sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).slice(-limit);
  };
  /** Someone else writes (also visible to directToMe). */
  say(...ms: Message[]) { this.log.push(...ms); this.direct = ms; }
  /** You write (visible to sentByMe and conversation). */
  own(...ms: Message[]) { this.log.push(...ms); this.sent = ms; }
}

type Script = (c: ConversationInput) => Partial<ConversationVerdict> | null;

class FakeAI implements AI {
  async findSessions(): Promise<never[]> {
    return [];
  }
  ok = true;
  fail: string | null = null;
  batches: ConversationInput[][] = [];
  profiles: string[] = [];
  corrections: Correction[][] = [];
  mes: string[] = [];
  /** Per-conversation script; default: te_toca. null = skip it (omit from the answer). */
  script: Script = () => ({});
  async analyze(profile: string, corrections: Correction[], inputs: ConversationInput[], me: string): Promise<ConversationVerdict[]> {
    if (this.fail) throw new Error(this.fail);
    this.batches.push(inputs);
    this.profiles.push(profile);
    this.corrections.push(corrections);
    this.mes.push(me);
    const out: ConversationVerdict[] = [];
    for (const c of inputs) {
      const s = this.script(c);
      if (s === null) continue;
      const last = c.messages[c.messages.length - 1];
      out.push({ id: c.id, status: "te_toca", title: `T: ${last.text}`, why: "porque sí", who: "Lucas", asksSomething: true, ...s });
    }
    return out;
  }
  async ready() { return this.ok; }
  async classify(): Promise<Classification[]> { return []; }
  async summarize() { return []; }
  async draft() { return "x"; }
  async agentPrompt() { return "x"; }
  async brief() { return ""; }
  async digest() { return []; }
  async cluster() { return { topics: [] }; }
  async areas() { return { areas: [] }; }
}

const W = "/h/.claude-work";
let store: Store;
let conn: Conn;
let ai: FakeAI;
let app: ReturnType<typeof createApp>;
let clock = T0 + 10 * MIN;
const acct: Account = { id: "a1", spaceId: "sp1", kind: "fake", name: "ws", me: "UME" };

const host = (): AiHost => ({
  providers: async () => [{ provider: "claude", displayName: "Claude Code", installed: true, version: "1", accounts: [{ account: W, label: "work", loggedIn: true }] }],
  forChoice: () => ai,
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const getState = async () => (await call("GET", "/state")).body as AppState;
const item = (id: string) => store.get("item", id)!;
/** A scheduled pass plus the conversation worker; quiet time 0, so everything touched is due. */
const tick = async () => {
  await app.sync.tick();
  await app.conversations.drain();
};
const D1 = "conv-a1:D1";

function build(opts: { quietMs?: number } = {}) {
  app = createApp({
    store, token: "tok", adapter: idle, connectors: [conn], ai: host(),
    conversations: { quietMs: opts.quietMs ?? 0, tickMs: 0, now: () => clock },
  });
}

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-conv-")));
  conn = new Conn();
  ai = new FakeAI();
  clock = T0 + 10 * MIN;
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: W }));
  store.put("space", { id: "sp1", name: "A", letter: "A", color: "#111111", order: 0 });
  store.put("space", { id: "sp2", name: "B", letter: "B", color: "#222222", order: 1 });
  store.put("account", acct);
  store.setSetting("activeSpace", "sp1");
  build();
});

// ---- Identity --------------------------------------------------------------------------------

describe("refOf", () => {
  test("DM and group use the place; threads use account + threadKey", () => {
    expect(refOf(acct, m("1", "x", 0))).toEqual({ accountId: "a1", key: "a1:D1", kind: "dm", threadKey: "D1:1", placeId: "a1:D1" });
    expect(refOf(acct, m("2", "x", 0, { ch: "G1", where: "grupo" }))).toMatchObject({ key: "a1:G1", kind: "group" });
    const t = { ...m("3", "x", 0, { where: "#infra", ch: "C1", thread: "C1:1700.1" }) };
    expect(refOf(acct, t)).toEqual({ accountId: "a1", key: "a1:C1:1700.1", kind: "thread", threadKey: "C1:1700.1", placeId: "a1:C1" });
  });

  test("a DM without placeId falls back to the channel part of the threadKey", () => {
    const x: Message = { ...m("4", "x", 0), placeId: null, threadKey: "D9:1700.5" };
    expect(refOf(acct, x)).toMatchObject({ key: "a1:D9", kind: "dm", placeId: null });
    expect(refOf(acct, { ...x, threadKey: "D9:1800.1" }).key).toBe("a1:D9"); // same DM whatever the thread
  });

  test("item ids keep only safe characters", () => {
    expect(conversationItemId(refOf(acct, m("1", "x", 0)))).toBe("conv-a1:D1");
    expect(conversationItemId({ ...refOf(acct, m("1", "x", 0)), key: "a b/c?d" })).toBe("conv-a_b_c_d");
  });
});

// ---- Debounce ----------------------------------------------------------------------------------

describe("touch: debounce and cap", () => {
  let now = T0;
  let eng: ConversationEngine;
  beforeEach(() => {
    now = T0;
    conn.log = [m("1", "hola", 0), m("2", "¿estás?", 1)];
    eng = new ConversationEngine({
      store, registry: new ConnectorRegistry([conn]), ai: async () => ai, followUpHours: () => 24,
      tickMs: 0, now: () => now, log: () => {},
    });
  });
  const analyses = () => ai.batches.length;

  test("analyses after 45 s of quiet; every touch pushes it back", async () => {
    eng.touch(acct, conn.log[0]);
    now = T0 + 44_000;
    await eng.drain();
    expect(analyses()).toBe(0);
    eng.touch(acct, conn.log[1]); // pushes the deadline to +89 s
    now = T0 + 88_000;
    await eng.drain();
    expect(analyses()).toBe(0);
    now = T0 + 90_000;
    await eng.drain();
    expect(analyses()).toBe(1);
    expect(ai.batches[0][0].messages.map((x) => x.id)).toEqual(["a1:D1:1", "a1:D1:2"]); // one analysis, both messages
  });

  test("the total wait is capped at 3 minutes since the first touch", async () => {
    // A chatty conversation: a new message every 30 s never lets the quiet period pass.
    for (let i = 0; i < 7; i++) {
      eng.touch(acct, { ...m(`c${i}`, "más", 0), at: new Date(now).toISOString() });
      now += 30_000;
    }
    now = T0 + 179_000;
    await eng.drain();
    expect(analyses()).toBe(0);
    now = T0 + 181_000;
    await eng.drain();
    expect(analyses()).toBe(1);
  });

  test("the same message touched twice, or already analysed, is ignored", async () => {
    eng.touch(acct, conn.log[1]);
    eng.touch(acct, conn.log[1]);
    expect(eng.pendingCount("sp1")).toBe(1);
    now = T0 + 60_000;
    await eng.drain();
    eng.touch(acct, conn.log[1]); // equals conversation.lastMessageId
    expect(eng.pendingCount("sp1")).toBe(0);
  });

  test("pending work survives a restart", async () => {
    eng.touch(acct, conn.log[1]);
    const again = new ConversationEngine({ store, registry: new ConnectorRegistry([conn]), ai: async () => ai, followUpHours: () => 24, tickMs: 0, now: () => now, log: () => {} });
    expect(again.pendingCount("sp1")).toBe(1);
    now = T0 + 60_000;
    await again.drain();
    expect(item(D1)).toBeTruthy();
  });

  test("at most 6 conversations per AI call", async () => {
    for (let i = 0; i < 7; i++) eng.touch(acct, m("x", `hola ${i}`, 0, { ch: `D${i + 10}` }));
    conn.log = [];
    for (let i = 0; i < 7; i++) conn.log.push(m("x", `hola ${i}`, 0, { ch: `D${i + 10}` }));
    now = T0 + 60_000;
    await eng.drain();
    expect(ai.batches.map((b) => b.length)).toEqual([6, 1]);
  });
});

// ---- Analysis ----------------------------------------------------------------------------------

describe("one item per conversation", () => {
  test("many messages of a DM become one item that reads them all", async () => {
    conn.log = [m("1", "hola", 0), m("2", "tengo un tema", 1), m("3", "¿puedes revisar el PR?", 2)];
    conn.direct = [...conn.log];
    await tick();
    expect(store.list("item")).toHaveLength(1);
    expect(ai.batches).toHaveLength(1);
    const input = ai.batches[0][0];
    expect(input).toMatchObject({ id: D1, kind: "dm", where: "DM con Lucas", monitor: null, previous: null, userDecision: null });
    expect(input.messages).toHaveLength(3);
    expect(conn.convCalls).toContainEqual({ key: "a1:D1", limit: 25 });
    const it = item(D1);
    expect(it).toMatchObject({
      origin: "direct", state: "open", title: "T: ¿puedes revisar el PR?", asksSomething: true, source: "Slack · DM",
      url: "https://x/3", verdict: null, waitingSince: at(2),
    });
    expect(it.message!.id).toBe("a1:D1:3");
    expect(it.conversation).toMatchObject({ status: "te_toca", why: "porque sí", who: "Lucas", messages: 3, lastMessageId: "a1:D1:3", lastMessageAt: at(2), autoClosed: null });
    expect((await getState()).queue.map((q) => q.item.id)).toEqual([D1]);
  });

  test("where describes DMs, groups and threads for the AI", async () => {
    conn.log = [
      m("g1", "uno", 0, { ch: "G1", where: "grupo", author: "Nati" }), m("g2", "dos", 1, { ch: "G1", where: "grupo", author: "Domi" }),
      m("t1", "hilo", 2, { ch: "C1", where: "#infra", thread: "C1:1.1" }),
    ];
    conn.direct = [...conn.log];
    await tick();
    const wheres = Object.fromEntries(ai.batches[0].map((c) => [c.kind, c.where]));
    expect(wheres).toEqual({ group: "grupo con Nati, Domi", thread: "#infra (hilo)" });
  });

  test("waitingSince is the first message of others after your last one", async () => {
    conn.log = [m("1", "viejo", 0), m("2", "ya lo hice", 5, { mine: true }), m("3", "gracias, y otra cosa", 8), m("4", "¿puedes?", 9)];
    conn.direct = [conn.log[3]];
    await tick();
    expect(item(D1).waitingSince).toBe(at(8));
    expect(ai.mes).toEqual(["Yo"]); // me = author of your own messages
  });

  test("without conversation() it falls back to thread()", async () => {
    conn.conversation = undefined;
    conn.log = [m("1", "hola", 0, { thread: "D1:1" }), m("2", "¿sí?", 1, { thread: "D1:1" })];
    conn.direct = [conn.log[1]];
    await tick();
    expect(ai.batches[0][0].messages.map((x) => x.id)).toEqual(["a1:D1:1", "a1:D1:2"]);
  });
});

describe("states", () => {
  test("te_toca → you reply → resuelto: closed by itself with the reason, listed for today, out of Resueltas", async () => {
    conn.log = [m("1", "¿puedes revisar?", 0)];
    conn.direct = [...conn.log];
    await tick();
    expect(item(D1).state).toBe("open");

    // You answer (live own message, or the sent-by-me search).
    ai.script = (c) => (c.messages.some((x) => x.mine) ? { status: "resuelto", why: "Ya le respondiste", asksSomething: false } : {});
    conn.own(m("2", "listo, revisado", 5, { mine: true }));
    conn.direct = [];
    await tick();
    const it = item(D1);
    expect(it).toMatchObject({ state: "done", conversation: { status: "resuelto", autoClosed: { reason: "Ya le respondiste" }, lastMessageId: "a1:D1:2" } });
    expect(it.closedAt).toBeTruthy();
    expect(ai.batches[1][0].previous).toMatchObject({ status: "te_toca", title: "T: ¿puedes revisar?" });
    const s = await getState();
    expect(s.queue).toEqual([]);
    expect(s.resolved).toEqual([]);
    expect(s.triage.autoClosedToday.map((i) => i.id)).toEqual([D1]);
  });

  test("autoClosedToday only has today's, newest first", async () => {
    const mk = (id: string, atIso: string): Item => ({
      id, spaceId: "sp1", origin: "direct", source: "s", title: id, excerpt: "", url: null, waitingSince: atIso, asksSomething: false, verdict: null,
      monitorId: null, state: "done", snoozedUntil: null, draft: null, agentRun: null,
      conversation: { ref: { accountId: "a1", key: id, kind: "dm", threadKey: "t", placeId: null }, status: "info", why: "w", who: "", messages: 1, lastMessageId: "m", lastMessageAt: atIso, analyzedAt: atIso, autoClosed: { at: atIso, reason: "r" } },
    });
    const d = new Date(clock);
    const today = (h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 0).toISOString();
    store.put("item", mk("a", today(1)));
    store.put("item", mk("b", today(2)));
    store.put("item", mk("old", new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 23, 0).toISOString()));
    expect((await getState()).triage.autoClosedToday.map((i) => i.id)).toEqual(["b", "a"]);
  });

  test("esperas → waiting with followUp; the answer → te_toca with respondio; dueAt kept while sentAt is the same", async () => {
    ai.script = (c) => {
      const last = c.messages[c.messages.length - 1];
      return last.mine ? { status: "esperas", who: "Lucas", asksSomething: false } : { status: "te_toca" };
    };
    conn.own(m("1", "Lucas, ¿lo revisas?", 0, { mine: true }));
    await tick();
    let it = item(D1);
    expect(it.state).toBe("waiting");
    expect(it.followUp).toMatchObject({ kind: "dm", who: "Lucas", sentText: "Lucas, ¿lo revisas?", sentAt: at(0), status: "esperando", reply: null });
    expect(it.waitingSince).toBe(at(0));
    expect(it.conversation!.autoClosed).toBeNull();
    const due = it.followUp!.dueAt;
    expect(Date.parse(due)).toBeGreaterThan(T0);

    // Analysed again for an unrelated reason (a message of yours is not newer): same deadline.
    conn.own(m("1b", "(edit)", 0, { mine: true }));
    conn.log.pop();
    await app.conversations.drain({ force: true });
    expect(item(D1).followUp!.dueAt).toBe(due);

    conn.say(m("2", "Sí, ya lo vi", 30));
    await tick();
    it = item(D1);
    expect(it.state).toBe("open");
    expect(it.followUp).toMatchObject({ status: "respondio", reply: { id: "a1:D1:2" } });
    expect(it.waitingSince).toBe(at(30));
    expect((await getState()).notices.map((n) => n.title)).toContain("Lucas respondió");
  });

  test("group and thread follow-ups map to mpim and thread", async () => {
    ai.script = () => ({ status: "esperas", who: "Nati, Domi" });
    conn.own(m("1", "¿alguien?", 0, { mine: true, ch: "G1", where: "grupo" }), m("2", "¿y en el hilo?", 1, { mine: true, ch: "C1", where: "#infra", thread: "C1:9.9" }));
    await tick();
    expect(item("conv-a1:G1").followUp!.kind).toBe("mpim");
    expect(item("conv-a1:C1:9.9").followUp!.kind).toBe("thread");
  });

  test("info for a new conversation is stored done and auto-closed, not in the queue; nothing from others → not stored", async () => {
    ai.script = (c) => ({ status: "info", why: "Solo saluda", title: c.messages[0].text });
    conn.say(m("1", "buen día!", 0));
    conn.own(m("2", "gracias", 1, { mine: true, ch: "D2" })); // only yours: nothing to show
    await tick();
    const it = item(D1);
    expect(it).toMatchObject({ state: "done", conversation: { status: "info", autoClosed: { reason: "Solo saluda" } } });
    expect(store.get("item", "conv-a1:D2")).toBeNull();
    const s = await getState();
    expect(s.queue).toEqual([]);
    expect(s.resolved).toEqual([]);
    expect(s.triage.autoClosedToday.map((i) => i.id)).toEqual([D1]);
    expect(s.badge).toBe(0);
  });

  test("a closed conversation reopens as te_toca when someone writes again", async () => {
    ai.script = (c) => (c.messages.length < 2 ? { status: "info" } : { status: "te_toca" });
    conn.say(m("1", "hola", 0));
    await tick();
    expect(item(D1).state).toBe("done");
    conn.say(m("2", "¿me ayudas?", 20));
    await tick();
    expect(item(D1)).toMatchObject({ state: "open", closedAt: null, conversation: { autoClosed: null } });
  });

  test("a snoozed item stays snoozed on te_toca while the snooze lasts", async () => {
    conn.say(m("1", "¿me ayudas?", 0));
    await tick();
    const until = new Date(clock + 60 * MIN).toISOString();
    await call("POST", `/items/${D1}`, { action: "snooze", until });
    conn.say(m("2", "¿sigues?", 3));
    await tick();
    expect(item(D1)).toMatchObject({ state: "snoozed", snoozedUntil: until });
  });

  test("overdue: waiting past dueAt comes back as vencido with a notice (conversation items too)", async () => {
    ai.script = () => ({ status: "esperas", who: "Lucas" });
    conn.own(m("1", "¿lo revisas?", 0, { mine: true }));
    await tick();
    const it = item(D1);
    store.update("item", D1, { followUp: { ...it.followUp!, dueAt: at(-60) } });
    await tick();
    expect(item(D1)).toMatchObject({ state: "open", followUp: { status: "vencido" } });
    expect((await getState()).notices.map((n) => n.title)).toContain("Sin respuesta de Lucas");
    expect(buildQueue(store.list("item")).map((e) => e.item.id)).toEqual([D1]);
  });

  test("a new message makes the old draft and the replied lock stale", async () => {
    conn.say(m("1", "¿me ayudas?", 0));
    await tick();
    store.update("item", D1, { draft: "borrador", repliedAt: at(1) });
    conn.say(m("2", "¿hola?", 5));
    await tick();
    expect(item(D1)).toMatchObject({ draft: null, repliedAt: null });
  });
});

// ---- Decisions and corrections --------------------------------------------------------------------

describe("your decisions", () => {
  beforeEach(async () => {
    conn.say(m("1", "¿me ayudas?", 0));
    await tick();
  });

  test("done by hand stands until a newer message arrives, then the AI looks again with the decision as context", async () => {
    clock += 5 * MIN;
    const done = await call("POST", `/items/${D1}`, { action: "done" });
    expect(done.body.conversation.userDecision).toMatchObject({ kind: "done" });
    // An analysis of what we already knew (a late touch of a message older than the click) changes metadata only.
    conn.say(m("1b", "otra más", 3)); // older than the decision
    await tick();
    expect(item(D1).state).toBe("done");
    expect(item(D1).conversation).toMatchObject({ lastMessageId: "a1:D1:1b", messages: 2 });
    expect(item(D1).title).toBe("T: ¿me ayudas?");
    // Something newer than the decision: analysed from scratch.
    conn.say(m("2", "¿y ahora?", 30));
    await tick();
    expect(item(D1).state).toBe("open");
    expect(ai.batches.at(-1)![0].userDecision).toBe("done");
  });

  test("your own newer message keeps the done decision; someone else's reopens it", async () => {
    clock += 5 * MIN;
    await call("POST", `/items/${D1}`, { action: "done" });
    conn.say(m("2", "te lo mando", 30, { mine: true }));
    await tick();
    expect(item(D1).state).toBe("done");
    expect(item(D1).conversation).toMatchObject({ lastMessageId: "a1:D1:2", messages: 2 });
    conn.say(m("3", "gracias, ¿y lo otro?", 40));
    await tick();
    expect(item(D1).state).toBe("open");
  });

  test("notMine closes it, stores a correction and teaches the next analyses", async () => {
    const r = await call("POST", `/items/${D1}`, { action: "notMine", reason: "es del equipo de datos" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "done", conversation: { autoClosed: null, userDecision: { kind: "not_mine" } } });
    const s = await getState();
    expect(s.queue).toEqual([]);
    expect(s.resolved.map((i) => i.id)).toEqual([D1]); // closed by you, not by the AI
    expect(s.triage.autoClosedToday).toEqual([]);
    expect(s.triage.corrections).toHaveLength(1);
    expect(s.triage.corrections[0]).toMatchObject({ kind: "not_mine", reason: "es del equipo de datos", spaceId: "sp1", sample: { who: "Lucas", where: "Slack · DM", title: "T: ¿me ayudas?", text: "¿me ayudas?" } });

    conn.say(m("5", "otra cosa", 60, { ch: "D5" }));
    await tick();
    expect(ai.corrections.at(-1)).toHaveLength(1);
    expect(ai.corrections.at(-1)![0].reason).toBe("es del equipo de datos");
  });

  test("undoAuto reopens what the AI closed, stores was_mine; corrections are newest first and capped to 15 for the AI", async () => {
    ai.script = () => ({ status: "info", why: "saludo" });
    conn.say(m("1", "hola", 0, { ch: "D2" }));
    await tick();
    expect(item("conv-a1:D2").conversation!.autoClosed).toBeTruthy();
    clock += MIN;
    const r = await call("POST", "/items/conv-a1:D2", { action: "undoAuto", reason: "era importante" });
    expect(r.body).toMatchObject({ state: "open", closedAt: null, conversation: { autoClosed: null, userDecision: { kind: "reopen" } } });
    const s = await getState();
    expect(s.queue.map((q) => q.item.id)).toContain("conv-a1:D2");
    expect(s.triage.autoClosedToday).toEqual([]);
    expect(s.triage.corrections[0]).toMatchObject({ kind: "was_mine", reason: "era importante" });

    for (let i = 0; i < 20; i++) {
      clock += MIN;
      store.put("item", { ...item("conv-a1:D2"), state: "open" });
      await call("POST", "/items/conv-a1:D2", { action: "notMine" });
    }
    expect((await getState()).triage.corrections).toHaveLength(21);
    conn.say(m("7", "nuevo", 400, { ch: "D7" }));
    await tick();
    expect(ai.corrections.at(-1)).toHaveLength(15);
  });

  test("notMine and undoAuto only apply to conversation items; reasons are limited to 300 chars", async () => {
    store.put("item", { ...item(D1), id: "plain", conversation: null });
    expect((await call("POST", "/items/plain", { action: "notMine" })).status).toBe(400);
    expect((await call("POST", "/items/plain", { action: "undoAuto" })).status).toBe(400);
    expect((await call("POST", `/items/${D1}`, { action: "notMine", reason: "x".repeat(301) })).status).toBe(400);
    expect((await call("POST", `/items/${D1}`, { action: "notMine", reason: "x".repeat(300) })).status).toBe(200);
  });

  test("reopen by hand also records the decision", async () => {
    await call("POST", `/items/${D1}`, { action: "done" });
    const r = await call("POST", `/items/${D1}`, { action: "reopen" });
    expect(r.body).toMatchObject({ state: "open", conversation: { userDecision: { kind: "reopen" } } });
  });

  test("POST /corrections/:id/remove forgets one (active space only)", async () => {
    await call("POST", `/items/${D1}`, { action: "notMine" });
    const id = (await getState()).triage.corrections[0].id;
    await call("POST", "/space", { id: "sp2" });
    expect((await call("POST", `/corrections/${id}/remove`, {})).status).toBe(404);
    await call("POST", "/space", { id: "sp1" });
    expect((await call("POST", "/corrections/nope/remove", {})).status).toBe(404);
    expect((await call("POST", `/corrections/${id}/remove`, {})).body.triage.corrections).toEqual([]);
    expect(store.list("correction")).toEqual([]);
  });
});

describe("profile", () => {
  test("empty → DEFAULT_PROFILE; saved per space and sent to the AI; validated", async () => {
    expect((await getState()).triage.profile).toBe(DEFAULT_PROFILE);
    expect(DEFAULT_PROFILE.length).toBeGreaterThan(100);
    const r = await call("POST", "/triage/profile", { profile: "  Soy tech lead de SISE  " });
    expect(r.body.triage.profile).toBe("Soy tech lead de SISE");
    expect(store.getSetting("triage.profile.sp1")).toBe("Soy tech lead de SISE");
    conn.say(m("1", "¿hola?", 0));
    await tick();
    expect(ai.profiles).toEqual(["Soy tech lead de SISE"]);
    expect(ai.batches).toHaveLength(1); // saving it did not re-analyse anything
    await call("POST", "/space", { id: "sp2" });
    expect((await getState()).triage.profile).toBe(DEFAULT_PROFILE);
    await call("POST", "/space", { id: "sp1" });
    expect((await call("POST", "/triage/profile", { profile: "x".repeat(6001) })).status).toBe(400);
    expect((await call("POST", "/triage/profile", { profile: 5 })).status).toBe(400);
    expect((await call("POST", "/triage/profile", { profile: "x".repeat(6000) })).status).toBe(200);
    expect((await call("POST", "/triage/profile", { profile: "  " })).body.triage.profile).toBe(DEFAULT_PROFILE);
  });
});

// ---- Refresh, failures, retries ------------------------------------------------------------------

describe("refresh pass", () => {
  test("notices a changed conversation nobody told us about (your reply, someone resolving it)", async () => {
    conn.say(m("1", "¿puedes?", 0));
    await tick();
    expect(item(D1).state).toBe("open");
    ai.script = (c) => (c.messages.some((x) => x.mine) ? { status: "resuelto", why: "Ya respondiste" } : {});
    conn.log.push(m("2", "hecho", 4, { mine: true })); // no event, no sentByMe: only the refresh can see it
    conn.direct = [];
    conn.sent = [];
    conn.convCalls = [];
    await tick();
    expect(conn.convCalls[0]).toEqual({ key: "a1:D1", limit: 3 });
    expect(item(D1)).toMatchObject({ state: "done", conversation: { status: "resuelto", lastMessageId: "a1:D1:2" } });
  });

  test("an unchanged conversation costs no analysis; a just-closed one is re-checked (cheaply)", async () => {
    conn.say(m("1", "¿puedes?", 0));
    await tick();
    conn.direct = [];
    conn.convCalls = [];
    await tick();
    expect(conn.convCalls).toEqual([{ key: "a1:D1", limit: 3 }]);
    expect(ai.batches).toHaveLength(1);
    await call("POST", `/items/${D1}`, { action: "done" });
    conn.convCalls = [];
    await tick();
    expect(conn.convCalls).toEqual([{ key: "a1:D1", limit: 3 }]);
    expect(ai.batches).toHaveLength(1); // unchanged: no analysis
  });

  test("at most 10 per pass, round robin", async () => {
    for (let i = 0; i < 12; i++) conn.say(m("1", `¿q${i}?`, i, { ch: `D${100 + i}` }));
    conn.direct = [...conn.log];
    await tick();
    expect(store.list("item")).toHaveLength(12);
    conn.direct = [];
    conn.convCalls = [];
    await app.sync.tick();
    const first = conn.convCalls.map((c) => c.key);
    expect(first).toHaveLength(10);
    conn.convCalls = [];
    await app.sync.tick();
    const second = conn.convCalls.map((c) => c.key);
    expect(new Set([...first, ...second]).size).toBe(12); // the second pass covers the rest
  });

  test("a failing connector stops the refresh of that account but not the pass", async () => {
    conn.say(m("1", "¿puedes?", 0), m("2", "¿y esto?", 1, { ch: "D2" }));
    conn.direct = [...conn.log];
    await tick();
    conn.direct = [];
    conn.convFails = true;
    conn.convCalls = [];
    await app.sync.tick();
    expect(conn.convCalls).toHaveLength(1); // stopped after the first error
    expect(store.list("item")).toHaveLength(2);
  });
});

describe("refresh: recently closed conversations", () => {
  const closeIt = async () => {
    conn.say(m("1", "¿puedes?", 0));
    ai.script = () => ({ status: "resuelto", why: "ok" });
    await tick();
    expect(item(D1)).toMatchObject({ state: "done", conversation: { autoClosed: { reason: "ok" } } });
    conn.direct = [];
    conn.convCalls = [];
  };

  test("a newer message in a conversation closed <3 days ago reopens it on te_toca", async () => {
    await closeIt();
    ai.script = () => ({});
    conn.log.push(m("2", "una cosa más", 5));
    await tick();
    expect(conn.convCalls[0]).toEqual({ key: "a1:D1", limit: 3 });
    expect(item(D1)).toMatchObject({ state: "open", closedAt: null, conversation: { status: "te_toca", autoClosed: null, lastMessageId: "a1:D1:2" } });
  });

  test("closed more than 3 days ago is not re-checked", async () => {
    await closeIt();
    clock += 4 * 24 * 60 * MIN;
    conn.log.push(m("2", "tarde", 5));
    await tick();
    expect(conn.convCalls).toEqual([]);
    expect(item(D1).state).toBe("done");
  });

  test("at most 5 closed per pass, separate from the 10 open ones", async () => {
    for (let i = 0; i < 7; i++) conn.say(m("1", `q${i}`, i, { ch: `D${100 + i}` }));
    conn.direct = [...conn.log];
    ai.script = () => ({ status: "info", why: "x" });
    await tick();
    conn.direct = [];
    conn.convCalls = [];
    await app.sync.tick();
    expect(conn.convCalls).toHaveLength(5);
  });
});

describe("T3 sessions re-analyse the conversation", () => {
  let status: "working" | "waiting" | "done" | "failed" = "working";
  let reply: string | null = null;
  const run = (st: typeof status, r: string | null = null) => ({ adapter: "t3", sessionId: "s1", projectName: "proj", status: st, reply: r, url: "u", startedAt: at(1) });
  beforeEach(async () => {
    status = "working";
    reply = null;
    const adapter: AgentAdapter = { ...idle, get: async () => ({ status, lastReply: reply, url: "u" }) };
    app = createApp({ store, token: "tok", adapter, connectors: [conn], ai: host(), conversations: { quietMs: 0, tickMs: 0, now: () => clock } });
    conn.say(m("1", "agrega la fuente X", 0));
    await tick();
    store.update("item", D1, { agentRun: run("working") });
    conn.direct = [];
    ai.batches = [];
  });
  const analyses = async () => { await app.conversations.drain(); return ai.batches.length; };

  test("status change re-queues and the input carries the T3 session", async () => {
    status = "done";
    reply = "Agregué la fuente X";
    await app.sync.tick();
    expect(await analyses()).toBe(1);
    expect(ai.batches[0][0].agent).toEqual({ status: "done", project: "proj", reply: "Agregué la fuente X", startedAt: at(1) });
    expect(item(D1).agentRun).toMatchObject({ status: "done", reply: "Agregué la fuente X" });
  });

  test("a new reply while working re-queues; an unchanged poll does not", async () => {
    reply = "voy por la mitad";
    await app.sync.tick();
    expect(await analyses()).toBe(1);
    await app.sync.tick();
    expect(await analyses()).toBe(1);
    reply = "casi";
    await app.sync.tick();
    expect(await analyses()).toBe(2);
  });

  test("a working item is never auto-closed", async () => {
    ai.script = () => ({ status: "resuelto", why: "ya" });
    app.conversations.retouch(D1);
    await analyses();
    expect(item(D1)).toMatchObject({ state: "open", agentRun: { status: "working" }, conversation: { autoClosed: null } });
    store.update("item", D1, { agentRun: run("done", "listo") });
    app.conversations.retouch(D1);
    await analyses();
    expect(item(D1).state).toBe("done");
    expect(item(D1).agentRun).toMatchObject({ status: "done", reply: "listo" });
  });

  test("the prompt renders the T3 block escaped and truncated", async () => {
    const { conversationBlock } = await import("../src/ai/prompts");
    const out = conversationBlock({ id: "x", kind: "dm", where: "DM", monitor: null, messages: [], previous: null, userDecision: null, agent: { status: "done", project: "p", reply: `<b>${"a".repeat(2000)}`, startedAt: at(0) } });
    expect(out).toContain('<t3 status="done" project="p"');
    expect(out).toContain("&lt;b&gt;");
    expect(out.length).toBeLessThan(1900);
  });
});

describe("failures", () => {
  test("AI failure keeps the conversation pending with the error; it recovers after the backoff", async () => {
    ai.fail = "sesión vencida";
    conn.say(m("1", "¿puedes?", 0));
    await tick();
    expect(store.list("item")).toEqual([]);
    expect((await getState()).triage).toMatchObject({ pending: 1, error: "sesión vencida" });
    ai.fail = null;
    await tick();
    expect(store.list("item")).toEqual([]); // inside the 2 min backoff
    clock += 3 * MIN;
    await tick();
    expect(item(D1).state).toBe("open");
    expect((await getState()).triage).toMatchObject({ pending: 0, error: null });
  });

  test("direct conversations the AI skipped keep retrying (never dropped)", async () => {
    ai.script = () => null;
    conn.say(m("1", "¿puedes?", 0));
    await tick();
    for (let i = 0; i < 5; i++) {
      clock += 3 * MIN;
      await app.conversations.drain();
    }
    expect(ai.batches.length).toBeGreaterThan(3);
    expect(store.list("item")).toEqual([]);
    expect((await getState()).triage.pending).toBe(1);
  });

  test("a message that arrives while the AI works keeps the conversation pending", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = ai.analyze.bind(ai);
    ai.analyze = async (...a) => {
      await gate;
      return inner(...a);
    };
    conn.say(m("1", "¿puedes?", 0));
    await app.sync.tick();
    const running = app.conversations.drain();
    await new Promise((r) => setTimeout(r, 10));
    conn.log.push(m("2", "¿y ahora?", 1));
    app.conversations.touch(acct, conn.log[1]);
    release();
    await running;
    expect((await getState()).triage.pending).toBe(1);
    ai.analyze = inner;
    await app.conversations.drain();
    expect(item(D1).conversation!.lastMessageId).toBe("a1:D1:2");
  });

  test("demo mode never touches connectors or the AI", async () => {
    await call("POST", "/demo", {}).catch(() => {});
    store.setSetting("demo", "1");
    conn.say(m("1", "¿puedes?", 0));
    app.conversations.touch(acct, conn.log[0]);
    await app.sync.tick();
    await app.conversations.drain({ force: true });
    expect(ai.batches).toEqual([]);
    expect(conn.convCalls).toEqual([]);
  });
});

// ---- Inputs ----------------------------------------------------------------------------------------

describe("inputs", () => {
  test("live ingest and your own live messages touch the conversation", async () => {
    const engine = new MessageEngine({ store, registry: new ConnectorRegistry([conn]), ai: async () => ai, conversations: { quietMs: 0, tickMs: 0, now: () => clock } });
    conn.log = [m("1", "¿puedes?", 0), m("2", "dale", 2, { mine: true })];
    await engine.ingest(acct, [conn.log[0]], "direct");
    expect(engine.conversations.pendingCount("sp1")).toBe(1);
    engine.touchOwn(acct, { ...conn.log[1], mine: undefined });
    await engine.conversations.drain();
    expect(ai.batches).toHaveLength(1);
    expect(ai.batches[0][0].messages.map((x) => x.id)).toEqual(["a1:D1:1", "a1:D1:2"]);
  });

  test("replies sent from the app are analysed afterwards", async () => {
    conn.say(m("1", "¿puedes?", 0));
    await tick();
    (conn as unknown as { sendReply: unknown }).sendReply = async (_a: Account, msg: Message, text: string) => {
      const sent = { ...msg, id: "a1:D1:r1", author: "Yo", text, at: at(5) };
      conn.log.push({ ...sent, mine: true });
      return sent;
    };
    ai.script = (c) => (c.messages.some((x) => x.mine) ? { status: "resuelto", why: "Respondiste" } : {});
    expect((await call("POST", `/items/${D1}/reply`, { text: "listo" })).status).toBe(200);
    await app.conversations.drain();
    // The reply no longer closes it: the forced re-analysis (with the sent message) does, so it is "se ordenó solo".
    expect(item(D1)).toMatchObject({ state: "done", conversation: { status: "resuelto" } });
    expect(item(D1).conversation!.autoClosed).toBeTruthy();
  });

  test("monitor messages touch with the monitor: rule in the input, verdict mapping, notify", async () => {
    await call("POST", "/monitors", { name: "Infra", rule: "mis cosas de infra", places: [{ id: "a1:C1", accountId: "a1", name: "#infra", kind: "channel" }], notify: true });
    const monitor = store.list("monitor")[0];
    const ch = (id: string, text: string, min: number, mine = false) => m(id, text, min, { ch: "C1", where: "#infra", thread: `C1:${id}`, mine });
    conn.log = [ch("w", "falla el deploy", 0), ch("i", "fyi release", 1), ch("r", "ya resuelto", 2), ch("e", "pedí algo", 3, true)];
    conn.placed = conn.log.slice(0, 3);
    conn.sent = [];
    ai.script = (c) => {
      const t = c.messages[0].text;
      return t.includes("fyi") ? { status: "info", why: "FYI" } : t.includes("resuelto") ? { status: "resuelto", why: "ok" } : t.includes("pedí") ? { status: "esperas", who: "Pau" } : {};
    };
    await tick();
    const input = ai.batches[0].find((c) => c.id.endsWith(":C1:w"))!;
    expect(input.monitor).toEqual({ name: "Infra", rule: "mis cosas de infra" });
    expect(input.where).toBe("#infra (hilo)");
    const by = (id: string) => item(`conv-a1:C1:${id}`);
    expect(by("w")).toMatchObject({ origin: "monitor", monitorId: monitor.id, verdict: "work", state: "open" });
    expect(by("i")).toMatchObject({ origin: "monitor", verdict: "info", state: "done" });
    expect(by("r")).toMatchObject({ verdict: "resolved", state: "done" });
    const s = await getState();
    expect(s.monitors[0].counts).toEqual({ work: 1, waiting: 0, doubt: 0 });
    expect(s.monitors[0].messages.map((i) => i.id).sort()).toEqual(["conv-a1:C1:i", "conv-a1:C1:r", "conv-a1:C1:w"]);
    // Something you wait on in a monitored channel is not work for you.
    const w = by("w");
    store.update("item", w.id, { state: "waiting", conversation: { ...w.conversation!, status: "esperas" } });
    expect((await getState()).monitors[0].counts).toEqual({ work: 0, waiting: 1, doubt: 0 });
    store.update("item", w.id, { state: w.state, conversation: w.conversation });
    // notify: only the one that is work for you.
    expect(s.notices.map((n) => n.title)).toEqual(["Infra · Slack · #infra"]);
    expect(s.notices[0].body).toBe("T: falla el deploy");

    // esperas in a monitored place: your question, work-in-progress for the monitor.
    conn.log.push(ch("e", "pedí algo", 3, true));
    conn.sent = [ch("e", "pedí algo", 3, true)];
    await tick();
    expect(by("e")).toMatchObject({ origin: "monitor", state: "waiting", verdict: "work" });
  });

  test("monitor origin is sticky once set", async () => {
    await call("POST", "/monitors", { name: "Infra", rule: "r", places: [{ id: "a1:C1", accountId: "a1", name: "#infra", kind: "channel" }], notify: false });
    const mon = store.list("monitor")[0];
    const x = m("w", "¿falla?", 0, { ch: "C1", where: "#infra", thread: "C1:w" });
    conn.log = [x];
    conn.placed = [x];
    await tick();
    expect(item("conv-a1:C1:w").origin).toBe("monitor");
    conn.placed = [];
    conn.say({ ...m("w2", "¿y?", 3, { ch: "C1", where: "#infra", thread: "C1:w" }) }); // arrives by the direct path
    await tick();
    expect(item("conv-a1:C1:w")).toMatchObject({ origin: "monitor", monitorId: mon.id });
  });
});

// ---- Migration ---------------------------------------------------------------------------------------

describe("migration", () => {
  const old = (id: string, over: Partial<Item> & { msg?: Message } = {}): Item => {
    const { msg, ...rest } = over;
    const message = msg ?? m(id, `¿${id}?`, 0, { ch: "D1" });
    return {
      id: `msg-a1-${id}`, spaceId: "sp1", origin: "direct", source: "Slack · DM", title: `old ${id}`, excerpt: "x", url: null, waitingSince: message.at,
      asksSomething: true, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null, message, ...rest,
    };
  };

  test("live per-message items are superseded by their conversation; done ones stay as history; once only", async () => {
    conn.log = [m("a", "¿a?", 0), m("b", "¿b?", 1), m("c", "¿c?", 2, { ch: "D3" })];
    store.put("monitor", { id: "mon-x", spaceId: "sp1", name: "M", rule: "r", placeIds: [], notify: false });
    store.put("item", old("a", { msg: conn.log[0] }));
    store.put("item", old("b", { msg: conn.log[1], state: "snoozed" }));
    store.put("item", old("c", { msg: conn.log[2], origin: "monitor", monitorId: "mon-x", verdict: "work" }));
    store.put("item", old("d", { state: "done", closedAt: at(1) }));
    store.put("item", old("e", { origin: "agent", state: "open" }));
    expect((await getState()).queue).toHaveLength(4); // a, b(snoozed without date), c, e → b is snoozed
    await tick();

    const olds = ["a", "b", "c"].map((x) => item(`msg-a1-${x}`));
    for (const it of olds) expect(it).toMatchObject({ state: "done", supersededBy: expect.stringMatching(/^conv-a1:D/) });
    expect(item("msg-a1-a").supersededBy).toBe(D1);
    expect(item("msg-a1-b").supersededBy).toBe(D1);
    expect(item("msg-a1-d").supersededBy ?? null).toBeNull(); // done stays untouched
    expect(item("msg-a1-e").supersededBy ?? null).toBeNull(); // agent items are not messages
    expect(store.getSetting("triage.migrated.v1")).toBe("1");

    // Two conversations were created (D1 once for a+b), the old ones vanish from every list.
    expect(store.get("item", D1)).toBeTruthy();
    expect(store.get("item", "conv-a1:D3")).toMatchObject({ origin: "monitor", monitorId: "mon-x" });
    const s = await getState();
    expect(s.queue.map((q) => q.item.id).sort()).toEqual([D1, "conv-a1:D3", "msg-a1-e"].sort());
    expect(s.snoozed).toEqual([]);
    expect(s.resolved.map((i) => i.id)).toEqual(["msg-a1-d"]);
    expect(s.waiting).toEqual([]);
    const all = store.list("item");
    expect([buildQueue(all), buildWaiting(all), buildSnoozed(all), buildResolved(all)].flat().some((x) => ("item" in x ? x.item : x).supersededBy)).toBe(false);
    expect(badgeCount(all)).toBe(3);

    // Not again.
    store.put("item", old("z", { msg: m("z", "¿z?", 9, { ch: "D8" }) }));
    await tick();
    expect(item("msg-a1-z").supersededBy ?? null).toBeNull();
  });

  test("old follow-ups (out-…) migrate as your own messages: still waiting after the analysis", async () => {
    const mine = m("q", "¿lo revisas?", 0, { mine: true });
    conn.log = [mine];
    store.put("item", old("q", { id: "out-a1:D1:q", origin: "outgoing", state: "waiting", msg: { ...mine, mine: undefined }, followUp: { kind: "dm", who: "Lucas", sentText: mine.text, sentAt: mine.at, dueAt: at(1000), status: "esperando" } }));
    ai.script = () => ({ status: "esperas", who: "Lucas" });
    await tick();
    expect(item("out-a1:D1:q").supersededBy).toBe(D1);
    expect(item(D1)).toMatchObject({ state: "waiting", followUp: { who: "Lucas" } });
    expect((await getState()).waiting.map((i) => i.id)).toEqual([D1]);
  });

  test("demo mode skips the migration", async () => {
    store.setSetting("demo", "1");
    store.put("item", old("a"));
    await tick();
    expect(item("msg-a1-a").supersededBy ?? null).toBeNull();
    expect(store.getSetting("triage.migrated.v1")).toBeNull();
  });
});

describe("queue hides superseded items", () => {
  test("everywhere, also in monitors' lists", async () => {
    await call("POST", "/monitors", { name: "Infra", rule: "r", places: [{ id: "a1:C1", accountId: "a1", name: "#infra", kind: "channel" }], notify: false });
    const mon = store.list("monitor")[0];
    const base: Item = {
      id: "x", spaceId: "sp1", origin: "monitor", source: "s", title: "t", excerpt: "", url: null, waitingSince: at(0), asksSomething: true, verdict: "work",
      monitorId: mon.id, state: "open", snoozedUntil: null, draft: null, agentRun: null, supersededBy: "conv-a1:C1:x",
    };
    store.put("item", base);
    store.put("item", { ...base, id: "y", state: "waiting", supersededBy: "c" });
    store.put("item", { ...base, id: "z", state: "snoozed", supersededBy: "c" });
    store.put("item", { ...base, id: "w", state: "done", supersededBy: "c" });
    const s = await getState();
    expect(s.queue).toEqual([]);
    expect(s.waiting).toEqual([]);
    expect(s.snoozed).toEqual([]);
    expect(s.resolved).toEqual([]);
    expect(s.monitors[0].messages).toEqual([]);
    expect(s.monitors[0].counts).toEqual({ work: 0, waiting: 0, doubt: 0 });
    expect(s.badge).toBe(0);
  });
});
