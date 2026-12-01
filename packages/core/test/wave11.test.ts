// Wave 11: bots in monitors, failures you can retry, health counters, "seen".
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import { messageBlock } from "../src/ai/prompts";
import type { AI, AiHost, Classification, ConversationInput, ConversationVerdict } from "../src/ai/types";
import { createApp } from "../src/app";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { AppState, MonitorView } from "../src/contract";
import { refOf } from "../src/conversations";
import type { Account, ConvRef, Message } from "../src/model";
import { Store } from "../src/store";

const idle: AgentAdapter = {
  kind: "t3", displayName: "Fake",
  detect: async () => ({ installed: true, running: true }),
  listProjects: async () => [], listSessions: async () => [],
  get: async () => ({ status: "done", lastReply: null, url: "u" }),
};

const MIN = 60_000;
const W = "/h/.claude-work";
let clock = Date.now();
const iso = (min: number) => new Date(clock + min * MIN).toISOString();

/** A top-level post of #infra (or a bot's). */
const post = (id: string, text: string, o: { bot?: string; author?: string; min?: number } = {}): Message => ({
  id: `a1:C1:${id}`, accountId: "a1", placeId: "a1:C1", author: o.bot ?? o.author ?? "Ana", text, at: iso(o.min ?? 0),
  url: `https://x/${id}`, threadKey: `C1:${id}`, where: "#infra", ...(o.bot ? { bot: true } : {}),
});

class Conn implements MessageConnector {
  info = { kind: "fake", displayName: "Slack", auth: "token" as const, fields: [], sendsAs: "you" as const };
  placed: Message[] = [];
  botPosts: Message[] = [];
  botCalls = 0;
  fetchFail: string | null = null;
  convFails = false;
  async connect(): Promise<Account> { throw new Error("no"); }
  async disconnect() {}
  async listPlaces() { return []; }
  async fetchNew(_a: Account, _p: unknown, _c: Cursor) {
    if (this.fetchFail) throw new Error(this.fetchFail);
    const messages = this.placed;
    this.placed = [];
    return { messages, cursor: { value: "f" } };
  }
  async botPostsSince() { this.botCalls++; return this.botPosts; }
  async directToMe(_a: Account, _c: Cursor) { return { messages: [], cursor: { value: "d" } }; }
  async thread(_a: Account, msg: Message) { return [msg]; }
  conversation = async (a: Account, ref: ConvRef) => {
    if (this.convFails) throw new Error("boom");
    return [...this.placed, ...this.botPosts, ...this.all].filter((x) => refOf(a, x).key === ref.key);
  };
  all: Message[] = [];
}

class FakeAI implements AI {
  async findSessions(): Promise<never[]> { return []; }
  fail: string | null = null;
  skip = false;
  inputs: ConversationInput[] = [];
  /** Statuses by message text. */
  status = (text: string): ConversationVerdict["status"] => (text.includes("ruido") ? "info" : "te_toca");
  async analyze(_p: string, _c: unknown, inputs: ConversationInput[]): Promise<ConversationVerdict[]> {
    if (this.fail) throw new Error(this.fail);
    this.inputs.push(...inputs);
    if (this.skip) return [];
    return inputs.map((c) => {
      const last = c.messages[c.messages.length - 1];
      return { id: c.id, status: this.status(last.text), title: `T: ${last.text}`, why: "porque sí", who: last.author, asksSomething: true };
    });
  }
  async ready() { return true; }
  async classify(): Promise<Classification[]> { return []; }
  async summarize() { return []; }
  async draft() { return "x"; }
  async agentPrompt() { return "x"; }
  async brief() { return ""; }
  async digest() { return []; }
  async cluster() { return { topics: [] }; }
  async areas() { return { areas: [] }; }
}

let store: Store;
let conn: Conn;
let ai: FakeAI;
let app: ReturnType<typeof createApp>;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const mon = async (): Promise<MonitorView> => ((await call("GET", "/state")).body as AppState).monitors[0];
const tick = async () => {
  await app.sync.tick();
  await app.conversations.drain();
};
const PLACE = { id: "a1:C1", accountId: "a1", name: "infra", kind: "channel" };
const mkMonitor = (extra: Record<string, unknown> = {}) =>
  call("POST", "/monitors", { name: "Infra", rule: "hallazgos nuevos", places: [PLACE], notify: false, ...extra });
