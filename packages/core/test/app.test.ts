import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import { createApp } from "../src/app";
import type { AppState } from "../src/contract";
import type { AgentSession, AgentStatus, Item } from "../src/model";
import { Store } from "../src/store";

class Fake implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  projects = [
    { id: "p1", adapter: "t3", name: "alpha", path: "/a" },
    { id: "p2", adapter: "t3", name: "beta", path: "/b" },
  ];
  sessions: Record<string, AgentSession[]> = {};
  threads: Record<string, { status: AgentStatus; lastReply: string | null }> = {};
  failList: string | null = null;
  starts: string[] = [];
  gets = 0;
  sends: string[] = [];
  async detect() { return { installed: true, running: true }; }
  async listProjects() {
    if (this.failList) throw new Error(this.failList);
    return this.projects;
  }
  async listSessions(id: string) { return this.sessions[id] ?? []; }
  async start(projectId: string, prompt: string) {
    this.starts.push(prompt);
    const id = `th${this.starts.length}`;
    this.threads[id] = { status: "working", lastReply: null };
    return { id, adapter: "t3", projectId, title: "t", status: "working" as const, lastMessage: "", updatedAt: new Date().toISOString(), url: "u" };
  }
  async send(id: string, text: string) {
    this.sends.push(text);
    this.threads[id] = { status: "working", lastReply: null };
  }
  async get(id: string) {
    this.gets++;
    return { ...this.threads[id], url: "u" }; }
}

const TOKEN = "tok";
let store: Store;
let fake: Fake;
let app: ReturnType<typeof createApp>;

const call = async (method: string, path: string, body?: unknown, token = TOKEN) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const getState = async () => (await call("GET", "/state")).body as AppState;
const mkSpace = async (name: string, letter = name[0]) => (await call("POST", "/spaces", { name, letter, color: "#123456" })).body as AppState;

const item = (id: string, spaceId: string): Item => ({
  id, spaceId, origin: "direct", source: "Slack", title: id, excerpt: "", url: null,
  waitingSince: "2026-01-01T00:00:00Z", asksSomething: true, verdict: null, monitorId: null,
  state: "open", snoozedUntil: null, draft: null, agentRun: null,
});
const session = (id: string, projectId: string, status: AgentStatus): AgentSession =>
  ({ id, adapter: "t3", projectId, title: `title ${id}`, status, lastMessage: "?", updatedAt: "2026-01-01T00:00:00Z", url: "u" });

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-app-")));
  fake = new Fake();
  app = createApp({ store, token: TOKEN, adapter: fake });
});

describe("setup", () => {
  test("auth, empty first run, then create a space", async () => {
    expect((await call("GET", "/state", undefined, "bad")).status).toBe(401);
    const s0 = await getState();
    expect(s0.needsSetup).toBe(true);
    expect(s0.demo).toBe(false);
    expect(s0.spaces).toEqual([]);
    const s1 = await mkSpace("Trabajo", "T");
    expect(s1.needsSetup).toBe(false);
    expect(s1.activeSpaceId).toBe(s1.spaces[0].id);
  });

  test("validates space bodies", async () => {
    expect((await call("POST", "/spaces", { name: "X", letter: "XY", color: "#fff" })).status).toBe(400);
    expect((await call("POST", "/spaces", { name: "", letter: "X", color: "#fff" })).status).toBe(400);
    expect((await call("POST", "/spaces", { name: "X", letter: "X" })).status).toBe(400);
    const s = await mkSpace("Uno", "U");
    expect((await call("POST", `/spaces/${s.activeSpaceId}`, { letter: "" })).status).toBe(400);
    const r = await call("POST", `/spaces/${s.activeSpaceId}`, { name: "Otro" });
    expect(r.body.spaces[0]).toMatchObject({ name: "Otro", letter: "U" });
    expect((await call("POST", "/spaces/nope", { name: "x" })).status).toBe(404);
    expect((await call("POST", "/space", { id: "nope" })).status).toBe(404);
  });

  test("demo only while needsSetup", async () => {
    const r = await call("POST", "/demo", {});
    expect(r.body.demo).toBe(true);
    expect(r.body.needsSetup).toBe(false);
    expect((await call("POST", "/demo", {})).status).toBe(409);
  });
});

