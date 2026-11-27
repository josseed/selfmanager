import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost, Classification } from "../src/ai/types";
import { createApp } from "../src/app";
import { addBusinessHours } from "../src/business-hours";
import type { Cursor, MessageConnector, SentMessage } from "../src/connectors/types";
import type { AppState } from "../src/contract";
import { seedDemo } from "../src/demo";
import type { Account, Item, Message } from "../src/model";
import { buildQueue, buildWaiting, reasonsFor } from "../src/queue";
import { badgeCount } from "../src/notices";
import { Store } from "../src/store";

// ---- addBusinessHours (local time, Mon–Fri 09:00–18:00) -----------------------------------------

const at = (d: number, h: number, mi = 0) => new Date(2026, 10, d, h, mi); // November 2026: 23 = Monday, 27 = Friday, 28 = Saturday
const fmt = (d: Date) => `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;

describe("addBusinessHours", () => {
  test("within the same working day", () => expect(fmt(addBusinessHours(at(24, 10), 4))).toBe("24 14:00"));
  test("rolls over the end of the day", () => expect(fmt(addBusinessHours(at(24, 17), 2))).toBe("25 10:00"));
  test("Friday evening skips the weekend", () => expect(fmt(addBusinessHours(at(27, 17), 2))).toBe("30 10:00"));
  test("weekend start counts from Monday 09:00", () => {
    expect(fmt(addBusinessHours(at(28, 12), 1))).toBe("30 10:00");
    expect(fmt(addBusinessHours(at(29, 12), 1))).toBe("30 10:00");
  });
  test("after hours and before hours", () => {
    expect(fmt(addBusinessHours(at(26, 20), 1))).toBe("27 10:00");
    expect(fmt(addBusinessHours(at(26, 7), 1))).toBe("26 10:00");
  });
  test("24 business hours = 2 days and 6 hours", () => expect(fmt(addBusinessHours(at(25, 10), 24))).toBe("27 16:00"));
  test("exactly at closing time", () => expect(fmt(addBusinessHours(at(26, 16), 2))).toBe("26 18:00"));
});

// ---- Engine --------------------------------------------------------------------------------------

const idle: AgentAdapter = {
  kind: "t3", displayName: "Fake",
  detect: async () => ({ installed: true, running: true }),
  listProjects: async () => [], listSessions: async () => [],
  get: async () => ({ status: "done", lastReply: null, url: "u" }),
};

const HOUR = 3_600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

const mine = (id: string, text: string, who = "Lucas", kind: SentMessage["kind"] = "dm", msAgo = HOUR, channel = "D1"): SentMessage => ({
  id: `a1:${channel}:${id}`, accountId: "a1", placeId: `a1:${channel}`, author: "yo", text, at: iso(msAgo), url: `https://x/${id}`,
  threadKey: `${channel}:${id}`, where: kind === "dm" ? "DM" : kind === "mpim" ? "grupo" : "#canal", kind, who,
});
const theirs = (id: string, text: string, author = "Lucas", msAgo = 1000, channel = "D1", threadKey = `${channel}:${id}`): Message => ({
  id: `a1:${channel}:${id}`, accountId: "a1", placeId: `a1:${channel}`, author, text, at: iso(msAgo), url: `https://x/${id}`, threadKey, where: "DM",
});

class Conn implements MessageConnector {
  info = { kind: "fake", displayName: "Slack", auth: "token" as const, fields: [], sendsAs: "you" as const };
  sent: SentMessage[] = [];
  incoming: Message[] = [];
  answer: Message | null = null;
  answerCalls = 0;
  answerFails = false;
  posted: string[] = [];
  async connect(): Promise<Account> { throw new Error("no"); }
  async disconnect() {}
  async listPlaces() { return []; }
  async fetchNew(_a: Account, _p: unknown, _s: Cursor) { return { messages: [], cursor: { value: null } }; }
  async directToMe(_a: Account, _s: Cursor) { return { messages: this.incoming, cursor: { value: "d" } }; }
  async sentByMe(_a: Account, since: Cursor) { return { messages: this.sent, cursor: { value: `s${this.sent.length}-${since.value}` } }; }
  async answers(_a: Account, _m: Message) {
    this.answerCalls++;
    if (this.answerFails) throw new Error("boom");
    return this.answer;
  }
  async thread(_a: Account, m: Message) { return [m]; }
  async sendReply(_a: Account, m: Message, text: string): Promise<Message> {
    this.posted.push(text);
    return { ...m, id: "a1:D1:sent1", author: "yo", text, at: new Date().toISOString(), threadKey: m.threadKey };
  }
}

