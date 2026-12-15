import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost } from "../src/ai/types";
import { createApp } from "../src/app";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { AppState } from "../src/contract";
import type { Account, AgentSession, AgentStatus, Message, Place } from "../src/model";
import { Store } from "../src/store";

const msg = (accountId: string, id: string, text: string): Message => ({
  id, accountId, placeId: null, author: "ana", text, at: "2026-01-01T10:00:00Z", url: `https://x/${id}`, threadKey: `t-${id}`,
});

class Conn implements MessageConnector {
  info = { kind: "fake", displayName: "Fake", auth: "token" as const, fields: [{ key: "token", label: "T", secret: true, scope: "account" as const }], sendsAs: "you" as const };
  direct: Message[] = [];
  placed: Message[] = [];
  async connect(): Promise<Account> { return { id: "x", spaceId: "x", kind: "x", name: "ws", me: "U1" }; }
  async disconnect() {}
  async listPlaces(a: Account): Promise<Place[]> { return [{ id: `${a.id}:C1`, accountId: a.id, name: "#infra", kind: "channel" }]; }
  async fetchNew(_a: Account, _p: Place[], _c: Cursor) { return { messages: this.placed, cursor: { value: "1" } }; }
  async directToMe(_a: Account, _c: Cursor) { return { messages: this.direct, cursor: { value: "1" } }; }
  async thread(_a: Account, m: Message) { return [m]; }
}

/** Direct messages "ask" only when they contain "?"; monitor verdict comes from the text. */
const ai: AI = {
  ready: async () => true,
  classify: async (_m, ms) => ms.map((m) => ({
    messageId: m.id, title: m.text, asksSomething: false,
    verdict: m.text.includes("fyi") ? "info" : m.text.includes("resuelto") ? "resolved" : "work",
  })),
  summarize: async (ms) => ms.map((m) => ({ messageId: m.id, title: m.text, asksSomething: m.text.includes("?") })),
  draft: async () => "",
  agentPrompt: async () => "",
  brief: async () => "",
  digest: async () => [],
  cluster: async () => ({ topics: [] }),
  areas: async () => ({ areas: [] }),
  findSessions: async () => [],
  analyze: async (_p, _c, inputs) => inputs.map((c) => {
    const m = c.messages[c.messages.length - 1];
    const status = m.text.includes("fyi") ? "info" : m.text.includes("resuelto") ? "resuelto" : c.monitor || m.text.includes("?") ? "te_toca" : "info";
    return { id: c.id, status, title: m.text, why: "w", who: m.author, asksSomething: !c.monitor && m.text.includes("?") };
  }),
};
const host: AiHost = {
  providers: async () => [{ provider: "claude", displayName: "Claude Code", installed: true, version: "1", accounts: [{ account: "/h/.claude", label: "x", loggedIn: true }] }],
  forChoice: () => ai,
};

class T3 implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  sessions: AgentSession[] = [];
  thread: { status: AgentStatus; lastReply: string | null } = { status: "working", lastReply: null };
  async detect() { return { installed: true, running: true }; }
  async listProjects() { return [{ id: "p1", adapter: "t3", name: "alpha", path: "/a" }]; }
  async listSessions() { return this.sessions; }
  async start(projectId: string) { return { id: "th1", adapter: "t3", projectId, title: "t", status: "working" as const, lastMessage: "", updatedAt: "", url: "u" }; }
  async get() { return { ...this.thread, url: "u" }; }
}

const waiting = (id: string): AgentSession => ({ id, adapter: "t3", projectId: "p1", title: `sesión ${id}`, status: "waiting", lastMessage: "¿sigo?", updatedAt: "2026-01-01T00:00:00Z", url: "u" });
const run = { adapter: "t3", sessionId: "th1", projectName: "alpha", status: "working" as const, reply: null, url: "u", startedAt: "x" };

let store: Store;
let conn: Conn;
let t3: T3;
let app: ReturnType<typeof createApp>;
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: "Bearer tok", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const state = async () => (await call("GET", "/state")).body as AppState;
const mkSpace = async (name: string) => (await call("POST", "/spaces", { name, letter: name[0], color: "#123456" })).body as AppState;
/** One pass of the sync plus the conversation worker (quiet time is 0 here). */
const tick = async () => {
  await app.sync.tick();
  await app.conversations.drain();
};
const setup = async (notify: boolean) => {
  const acc = (await call("POST", "/accounts", { kind: "fake", fields: { token: "t" } })).body.accounts.at(-1) as Account;
  const place = ((await call("GET", `/accounts/${acc.id}/places`)).body as Place[])[0];
  await call("POST", "/monitors", { name: "Infra", rule: "r", places: [place], notify });
  return acc;
};

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-notices-")));
  conn = new Conn();
  t3 = new T3();
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: "/h/.claude" }));
  app = createApp({ store, token: "tok", adapter: t3, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0 } });
});