describe("isolation and projects", () => {
  test("two spaces never see each other's items, projects or sessions", async () => {
    const a = (await mkSpace("A")).activeSpaceId;
    const b = (await mkSpace("B")).activeSpaceId;
    store.put("item", item("ia", a));
    store.put("item", item("ib", b));
    await app.sync.tick();
    // Active = B: assign p2 to B, switch to A, assign p1.
    await call("POST", "/agents/projects/p2", { assign: true });
    await call("POST", "/space", { id: a });
    await call("POST", "/agents/projects/p1", { assign: true });
    fake.sessions = { p1: [session("s1", "p1", "done")], p2: [session("s2", "p2", "done")] };
    await app.sync.tick();

    const sa = await getState();
    expect(sa.queue.map((q) => q.item.id)).toEqual(["ia"]);
    expect(sa.agents.projects.map((p) => p.id)).toEqual(["p1"]);
    expect(sa.agents.sessions.map((s) => s.id)).toEqual(["s1"]);
    expect(sa.agents.unassigned).toEqual([]);

    // Routes on the other space's data look like 404.
    expect((await call("POST", "/items/ib", { action: "done" })).status).toBe(404);
    expect((await call("POST", "/items/ib/agent", { projectId: "p2", prompt: "x" })).status).toBe(404);
    expect((await call("POST", "/agents/projects/p2", { assign: true })).status).toBe(404);
    expect((await call("POST", "/agents/projects/p2", { assign: false })).status).toBe(404);
    // A project of another space cannot be used for an item of this one.
    expect((await call("POST", "/items/ia/agent", { projectId: "p2", prompt: "x" })).status).toBe(404);

    const sb = (await call("POST", "/space", { id: b })).body as AppState;
    expect(sb.queue.map((q) => q.item.id)).toEqual(["ib"]);
    expect(sb.agents.projects.map((p) => p.id)).toEqual(["p2"]);
  });

  test("assign and release a project", async () => {
    await mkSpace("A");
    await app.sync.tick();
    let s = await getState();
    expect(s.agents.unassigned.map((p) => p.id).sort()).toEqual(["p1", "p2"]);
    s = (await call("POST", "/agents/projects/p1", { assign: true })).body;
    expect(s.agents.projects.map((p) => p.id)).toEqual(["p1"]);
    expect(s.agents.unassigned.map((p) => p.id)).toEqual(["p2"]);
    await app.sync.tick(); // sync keeps the assignment
    expect((await getState()).agents.projects.map((p) => p.id)).toEqual(["p1"]);
    expect((await call("POST", "/agents/projects/p1", { assign: "yes" })).status).toBe(400);
    s = (await call("POST", "/agents/projects/p1", { assign: false })).body;
    expect(s.agents.projects).toEqual([]);
    expect(s.agents.unassigned.length).toBe(2);
  });
});