class FakeAI implements AI {
  async analyze(): Promise<never[]> {
    return [];
  }
  ok = true;
  fail = false;
  seen: string[] = [];
  async ready() { return this.ok; }
  async classify(): Promise<Classification[]> { return []; }
  async summarize(messages: Message[], me: string) {
    if (this.fail) throw new Error("ia caída");
    this.seen.push(me);
    return messages.map((m) => ({ messageId: m.id, title: `T: ${m.text}`, asksSomething: m.text.includes("?") }));
  }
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
const acct: Account = { id: "a1", spaceId: "sp1", kind: "fake", name: "ws", me: "UME" };

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const getState = async () => (await call("GET", "/state")).body as AppState;
const items = () => store.list("item", "sp1").filter((i) => i.origin === "outgoing");
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-fu-")));
  conn = new Conn();
  ai = new FakeAI();
  const host: AiHost = {
    providers: async () => [{ provider: "claude", displayName: "Claude Code", installed: true, version: "1", accounts: [{ account: W, label: "work", loggedIn: true }] }],
    forChoice: () => ai,
  };
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: W }));
  store.put("space", { id: "sp1", name: "A", letter: "A", color: "#111111", order: 0 });
  store.put("space", { id: "sp2", name: "B", letter: "B", color: "#222222", order: 1 });
  store.put("account", acct);
  store.setSetting("activeSpace", "sp1");
  app = createApp({ store, token: "tok", adapter: idle, connectors: [conn], ai: host });
});

describe("follow-ups: creation", () => {
  test("only messages that ask something create a waiting item, with the contract fields", async () => {
    conn.sent = [mine("1.1", "Lucas, ¿revisas el PR de SISE?"), mine("1.2", "gracias"), mine("1.3", "¿alguien sabe?", "Javier, Ana", "mpim", HOUR, "G1")];
    await app.sync.tick();
    const out = items();
    expect(out.map((i) => i.title).sort()).toEqual(["T: Lucas, ¿revisas el PR de SISE?", "T: ¿alguien sabe?"]);
    const dm = out.find((i) => i.followUp!.who === "Lucas")!;
    expect(dm).toMatchObject({ origin: "outgoing", state: "waiting", source: "Slack · DM", asksSomething: false, url: "https://x/1.1" });
    expect(dm.excerpt).toBe("Lucas, ¿revisas el PR de SISE?");
    expect(dm.followUp).toMatchObject({ kind: "dm", status: "esperando", sentText: "Lucas, ¿revisas el PR de SISE?" });
    expect(Date.parse(dm.followUp!.dueAt)).toBeGreaterThan(Date.parse(dm.followUp!.sentAt));
    expect(dm.message!.id).toBe("a1:D1:1.1");
    expect(out.find((i) => i.followUp!.kind === "mpim")!.source).toBe("Slack · grupo");
    expect(ai.seen.sort()).toEqual(["Javier, Ana", "Lucas"]); // recipient goes in <yo>
  });

  test("dedup by message id across passes", async () => {
    conn.sent = [mine("1.1", "¿lo revisas?")];
    await app.sync.tick();
    await app.sync.tick();
    expect(items()).toHaveLength(1);
    expect(ai.seen).toHaveLength(1); // second pass does not ask the AI again
  });

  test("no AI: nothing is created and the cursor does not advance; it works once the AI is back", async () => {
    ai.ok = false;
    conn.sent = [mine("1.1", "¿lo revisas?")];
    await app.sync.tick();
    expect(items()).toHaveLength(0);
    expect(store.getSetting("cursor.sent.a1")).toBeNull();
    ai.ok = true;
    await app.sync.tick();
    expect(items()).toHaveLength(1);
  });

  test("AI failure creates nothing and retries later", async () => {
    ai.fail = true;
    conn.sent = [mine("1.1", "¿lo revisas?")];
    await app.sync.tick();
    expect(items()).toHaveLength(0);
    ai.fail = false;
    await app.sync.tick();
    expect(items()).toHaveLength(1);
  });

  test("deadline uses the space's follow-up hours", async () => {
    expect((await call("POST", "/settings", { followUpHours: 2 })).body.followUpHours).toBe(2);
    const m = mine("1.1", "¿lo revisas?", "Lucas", "dm", 0);
    conn.sent = [m];
    await app.sync.tick();
    const f = items()[0].followUp!;
    expect(Date.parse(f.dueAt)).toBe(addBusinessHours(new Date(f.sentAt), 2).getTime());
  });

  test("a reply sent from Self Manager that asks something is followed; one that does not, is not", async () => {
    const incoming: Item = {
      id: "msg-a1-in", spaceId: "sp1", origin: "direct", source: "Slack · DM", title: "t", excerpt: "x", url: null, waitingSince: iso(HOUR),
      asksSomething: true, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null,
      message: theirs("in", "hola", "Lucas"),
    };
    store.put("item", incoming);
    expect((await call("POST", "/items/msg-a1-in/reply", { text: "Listo, ¿lo ves tú?" })).status).toBe(200);
    await settle();
    const out = items();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "out-a1:D1:sent1", state: "waiting" });
    expect(out[0].followUp).toMatchObject({ kind: "dm", who: "Lucas", sentText: "Listo, ¿lo ves tú?" });
    store.put("item", { ...incoming, id: "msg-a1-in2", repliedAt: null, state: "open" });
    store.delete("item", "out-a1:D1:sent1");
    await call("POST", "/items/msg-a1-in2/reply", { text: "gracias" });
    await settle();
    expect(items()).toHaveLength(0);
    expect(conn.posted).toEqual(["Listo, ¿lo ves tú?", "gracias"]);
  });

  test("never sends anything by itself", async () => {
    conn.sent = [mine("1.1", "¿lo revisas?")];
    await app.sync.tick();
    expect(conn.posted).toEqual([]);
  });
});