const ID = (id: string) => `conv-a1:C1:${id}`;

beforeEach(() => {
  clock = Date.now();
  store = new Store(mkdtempSync(join(tmpdir(), "sm-w11-")));
  conn = new Conn();
  ai = new FakeAI();
  const host: AiHost = {
    providers: async () => [{ provider: "claude", displayName: "Claude Code", installed: true, version: "1", accounts: [{ account: W, label: "work", loggedIn: true }] }],
    forChoice: () => ai,
  };
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: W }));
  store.setSetting("wave11.botBackfill", "1"); // most tests do not backfill
  store.put("space", { id: "sp1", name: "A", letter: "A", color: "#111111", order: 0 });
  store.put("account", { id: "a1", spaceId: "sp1", kind: "fake", name: "ws", me: "UME" });
  store.setSetting("activeSpace", "sp1");
  app = createApp({ store, token: "tok", adapter: idle, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0, now: () => clock } });
});

describe("bots", () => {
  test("a top-level bot post becomes a conversation item marked fromBot; the AI sees it as a bot", async () => {
    await mkMonitor();
    conn.placed = [post("1", "Hallazgo: el Estatuto está incompleto", { bot: "Dwight Schrute" })];
    await tick();
    const it = store.get("item", ID("1"))!;
    expect(it).toMatchObject({ origin: "monitor", fromBot: true, state: "open" });
    expect(ai.inputs[0].messages[0]).toMatchObject({ author: "Dwight Schrute", bot: true });
    expect(messageBlock(ai.inputs[0].messages[0])).toContain('author="Dwight Schrute (bot)"');
    expect(store.get("item", ID("1"))!.seenAt ?? null).toBeNull();
  });

  test("human posts are not fromBot", async () => {
    await mkMonitor();
    conn.placed = [post("1", "¿puedes mirar esto?")];
    await tick();
    expect(store.get("item", ID("1"))!.fromBot).toBeUndefined();
  });

  test("ignoredBots (case-insensitive) skips that bot but it is still listed in botsSeen", async () => {
    await mkMonitor({ ignoredBots: ["  dwight schrute ", "Dwight Schrute"] });
    expect(store.list("monitor")[0].ignoredBots).toEqual(["dwight schrute"]);
    conn.placed = [post("1", "hallazgo", { bot: "Dwight Schrute" }), post("2", "hola", { author: "Ana" })];
    await tick();
    expect(store.get("item", ID("1"))).toBeNull();
    expect(store.get("item", ID("2"))).not.toBeNull();
    const m = await mon();
    expect(m.botsSeen).toEqual(["Dwight Schrute"]);
    expect(m.health.readToday).toBe(2);
  });

  test("ignoredBots can be updated and is validated", async () => {
    await mkMonitor();
    const id = store.list("monitor")[0].id;
    expect((await call("POST", `/monitors/${id}`, { ignoredBots: ["A", "b", "a"] })).status).toBe(200);
    expect(store.list("monitor")[0].ignoredBots).toEqual(["A", "b"]);
    expect((await call("POST", `/monitors/${id}`, { ignoredBots: Array.from({ length: 31 }, (_, i) => `b${i}`) })).status).toBe(400);
    expect((await call("POST", `/monitors/${id}`, { ignoredBots: ["x".repeat(81)] })).status).toBe(400);
    expect((await call("POST", `/monitors/${id}`, { ignoredBots: "x" })).status).toBe(400);
    expect(store.list("monitor")[0].ignoredBots).toEqual(["A", "b"]);
  });

  test("botsSeen forgets bots not seen for more than 7 days", async () => {
    await mkMonitor();
    const id = store.list("monitor")[0].id;
    store.setSetting(`monitor.health.${id}`, JSON.stringify({ bots: { Viejo: new Date(Date.now() - 8 * 86_400_000).toISOString(), Nuevo: new Date().toISOString() } }));
    expect((await mon()).botsSeen).toEqual(["Nuevo"]);
  });

  test("backfill runs once: recovers bot posts without an item, skips known ones and ignored bots", async () => {
    store.setSetting("wave11.botBackfill", "0");
    await mkMonitor({ ignoredBots: ["Spam"] });
    store.put("item", { id: ID("old"), spaceId: "sp1", origin: "monitor", source: "", title: "ya", excerpt: "", url: null, waitingSince: iso(0), asksSomething: false, verdict: null, monitorId: null, state: "done", snoozedUntil: null, draft: null, agentRun: null });
    conn.botPosts = [post("1", "hallazgo uno", { bot: "Dwight Schrute" }), post("old", "ya visto", { bot: "Dwight Schrute" }), post("3", "ruido", { bot: "Spam" })];
    await tick();
    expect(store.get("item", ID("1"))).toMatchObject({ fromBot: true, monitorId: store.list("monitor")[0].id });
    expect(store.get("item", ID("3"))).toBeNull();
    expect(store.get("item", ID("old"))!.title).toBe("ya");
    expect(store.getSetting("wave11.botBackfill")).toBe("1");
    expect(conn.botCalls).toBe(1);
    conn.botPosts = [post("4", "otro", { bot: "Dwight Schrute" })];
    await tick();
    expect(conn.botCalls).toBe(1);
    expect(store.get("item", ID("4"))).toBeNull();
  });

  test("a failing backfill is retried on the next pass", async () => {
    store.setSetting("wave11.botBackfill", "0");
    await mkMonitor();
    conn.botPostsSince = async () => { throw new Error("ratelimited"); };
    await tick();
    expect(store.getSetting("wave11.botBackfill")).toBe("0");
  });
});