describe("agent runs", () => {
  async function setup() {
    const id = (await mkSpace("A")).activeSpaceId;
    store.put("item", item("i1", id));
    await app.sync.tick();
    await call("POST", "/agents/projects/p1", { assign: true });
    return id;
  }

  test("send to agent: working, then done brings the item back with the reply", async () => {
    await setup();
    expect((await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "" })).status).toBe(400);
    const r = await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "haz algo" });
    expect(r.status).toBe(200);
    expect(r.body.agentRun).toMatchObject({ status: "working", sessionId: "th1", projectName: "alpha" });
    expect((await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "otra" })).status).toBe(409);
    expect(fake.starts).toEqual(["haz algo"]);

    await call("POST", "/items/i1", { action: "snooze", until: "2999-01-01T00:00:00Z" });
    fake.threads["th1"] = { status: "done", lastReply: "listo" };
    await app.sync.tick();
    const it = store.get("item", "i1")!;
    expect(it.agentRun).toMatchObject({ status: "done", reply: "listo" });
    expect(it.state).toBe("open");
    expect(Date.now() - Date.parse(it.waitingSince)).toBeLessThan(5000);
    expect((await getState()).queue.map((q) => q.item.id)).toEqual(["i1"]);

    // Follow up in the same thread.
    const f = await call("POST", "/items/i1/agent/reply", { text: "gracias" });
    expect(f.body.agentRun.status).toBe("working");
    expect(fake.sends).toEqual(["gracias"]);
    expect((await call("POST", "/items/i1/agent/reply", { text: "x" })).status).toBe(409);
  });

  test("clear works for every status and keeps the item", async () => {
    await setup();
    for (const status of ["working", "waiting", "done", "failed"] as const) {
      store.update("item", "i1", { agentRun: { adapter: "t3", sessionId: "x", projectName: "alpha", status, reply: "r", url: "u", startedAt: "2026-01-01T00:00:00Z" } });
      const r = await call("POST", "/items/i1/agent/clear", {});
      expect(r.status).toBe(200);
      expect(r.body.agentRun).toBeNull();
      expect(store.get("item", "i1")).toMatchObject({ agentRun: null, state: "open" });
    }
    expect((await call("POST", "/items/nope/agent/clear", {})).status).toBe(404);
  });

  test("clear on another space's item is 404", async () => {
    const a = (await mkSpace("A")).activeSpaceId;
    const b = (await mkSpace("B")).activeSpaceId;
    store.put("item", { ...item("ia", a), agentRun: { adapter: "t3", sessionId: "x", projectName: "alpha", status: "done", reply: null, url: "u", startedAt: "2026-01-01T00:00:00Z" } });
    expect(b).not.toBe(a);
    expect((await call("POST", "/items/ia/agent/clear", {})).status).toBe(404);
    expect(store.get("item", "ia")!.agentRun).not.toBeNull();
  });

  test("re-send after done replaces the run; while working is 409", async () => {
    await setup();
    await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "uno" });
    expect((await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "dos" })).status).toBe(409);
    fake.threads["th1"] = { status: "done", lastReply: "listo" };
    await app.sync.tick();
    const r = await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "dos" });
    expect(r.status).toBe(200);
    expect(r.body.agentRun).toMatchObject({ status: "working", sessionId: "th2" });
    expect(fake.starts).toEqual(["uno", "dos"]);
  });

  test("sync stops polling a cleared run", async () => {
    await setup();
    await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "uno" });
    await app.sync.tick();
    expect(fake.gets).toBeGreaterThan(0);
    await call("POST", "/items/i1/agent/clear", {});
    fake.gets = 0;
    await app.sync.tick();
    await app.sync.tick();
    expect(fake.gets).toBe(0);
  });

  test("nothing is sent by the sync on its own", async () => {
    await setup();
    await app.sync.tick();
    expect(fake.starts).toEqual([]);
    expect(fake.sends).toEqual([]);
  });

  test("a waiting session creates exactly one item and closes when it stops waiting", async () => {
    await setup();
    fake.sessions = { p1: [session("s1", "p1", "waiting")], p2: [session("s2", "p2", "waiting")] };
    await app.sync.tick();
    await app.sync.tick();
    const agentItems = () => store.list("item").filter((i) => i.origin === "agent");
    expect(agentItems().length).toBe(1); // p2 is unassigned: no item
    expect(agentItems()[0]).toMatchObject({ asksSomething: true, source: "T3 · alpha", state: "open" });

    fake.sessions.p1 = [session("s1", "p1", "done")];
    await app.sync.tick();
    expect(agentItems().length).toBe(1);
    expect(agentItems()[0].state).toBe("done");
  });

  test("a waiting session tied to an item does not create another", async () => {
    await setup();
    await call("POST", "/items/i1/agent", { projectId: "p1", prompt: "x" });
    fake.sessions = { p1: [session("th1", "p1", "waiting")] };
    fake.threads["th1"] = { status: "waiting", lastReply: "¿cuál?" };
    await app.sync.tick();
    expect(store.list("item").length).toBe(1);
    expect(store.get("item", "i1")!.agentRun?.status).toBe("waiting");
  });

  test("adapter errors surface in agents.error and keep the last known list", async () => {
    await mkSpace("A");
    await app.sync.tick();
    fake.failList = "esquema cambió";
    await app.sync.tick();
    const s = await getState();
    expect(s.agents.error).toBe("esquema cambió");
    expect(s.agents.unassigned.length).toBe(2);
    fake.failList = null;
    await app.sync.tick();
    expect((await getState()).agents.error).toBeNull();
  });

  test("demo mode never calls the adapter", async () => {
    await call("POST", "/demo", {});
    let calls = 0;
    fake.listProjects = async () => { calls++; return []; };
    await app.sync.tick();
    expect(calls).toBe(0);
  });
});