describe("follow-ups: answers and deadlines", () => {
  const withWaiting = async () => {
    conn.sent = [mine("1.1", "¿lo revisas?", "Lucas", "dm", 2 * HOUR)];
    await app.sync.tick();
    conn.sent = [];
  };

  test("an answer found by the connector turns it into respondio with a notice", async () => {
    await withWaiting();
    conn.answer = theirs("2.2", "Sí, ya lo vi", "Lucas", 1000);
    await app.sync.tick();
    const it = items()[0];
    expect(it.state).toBe("open");
    expect(it.followUp).toMatchObject({ status: "respondio", reply: { id: "a1:D1:2.2" } });
    expect(it.waitingSince).toBe(conn.answer.at);
    const s = await getState();
    expect(s.notices.map((n) => n.title)).toContain("Lucas respondió");
    expect(s.queue.map((q) => q.item.id)).toContain(it.id);
    expect(s.queue.find((q) => q.item.id === it.id)!.reasons.map((r) => r.label)).toContain("Lucas respondió");
  });

  test("no answer and not due: stays waiting; past due: vencido (back in the queue) with a notice", async () => {
    await withWaiting();
    await app.sync.tick();
    expect(items()[0].state).toBe("waiting");
    expect(conn.answerCalls).toBeGreaterThan(0);
    const it = items()[0];
    store.update("item", it.id, { followUp: { ...it.followUp!, dueAt: iso(HOUR) } });
    await app.sync.tick();
    const late = items()[0];
    expect(late.state).toBe("open");
    expect(late.followUp!.status).toBe("vencido");
    expect((await getState()).notices.map((n) => n.title)).toContain("Sin respuesta de Lucas");
  });

  test("overdue is flagged even when the connector fails or cannot check answers", async () => {
    await withWaiting();
    conn.answerFails = true;
    const it = items()[0];
    store.update("item", it.id, { followUp: { ...it.followUp!, dueAt: iso(HOUR) } });
    await app.sync.tick();
    expect(items()[0].followUp!.status).toBe("vencido");
  });

  test("a vencido item that gets answered later becomes respondio", async () => {
    await withWaiting();
    const it = items()[0];
    store.update("item", it.id, { state: "open", followUp: { ...it.followUp!, status: "vencido", dueAt: iso(HOUR) } });
    conn.answer = theirs("2.2", "perdón, sí", "Lucas", 1000);
    await app.sync.tick();
    expect(items()[0].followUp!.status).toBe("respondio");
  });

  test("an incoming DM from the same conversation updates the follow-up instead of creating a direct item", async () => {
    await withWaiting();
    conn.incoming = [theirs("3.3", "Sí, ya lo vi", "Lucas", 1000)];
    await app.sync.tick();
    const all = store.list("item", "sp1");
    expect(all.filter((i) => i.origin === "direct")).toHaveLength(0);
    expect(items()[0].followUp).toMatchObject({ status: "respondio", reply: { id: "a1:D1:3.3" } });
    expect(ai.seen.filter((w) => w === "UME" || w === "ws")).toHaveLength(0); // not summarized as a new direct item
    // the same message coming again through answers() is not duplicated either
    conn.incoming = [];
    conn.answer = theirs("3.3", "Sí, ya lo vi", "Lucas", 1000);
    await app.sync.tick();
    expect(store.list("item", "sp1").filter((i) => i.origin === "direct")).toHaveLength(0);
  });

  test("an incoming message from another conversation stays a normal direct item", async () => {
    await withWaiting();
    conn.incoming = [theirs("4.4", "hola", "Ana", 1000, "D2")];
    await app.sync.tick();
    expect(store.list("item", "sp1").filter((i) => i.origin === "direct")).toHaveLength(1);
    expect(items()[0].state).toBe("waiting");
  });

  test("an incoming message older than my message does not count as an answer", async () => {
    await withWaiting();
    conn.incoming = [theirs("0.1", "antes", "Lucas", 5 * HOUR)];
    await app.sync.tick();
    expect(items()[0].state).toBe("waiting");
    expect(store.list("item", "sp1").filter((i) => i.origin === "direct")).toHaveLength(1);
  });
});