describe("failures", () => {
  const advance = async () => {
    clock += 3 * MIN;
    await app.conversations.drain();
  };

  test("no verdict 3 times: kept as an analysis failure with its payload, then retry recovers it", async () => {
    await mkMonitor();
    ai.skip = true;
    conn.placed = [post("1", "Segundo hallazgo: en Colombia hay un hueco", { bot: "Dwight Schrute", min: -5 })];
    await tick();
    await advance();
    await advance();
    let m = await mon();
    expect(m.failures).toHaveLength(1);
    expect(m.failures[0]).toMatchObject({ id: ID("1"), stage: "analysis", error: "La IA no devolvió veredicto", attempts: 3, placeId: "a1:C1", url: "https://x/1" });
    expect(m.failures[0].label).toContain("#infra · Dwight Schrute");
    expect(m.failures[0].label).toContain("«Segundo hallazgo: en Colombia hay un hueco»");
    expect(m.failures[0].label.length).toBeLessThanOrEqual(120);
    expect(JSON.parse(store.getSetting("conv.pending")!)).toHaveLength(1); // payload kept
    const calls = ai.inputs.length;
    await advance();
    expect(ai.inputs.length).toBe(calls); // no more automatic tries
    ai.skip = false;
    const r = await call("POST", `/monitors/${m.id}/retry`, { failureId: ID("1") });
    expect(r.status).toBe(200);
    expect(r.body.monitors[0].failures).toEqual([]);
    expect(store.get("item", ID("1"))).toMatchObject({ state: "open", fromBot: true });
  });

  test("a retry that fails again updates attempts and error", async () => {
    await mkMonitor();
    ai.skip = true;
    conn.placed = [post("1", "algo")];
    await tick();
    await advance();
    await advance();
    ai.skip = false;
    ai.fail = "sesión vencida";
    const r = await call("POST", `/monitors/${store.list("monitor")[0].id}/retry`, {});
    expect(r.body.monitors[0].failures[0]).toMatchObject({ attempts: 4, error: "La IA falló: sesión vencida" });
  });

  test("AI errors count per entry and end as failures too", async () => {
    await mkMonitor();
    ai.fail = "caída";
    conn.placed = [post("1", "uno"), post("2", "dos")];
    await tick();
    await advance();
    await advance();
    const m = await mon();
    expect(m.failures.map((f) => f.error)).toEqual(["La IA falló: caída", "La IA falló: caída"]);
  });

  test("context read failing 3 times is a context failure; retry reads again", async () => {
    await mkMonitor();
    conn.convFails = true;
    conn.placed = [post("1", "uno")];
    await tick();
    await advance();
    await advance();
    const m = await mon();
    expect(m.failures[0]).toMatchObject({ stage: "context", attempts: 3 });
    expect(m.failures[0].error).toContain("boom");
    conn.convFails = false;
    conn.all = [post("1", "uno")];
    const r = await call("POST", `/monitors/${m.id}/retry`, {});
    expect(r.body.monitors[0].failures).toEqual([]);
    expect(store.get("item", ID("1"))).not.toBeNull();
  });

  test("direct conversations are never dropped nor listed: they keep backing off", async () => {
    await mkMonitor();
    ai.skip = true;
    const direct: Message = { ...post("d", "hola"), id: "a1:D1:d", placeId: "a1:D1", where: "DM", threadKey: "D1:d" };
    app.conversations.touch({ id: "a1", spaceId: "sp1", kind: "fake", name: "ws", me: "UME" }, direct);
    for (let i = 0; i < 5; i++) await advance();
    expect(JSON.parse(store.getSetting("conv.pending")!)).toHaveLength(1);
    expect((await mon()).failures).toEqual([]);
  });

  test("a failing read is listed after 3 passes and clears on the next good read", async () => {
    await mkMonitor();
    conn.fetchFail = "Slack: ratelimited";
    await tick();
    await tick();
    expect((await mon()).failures).toEqual([]);
    await tick();
    let m = await mon();
    expect(m.failures).toHaveLength(1);
    expect(m.failures[0]).toMatchObject({ stage: "fetch", placeId: "a1:C1", label: "#infra · lectura del canal", error: "Slack: ratelimited", attempts: 3 });
    expect(m.health.checkedAt).toBeNull();
    conn.fetchFail = null;
    await tick();
    m = await mon();
    expect(m.failures).toEqual([]);
    expect(m.health.checkedAt).not.toBeNull();
  });

  test("retry of a read failure reads the place now", async () => {
    await mkMonitor();
    conn.fetchFail = "Slack: ratelimited";
    for (let i = 0; i < 3; i++) await tick();
    const m = await mon();
    conn.fetchFail = null;
    conn.placed = [post("9", "llegó")];
    const r = await call("POST", `/monitors/${m.id}/retry`, { failureId: m.failures[0].id });
    expect(r.body.monitors[0].failures).toEqual([]);
    expect(r.body.monitors[0].health.readToday).toBe(1);
    expect((await call("POST", `/monitors/${m.id}/retry`, { failureId: "nope" })).status).toBe(404);
  });
});