describe("notices", () => {
  test("direct item that asks something; ack; no duplicates across cycles", async () => {
    await mkSpace("A");
    const acc = await setup(false);
    conn.direct = [msg(acc.id, "m1", "¿puedes revisar?"), msg(acc.id, "m2", "gracias")];
    await tick();
    await tick();
    const s = await state();
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0].body).toBe("¿puedes revisar?");
    expect(s.badge).toBe(1);
    await call("POST", "/notices/ack", { ids: [s.notices[0].id] });
    await tick();
    expect((await state()).notices).toEqual([]);
    expect((await call("POST", "/notices/ack", { ids: "x" })).status).toBe(400);
  });

  test("monitor: work + notify only; info and resolved produce none", async () => {
    await mkSpace("A");
    const acc = await setup(true);
    conn.placed = [msg(acc.id, "w", "falla el deploy"), msg(acc.id, "i", "fyi nuevo release"), msg(acc.id, "r", "resuelto ya")];
    await tick();
    const s = await state();
    expect(s.notices.map((n) => n.body)).toEqual(["falla el deploy"]);
    expect(s.badge).toBe(1);
  });

  test("monitor notify=false produces none (badge still counts the work item)", async () => {
    await mkSpace("A");
    const acc = await setup(false);
    conn.placed = [msg(acc.id, "w", "falla el deploy")];
    await tick();
    const s = await state();
    expect(s.notices).toEqual([]);
    expect(s.badge).toBe(1);
  });

  test("inactive spaces keep notices hidden and they are dropped on switch", async () => {
    const a = await mkSpace("A");
    const acc = await setup(true);
    await mkSpace("B");
    conn.direct = [msg(acc.id, "m1", "¿me ayudas?")];
    await tick();
    const inB = await state();
    expect(inB.notices).toEqual([]);
    expect(inB.badge).toBe(0);
    expect(store.getSetting("notices")).toContain("m1");
    const back = (await call("POST", "/space", { id: a.activeSpaceId })).body as AppState;
    expect(back.notices).toEqual([]);
    expect(back.queue).toHaveLength(1);
    expect(back.badge).toBe(1);
    expect(store.getSetting("notices")).not.toContain("m1");
  });

  test("T3: waiting session notifies once; a run ending notifies; a dismissed item stays quiet", async () => {
    await mkSpace("A");
    store.put("agentProject", { id: "p1", adapter: "t3", name: "alpha", path: "/a", spaceId: store.list("space")[0].id });
    t3.sessions = [waiting("s1")];
    await app.sync.tick();
    await app.sync.tick();
    let s = await state();
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0].title).toBe("T3 · alpha");
    expect(s.badge).toBe(1);
    await call("POST", "/notices/ack", { ids: s.notices.map((n) => n.id) });

    const base = store.get("item", s.queue[0].item.id)!;
    store.put("item", { ...base, id: "direct1", origin: "direct", asksSomething: false, agentRun: run });
    t3.thread = { status: "done", lastReply: "listo" };
    await app.sync.tick();
    await app.sync.tick();
    s = await state();
    expect(s.notices.map((n) => n.itemId)).toEqual(["direct1"]);
    expect(s.notices[0].body.startsWith("Terminó")).toBe(true);

    await call("POST", "/notices/ack", { ids: s.notices.map((n) => n.id) });
    store.put("item", { ...store.get("item", "direct1")!, state: "done", agentRun: run });
    await app.sync.tick();
    expect((await state()).notices).toEqual([]);
  });

  test("T3: Listo pressed while the run's status is being read stays done", async () => {
    await mkSpace("A");
    const acc = await setup(false);
    conn.direct = [msg(acc.id, "m1", "¿puedes revisar?")];
    await tick();
    const id = (await state()).queue[0].item.id;
    store.put("item", { ...store.get("item", id)!, agentRun: run });
    t3.thread = { status: "done", lastReply: "listo" };
    const get = t3.get.bind(t3);
    t3.get = async () => {
      expect((await call("POST", `/items/${id}`, { action: "done" })).status).toBe(200); // Listo during the read
      return get();
    };
    await app.sync.tick();
    const item = store.get("item", id)!;
    expect(item.state).toBe("done");
    expect(item.agentRun?.status).toBe("done");
  });

  test("long bodies are cut and the Avisos setting turns everything off", async () => {
    await mkSpace("A");
    const acc = await setup(false);
    conn.direct = [msg(acc.id, "m1", `¿${"x".repeat(300)}?`)];
    await tick();
    expect((await state()).notices[0].body.length).toBeLessThanOrEqual(140);
    expect((await call("POST", "/settings", { notifications: false })).body.settings.notifications).toBe(false);
    expect((await state()).notices).toEqual([]);
    conn.direct = [msg(acc.id, "m2", "¿otra?")];
    await tick();
    await call("POST", "/settings", { notifications: true });
    expect((await state()).notices).toEqual([]); // nothing was recorded while off
  });
});