describe("follow-ups: actions and settings", () => {
  const put = (over: Partial<Item> = {}, id = "o1", spaceId = "sp1"): Item =>
    store.put("item", {
      id, spaceId, origin: "outgoing", source: "Slack · DM", title: "Revisar el PR", excerpt: "x", url: null, waitingSince: iso(30 * HOUR),
      asksSomething: false, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null,
      message: mine("9", "x"),
      followUp: { kind: "dm", who: "Lucas", sentText: "x", sentAt: iso(30 * HOUR), dueAt: iso(HOUR), status: "vencido" }, ...over,
    });

  test("stopWaiting closes it", async () => {
    put({ state: "waiting" });
    const r = await call("POST", "/items/o1", { action: "stopWaiting" });
    expect(r.body).toMatchObject({ state: "done" });
    expect(r.body.closedAt).toBeTruthy();
  });

  test("keepWaiting goes back to waiting with a new deadline from now", async () => {
    put();
    const r = await call("POST", "/items/o1", { action: "keepWaiting" });
    expect(r.body.state).toBe("waiting");
    expect(r.body.followUp.status).toBe("esperando");
    expect(Date.parse(r.body.followUp.dueAt)).toBeGreaterThan(Date.now());
    expect((await call("POST", "/items/o1", { action: "keepWaiting" })).status).toBe(200);
  });

  test("keepWaiting after an answer only looks for answers after that one", async () => {
    const reply = theirs("2.2", "ok", "Lucas", HOUR);
    put({ followUp: { kind: "dm", who: "Lucas", sentText: "x", sentAt: iso(5 * HOUR), dueAt: iso(-HOUR), status: "respondio", reply } });
    await call("POST", "/items/o1", { action: "keepWaiting" });
    conn.incoming = [reply]; // the already-seen answer must not reopen it
    await app.sync.tick();
    expect(store.get("item", "o1")!.state).toBe("waiting");
    expect(store.list("item", "sp1").filter((i) => i.origin === "direct")).toHaveLength(0);
  });

  test("keepWaiting on a normal item is rejected", async () => {
    put({ origin: "direct", followUp: null });
    expect((await call("POST", "/items/o1", { action: "keepWaiting" })).status).toBe(400);
  });

  test("followUpHours validation and per-space isolation", async () => {
    expect((await getState()).followUpHours).toBe(24);
    for (const bad of [0, 241, 1.5, "3", null]) expect((await call("POST", "/settings", { followUpHours: bad })).status).toBe(400);
    expect((await call("POST", "/settings", { followUpHours: 48 })).body.followUpHours).toBe(48);
    expect((await call("POST", "/settings", { followUpHours: 1 })).body.followUpHours).toBe(1);
    expect((await call("POST", "/settings", { followUpHours: 240 })).body.followUpHours).toBe(240);
    await call("POST", "/settings", { followUpHours: 48 });
    await call("POST", "/space", { id: "sp2" });
    expect((await getState()).followUpHours).toBe(24);
  });

  test("waiting items of another space are not exposed nor actionable", async () => {
    put({ state: "waiting" }, "o2", "sp2");
    expect((await getState()).waiting).toHaveLength(0);
    expect((await call("POST", "/items/o2", { action: "stopWaiting" })).status).toBe(404);
  });
});