describe("health and seen", () => {
  test("counters of today", async () => {
    await mkMonitor();
    conn.placed = [post("1", "para ti"), post("2", "ruido de fondo"), post("3", "hallazgo", { bot: "Dwight Schrute" })];
    await tick();
    const m = await mon();
    expect(m.health).toMatchObject({ readToday: 3, forYouToday: 2, discardedToday: 1 });
    expect(m.health.checkedAt).not.toBeNull();
    // Counters keep adding up during the day.
    conn.placed = [post("4", "otro")];
    await tick();
    expect((await mon()).health.readToday).toBe(4);
  });

  test("seen sets seenAt once and changes nothing else", async () => {
    await mkMonitor();
    conn.placed = [post("1", "para ti")];
    await tick();
    const before = store.get("item", ID("1"))!;
    const calls = ai.inputs.length;
    const a = await call("POST", `/items/${ID("1")}`, { action: "seen" });
    expect(a.status).toBe(200);
    const first = a.body.seenAt as string;
    expect(first).toBeTruthy();
    await call("POST", `/items/${ID("1")}`, { action: "seen" });
    const after = store.get("item", ID("1"))!;
    expect(after.seenAt).toBe(first);
    expect({ ...after, seenAt: null }).toEqual({ ...before, seenAt: null });
    await tick();
    expect(ai.inputs.length).toBe(calls);
  });
});