describe("queue split", () => {
  const now = new Date("2026-11-24T15:00:00Z");
  const base: Item = {
    id: "x", spaceId: "s", origin: "direct", source: "Slack", title: "t", excerpt: "", url: null, waitingSince: now.toISOString(),
    asksSomething: true, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null,
  };
  const run = (status: "working" | "waiting") => ({ adapter: "t3", sessionId: "1", projectName: "p", status, reply: null, url: "", startedAt: now.toISOString() });
  const fu = (status: "esperando" | "respondio" | "vencido", extra = {}): Item => ({
    ...base, id: `f-${status}`, origin: "outgoing", asksSomething: false, state: status === "esperando" ? "waiting" : "open",
    followUp: { kind: "dm", who: "Lucas", sentText: "x", sentAt: "2026-11-22T15:00:00Z", dueAt: "2026-11-23T15:00:00Z", status, ...extra },
  });

  test("T3 working and waiting outgoing leave the queue and go to waiting, oldest first", () => {
    const t3: Item = { ...base, id: "t3", origin: "agent", waitingSince: "2026-11-24T10:00:00Z", agentRun: run("working") };
    const old = fu("esperando");
    old.waitingSince = "2026-11-20T10:00:00Z";
    const normal: Item = { ...base, id: "n" };
    const t3waits: Item = { ...base, id: "t3w", origin: "agent", agentRun: run("waiting") };
    const all = [t3, normal, old, t3waits];
    expect(buildQueue(all, now).map((e) => e.item.id).sort()).toEqual(["n", "t3w"]);
    expect(buildWaiting(all).map((i) => i.id)).toEqual(["f-esperando", "t3"]);
    expect(buildWaiting([{ ...t3, state: "done" }])).toEqual([]);
  });

  test("reasons: respondio is ok/high, vencido is urgent with age", () => {
    const r = reasonsFor(fu("respondio"), now).find((x) => x.label === "Lucas respondió")!;
    expect(r).toMatchObject({ tone: "ok" });
    expect(r.weight).toBeGreaterThanOrEqual(70);
    const v = reasonsFor(fu("vencido"), now).find((x) => x.label.startsWith("Sin respuesta"))!;
    expect(v).toMatchObject({ label: "Sin respuesta de Lucas hace 2 d", tone: "urgent" });
    expect(reasonsFor(fu("vencido", { sentAt: "2026-11-24T12:00:00Z" }), now).map((x) => x.label)).toContain("Sin respuesta de Lucas hace 3 h");
  });

  test("badge ignores waiting items and working T3", () => {
    const t3: Item = { ...base, id: "t3", agentRun: run("working") };
    expect(badgeCount([t3, fu("esperando")], now)).toBe(0);
    expect(badgeCount([{ ...base, id: "ask" }], now)).toBe(1);
  });

  test("demo: esperando in waiting, respondio and vencido in the queue, T3 working in waiting", async () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "sm-demo-")));
    seedDemo(s, new Date());
    const demo = createApp({ store: s, token: "tok", adapter: idle });
    const res = await demo.fetch(new Request("http://x/state", { headers: { authorization: "Bearer tok" } }));
    const st = (await res.json()) as AppState;
    expect(st.waiting.map((i) => i.id).sort()).toEqual(["i-cupones", "i-out-pr"]);
    const q = st.queue.map((e) => e.item.id);
    expect(q).toContain("i-out-fecha");
    expect(q).toContain("i-out-deploy");
    expect(q).not.toContain("i-cupones");
    expect(st.followUpHours).toBe(24);
  });
});
