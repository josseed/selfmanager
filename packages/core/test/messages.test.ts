import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, Classification } from "../src/ai/types";
import { createApp } from "../src/app";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { AppState } from "../src/contract";
import type { Account, Message, Place } from "../src/model";
import { Store } from "../src/store";

const idle: AgentAdapter = {
  kind: "t3",
  displayName: "Fake",
  detect: async () => ({ installed: true, running: true }),
  listProjects: async () => [],
  listSessions: async () => [],
  get: async () => ({ status: "done", lastReply: null, url: "u" }),
};

const msg = (accountId: string, id: string, text: string, placeId: string | null = null): Message => ({
  id, accountId, placeId, author: "ana", text, at: "2026-01-01T10:00:00Z", url: `https://x/${id}`, threadKey: `t-${id}`,
});

/** A scripted connector that counts every call. */
class FakeConnector implements MessageConnector {
  info = {
    kind: "fake",
    displayName: "Fake",
    auth: "token" as const,
    fields: [
      { key: "token", label: "Token", secret: true, scope: "account" as const },
      { key: "client", label: "Client", secret: true, scope: "app" as const },
    ],
    sendsAs: "you" as const,
  };
  calls = { connect: 0, disconnect: 0, direct: 0, fetch: 0, send: 0 };
  sent: string[] = [];
  cursorsSeen: (string | null)[] = [];
  failFor = new Set<string>();
  failSend = false;
  directQueue: Record<string, Message[]> = {};
  placeQueue: Record<string, Message[]> = {};
  async connect(id: string, spaceId: string, fields: Record<string, string>): Promise<Account> {
    this.calls.connect++;
    if (fields.token === "bad") throw new Error("token inválido");
    return { id: "ignored", spaceId: "ignored", kind: "ignored", name: `ws-${fields.token}`, me: "U1" };
  }
  async disconnect() { this.calls.disconnect++; }
  async listPlaces(account: Account): Promise<Place[]> {
    return [
      { id: `${account.id}:C1`, accountId: account.id, name: "#infra", kind: "channel" },
      { id: `${account.id}:C2`, accountId: account.id, name: "#random", kind: "channel" },
    ];
  }
  async fetchNew(account: Account, _places: Place[], since: Cursor) {
    this.calls.fetch++;
    this.cursorsSeen.push(since.value);
    if (this.failFor.has(account.id)) throw new Error("boom");
    const messages = this.placeQueue[account.id] ?? [];
    return { messages, cursor: { value: `f${messages.length}` } };
  }
  async directToMe(account: Account, since: Cursor) {
    this.calls.direct++;
    this.cursorsSeen.push(since.value);
    if (this.failFor.has(account.id)) throw new Error("boom");
    const messages = this.directQueue[account.id] ?? [];
    return { messages, cursor: { value: `d${messages.length}` } };
  }
  async thread(_a: Account, m: Message) { return [m]; }
  async sendReply(_a: Account, _m: Message, text: string) {
    this.calls.send++;
    if (this.failSend) throw new Error("fallo al enviar");
    this.sent.push(text);
  }
}

class FakeAI implements AI {
  ok = true;
  calls = { classify: 0, summarize: 0, draft: 0, prompt: 0 };
  onUsage?: (u: { inputTokens: number; outputTokens: number; costUsd: number }) => void;
  cost = 0.5;
  async ready() { return this.ok; }
  async classify(_m: unknown, messages: Message[]): Promise<Classification[]> {
    this.calls.classify++;
    this.onUsage?.({ inputTokens: 1, outputTokens: 1, costUsd: this.cost });
    return messages.map((m) => ({
      messageId: m.id,
      verdict: m.text.includes("resuelto") ? "resolved" : m.text.includes("fyi") ? "info" : "work",
      title: `IA: ${m.text}`,
      asksSomething: true,
    }));
  }
  async summarize(messages: Message[]) {
    this.calls.summarize++;
    this.onUsage?.({ inputTokens: 1, outputTokens: 1, costUsd: this.cost });
    return messages.map((m) => ({ messageId: m.id, title: `Resumen: ${m.text}`, asksSomething: true }));
  }
  async draft() { this.calls.draft++; return "borrador"; }
  async agentPrompt() { this.calls.prompt++; return "haz esto"; }
}

const TOKEN = "tok";
let store: Store;
let conn: FakeConnector;
let ai: FakeAI;
let app: ReturnType<typeof createApp>;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const getState = async () => (await call("GET", "/state")).body as AppState;
const mkSpace = async (name: string) => (await call("POST", "/spaces", { name, letter: name[0], color: "#123456" })).body as AppState;
const connect = async (token = "t1") => {
  const r = await call("POST", "/accounts", { kind: "fake", fields: { token } });
  return r;
};
const lastAccount = (s: AppState) => s.accounts[s.accounts.length - 1];

/** Account + monitor on its first place, in the active space. */
async function setupMonitor(accountToken = "t1") {
  const s = await connect(accountToken);
  const acc = lastAccount(s.body);
  const places = (await call("GET", `/accounts/${acc.id}/places`)).body as Place[];
  const m = await call("POST", "/monitors", { name: "Infra", rule: "mis cosas", places: [places[0]], notify: false });
  return { acc, place: places[0], monitor: m.body.monitors[m.body.monitors.length - 1] as AppState["monitors"][number] };
}

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-msg-")));
  conn = new FakeConnector();
  ai = new FakeAI();
  app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai });
});

describe("accounts", () => {
  test("connect with a core-generated id, scoped to the active space; validates", async () => {
    expect((await connect()).status).toBe(409); // no space yet
    const sp = await mkSpace("A");
    expect((await call("POST", "/accounts", { kind: "nope", fields: {} })).status).toBe(404);
    expect((await call("POST", "/accounts", { kind: "fake", fields: {} })).status).toBe(400); // missing token
    expect((await call("POST", "/accounts", { kind: "fake", fields: { token: "x", extra: "y" } })).status).toBe(400);
    expect((await call("POST", "/accounts", { kind: "fake", fields: { token: "bad" } })).status).toBe(502);
    const r = await connect("t1");
    expect(r.status).toBe(200);
    expect(r.body.accounts).toHaveLength(1);
    expect(r.body.accounts[0]).toMatchObject({ kind: "fake", name: "ws-t1", spaceId: sp.activeSpaceId, error: null });
    expect(r.body.accounts[0].id).toMatch(/^acc-/);
    expect(r.body.connectors[0]).toMatchObject({ kind: "fake", appConfigured: false });
  });

  test("remove: disconnects, deletes places, drops them from monitors, other sources stay", async () => {
    await mkSpace("A");
    const a = lastAccount((await connect("t1")).body);
    const b = lastAccount((await connect("t2")).body);
    const pa = ((await call("GET", `/accounts/${a.id}/places`)).body as Place[])[0];
    const pb = ((await call("GET", `/accounts/${b.id}/places`)).body as Place[])[0];
    await call("POST", "/monitors", { name: "M", rule: "r", places: [pa, pb], notify: true });
    expect((await call("POST", "/accounts/nope/remove", {})).status).toBe(404);
    const r = await call("POST", `/accounts/${a.id}/remove`, {});
    expect(conn.calls.disconnect).toBe(1);
    expect(r.body.accounts.map((x: Account) => x.id)).toEqual([b.id]);
    expect(r.body.monitors[0].sources.map((x: { placeId: string }) => x.placeId)).toEqual([pb.id]);
    expect(store.list("place").map((p) => p.id)).toEqual([pb.id]);
    expect(store.list("monitor")[0].placeIds).toEqual([pb.id]);
  });

  test("appConfigured follows the connector:<kind> secret", async () => {
    const secrets = new Map<string, string>();
    app = createApp({
      store, token: TOKEN, adapter: idle, connectors: [conn],
      secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), remove: async (k) => void secrets.delete(k) },
    });
    expect((await getState()).connectors[0].appConfigured).toBe(false);
    secrets.set("connector:fake", "x");
    expect((await getState()).connectors[0].appConfigured).toBe(true);
  });
});

describe("monitors", () => {
  test("create, update, remove; places must be from this space's accounts", async () => {
    await mkSpace("A");
    const { acc, monitor } = await setupMonitor();
    expect(monitor).toMatchObject({ name: "Infra", rule: "mis cosas", notify: false });
    expect(monitor.sources).toEqual([{ placeId: `${acc.id}:C1`, name: "#infra", placeKind: "channel", accountId: acc.id, accountKind: "fake", accountName: "ws-t1" }]);

    const bad = (b: unknown) => call("POST", "/monitors", b);
    const p = { id: `${acc.id}:C2`, accountId: acc.id, name: "#random", kind: "channel" };
    expect((await bad({ name: "", rule: "r", places: [], notify: true })).status).toBe(400);
    expect((await bad({ name: "x", rule: "r", places: [{ ...p, kind: "zzz" }], notify: true })).status).toBe(400);
    expect((await bad({ name: "x", rule: "r", places: [p], notify: "si" })).status).toBe(400);
    expect((await bad({ name: "x", rule: "r", places: [{ ...p, accountId: "other" }], notify: true })).status).toBe(404);

    const u = await call("POST", `/monitors/${monitor.id}`, { name: "Infra 2", places: [p] });
    expect(u.body.monitors[0]).toMatchObject({ name: "Infra 2", rule: "mis cosas" });
    expect(u.body.monitors[0].sources.map((x: { name: string }) => x.name)).toEqual(["#random"]);

    const r = await call("POST", `/monitors/${monitor.id}/remove`, {});
    expect(r.body.monitors).toEqual([]);
    expect((await call("POST", `/monitors/${monitor.id}/remove`, {})).status).toBe(404);
  });

  test("monitors and accounts of another space are invisible (404)", async () => {
    const a = (await mkSpace("A")).activeSpaceId;
    const { acc, monitor } = await setupMonitor();
    await mkSpace("B");
    expect((await call("POST", `/monitors/${monitor.id}`, { name: "x" })).status).toBe(404);
    expect((await call("POST", `/monitors/${monitor.id}/remove`, {})).status).toBe(404);
    expect((await call("GET", `/accounts/${acc.id}/places`)).status).toBe(404);
    expect((await call("POST", `/accounts/${acc.id}/remove`, {})).status).toBe(404);
    const place = { id: `${acc.id}:C1`, accountId: acc.id, name: "#infra", kind: "channel" };
    expect((await call("POST", "/monitors", { name: "x", rule: "r", places: [place], notify: true })).status).toBe(404);
    const sb = await getState();
    expect(sb.accounts).toEqual([]);
    expect(sb.monitors).toEqual([]);
    expect((await call("POST", "/space", { id: a })).body.monitors).toHaveLength(1);
  });
});

describe("message engine", () => {
  test("a cycle creates direct and monitor items with verdicts; the second dedupes; cursors persist", async () => {
    await mkSpace("A");
    const { acc, place, monitor } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola, ¿puedes revisar?")];
    conn.placeQueue[acc.id] = [
      msg(acc.id, "m2", "falla el deploy", place.id),
      msg(acc.id, "m3", "fyi nuevo release", place.id),
      msg(acc.id, "m4", "ya resuelto", place.id),
    ];
    await app.sync.tick();
    const items = Object.fromEntries(store.list("item").map((i) => [i.id, i]));
    const id = (m: string) => `msg-${acc.id}-${m}`;
    expect(Object.keys(items).sort()).toEqual(["m1", "m2", "m3", "m4"].map(id));
    expect(items[id("m1")]).toMatchObject({ origin: "direct", title: "Resumen: hola, ¿puedes revisar?", asksSomething: true, state: "open", verdict: null });
    expect(items[id("m2")]).toMatchObject({ origin: "monitor", verdict: "work", monitorId: monitor.id, state: "open", source: "Fake · #infra" });
    expect(items[id("m3")]).toMatchObject({ verdict: "info", state: "done" });
    expect(items[id("m4")]).toMatchObject({ verdict: "resolved", state: "done" });
    expect(items[id("m2")].message?.id).toBe("m2");

    const s = await getState();
    expect(s.queue.map((q) => q.item.id).sort()).toEqual([id("m1"), id("m2")]);
    expect(s.monitors[0].counts).toEqual({ work: 1, doubt: 0 });

    // Second cycle: same messages again (a flaky connector) → no duplicates, cursors were sent.
    conn.cursorsSeen = [];
    await app.sync.tick();
    expect(store.list("item")).toHaveLength(4);
    expect(conn.cursorsSeen.sort()).toEqual(["d1", "f3"]);
    expect(ai.calls.classify).toBe(1); // nothing new → no AI call
    expect(ai.calls.summarize).toBe(1);

    // Cursors survive a restart (new app over the same store).
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai });
    conn.cursorsSeen = [];
    await app.sync.tick();
    expect(conn.cursorsSeen.sort()).toEqual(["d1", "f3"]);
  });

  test("without AI: title is the first line and monitor verdict is doubt", async () => {
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai: null });
    await mkSpace("A");
    const { acc, place } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "\n  primera línea\nsegunda")];
    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "algo dudoso", place.id)];
    await app.sync.tick();
    const byId = (m: string) => store.get("item", `msg-${acc.id}-${m}`)!;
    expect(byId("m1")).toMatchObject({ title: "primera línea", asksSomething: false, origin: "direct" });
    expect(byId("m2")).toMatchObject({ verdict: "doubt", title: "algo dudoso", state: "open" });
  });

  test("an AI without key behaves like no AI", async () => {
    ai.ok = false;
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await app.sync.tick();
    expect(ai.calls.summarize).toBe(0);
    expect(store.get("item", `msg-${acc.id}-m1`)!.title).toBe("hola");
  });

  test("a failing account is isolated, shows its error and recovers", async () => {
    await mkSpace("A");
    const a = lastAccount((await connect("t1")).body);
    const b = lastAccount((await connect("t2")).body);
    conn.failFor.add(a.id);
    conn.directQueue[b.id] = [msg(b.id, "m1", "hola")];
    await app.sync.tick();
    let s = await getState();
    expect(s.accounts.find((x) => x.id === a.id)!.error).toBe("boom");
    expect(s.accounts.find((x) => x.id === b.id)!.error).toBeNull();
    expect(store.list("item")).toHaveLength(1);
    conn.failFor.clear();
    await app.sync.tick();
    s = await getState();
    expect(s.accounts.every((x) => !x.error)).toBe(true);
  });

  test("accounts of every space are polled, items stay in their own space", async () => {
    const a = (await mkSpace("A")).activeSpaceId;
    const acA = lastAccount((await connect("t1")).body);
    const b = (await mkSpace("B")).activeSpaceId;
    const acB = lastAccount((await connect("t2")).body);
    conn.directQueue[acA.id] = [msg(acA.id, "m1", "para A")];
    conn.directQueue[acB.id] = [msg(acB.id, "m1", "para B")];
    await app.sync.tick();
    const sb = await getState();
    expect(sb.queue.map((q) => q.item.title)).toEqual(["Resumen: para B"]);
    const sa = (await call("POST", "/space", { id: a })).body as AppState;
    expect(sa.queue.map((q) => q.item.title)).toEqual(["Resumen: para A"]);
    expect(store.list("item", b)).toHaveLength(1);
  });

  test("a connector that is not installed marks the account instead of crashing", async () => {
    const sp = await mkSpace("A");
    store.put("account", { id: "acc-x", spaceId: sp.activeSpaceId, kind: "ghost", name: "g" });
    await app.sync.tick();
    expect((await getState()).accounts[0].error).toBe("Conector no disponible");
  });

  test("demo mode never calls connectors or AI", async () => {
    await call("POST", "/demo", {});
    await app.sync.tick();
    expect(conn.calls).toEqual({ connect: 0, disconnect: 0, direct: 0, fetch: 0, send: 0 });
    expect(ai.calls).toEqual({ classify: 0, summarize: 0, draft: 0, prompt: 0 });
    expect((await call("POST", "/accounts", { kind: "fake", fields: { token: "x" } })).status).toBe(409);
    const item = store.list("item", "work")[0];
    expect((await call("POST", `/items/${item.id}/draft/generate`, {})).status).toBe(409);
  });

  test("scheduled passes honour the interval; forced ones run now", async () => {
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai, messageInterval: 60_000 });
    await mkSpace("A");
    await connect();
    await app.sync.tick(false);
    const first = conn.calls.direct;
    await app.sync.tick(false);
    expect(conn.calls.direct).toBe(first);
    await call("POST", "/agents/refresh", {});
    expect(conn.calls.direct).toBe(first + 1);
  });
});

describe("AI budget", () => {
  test("usage accumulates per month; reaching the limit stops AI calls", async () => {
    await mkSpace("A");
    expect((await call("POST", "/ai/key", { key: "sk-test", monthLimitUsd: 0.75 })).body.ai).toMatchObject({
      configured: true, monthLimitUsd: 0.75, monthCostUsd: 0, limitReached: false,
    });
    const { acc, place } = await setupMonitor();
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await app.sync.tick(); // classify: 0.5
    conn.directQueue[acc.id] = [msg(acc.id, "d1", "directo")];
    await app.sync.tick(); // summarize: 1.0 total, over the limit
    expect((await getState()).ai).toMatchObject({ monthCostUsd: 1, limitReached: true });
    expect(ai.calls).toMatchObject({ classify: 1, summarize: 1 });

    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "dos", place.id)];
    conn.directQueue[acc.id] = [msg(acc.id, "d2", "directo 2")];
    await app.sync.tick();
    expect(ai.calls).toMatchObject({ classify: 1, summarize: 1 });
    expect(store.get("item", `msg-${acc.id}-m2`)).toMatchObject({ verdict: "doubt", title: "dos" });
    expect(store.get("item", `msg-${acc.id}-d2`)!.title).toBe("directo 2");

    // User actions are blocked too.
    const it = `msg-${acc.id}-d2`;
    expect((await call("POST", `/items/${it}/draft/generate`, {})).status).toBe(409);
    expect((await call("POST", `/items/${it}/agent/prompt`, {})).status).toBe(409);
    // Raising the limit re-enables it.
    expect((await call("POST", "/ai/key", { monthLimitUsd: null })).body.ai).toMatchObject({ monthLimitUsd: null, limitReached: false });
    expect((await call("POST", `/items/${it}/draft/generate`, {})).status).toBe(200);
  });

  test("key route validates, saves and removes the key", async () => {
    expect((await call("POST", "/ai/key", {})).status).toBe(400);
    expect((await call("POST", "/ai/key", { monthLimitUsd: -1 })).status).toBe(400);
    expect((await call("POST", "/ai/key", { key: 5 })).status).toBe(400);
    expect((await call("POST", "/ai/key", { key: "sk-x" })).body.ai.configured).toBe(true);
    const r = await call("POST", "/ai/key", { key: "" });
    expect(r.body.ai.configured).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain("sk-x");
  });
});

describe("drafts and agent prompts", () => {
  async function withItem() {
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await app.sync.tick();
    return `msg-${acc.id}-m1`;
  }

  test("draft/generate stores the draft; agent/prompt returns a prompt", async () => {
    const id = await withItem();
    const d = await call("POST", `/items/${id}/draft/generate`, {});
    expect(d.body.draft).toBe("borrador");
    expect(store.get("item", id)!.draft).toBe("borrador");
    const p = await call("POST", `/items/${id}/agent/prompt`, {});
    expect(p.body).toEqual({ prompt: "haz esto" });
    expect((await call("POST", "/items/nope/draft/generate", {})).status).toBe(404);
  });

  test("not available without AI or for items without a message", async () => {
    const id = await withItem();
    ai.ok = false;
    expect((await call("POST", `/items/${id}/draft/generate`, {})).status).toBe(409);
    ai.ok = true;
    const sp = (await getState()).activeSpaceId;
    store.put("item", {
      id: "plain", spaceId: sp, origin: "agent", source: "T3", title: "t", excerpt: "", url: null, waitingSince: "2026-01-01T00:00:00Z",
      asksSomething: false, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null,
    });
    expect((await call("POST", "/items/plain/draft/generate", {})).status).toBe(400);
    expect((await call("POST", "/items/plain/agent/prompt", {})).status).toBe(200);
  });
});

describe("replies", () => {
  async function withItem() {
    const spaceId = (await mkSpace("A")).activeSpaceId;
    const { acc, place } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "x", place.id)];
    await app.sync.tick();
    return { spaceId, acc, id: `msg-${acc.id}-m1` };
  }

  test("no code path other than POST /items/:id/reply calls sendReply", async () => {
    const { id } = await withItem();
    // A full cycle plus every other route that touches items.
    await app.sync.tick();
    await call("POST", "/agents/refresh", {});
    await call("POST", `/items/${id}/draft/generate`, {});
    await call("POST", `/items/${id}/agent/prompt`, {});
    await call("POST", `/items/${id}`, { action: "draft", draft: "texto" });
    await call("POST", `/items/${id}`, { action: "done" });
    await call("POST", `/items/${id}`, { action: "reopen" });
    expect(conn.calls.send).toBe(0);
    expect(conn.sent).toEqual([]);

    const r = await call("POST", `/items/${id}/reply`, { text: "hecho" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "done" });
    expect(r.body.repliedAt).toBeTruthy();
    expect(conn.calls.send).toBe(1);
    expect(conn.sent).toEqual(["hecho"]);

    // Never twice, and the sync never sends on its own.
    expect((await call("POST", `/items/${id}/reply`, { text: "otra vez" })).status).toBe(409);
    await app.sync.tick();
    expect(conn.calls.send).toBe(1);
  });

  test("a failed send is not retried and leaves the item open", async () => {
    const { id } = await withItem();
    conn.failSend = true;
    const r = await call("POST", `/items/${id}/reply`, { text: "hola" });
    expect(r.status).toBe(502);
    expect(conn.calls.send).toBe(1);
    await app.sync.tick();
    expect(conn.calls.send).toBe(1);
    const it = store.get("item", id)!;
    expect(it.state).toBe("open");
    expect(it.repliedAt ?? null).toBeNull();
    conn.failSend = false;
    expect((await call("POST", `/items/${id}/reply`, { text: "hola" })).status).toBe(200); // the user clicked again
    expect(conn.calls.send).toBe(2);
  });

  test("validation and isolation", async () => {
    const { id, acc } = await withItem();
    expect((await call("POST", `/items/${id}/reply`, { text: "" })).status).toBe(400);
    expect((await call("POST", `/items/${id}/reply`, {})).status).toBe(400);
    const sp = (await getState()).activeSpaceId;
    store.put("item", {
      id: "plain", spaceId: sp, origin: "agent", source: "T3", title: "t", excerpt: "", url: null, waitingSince: "2026-01-01T00:00:00Z",
      asksSomething: false, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null,
    });
    expect((await call("POST", "/items/plain/reply", { text: "x" })).status).toBe(400);
    // Another space cannot reply, and a removed account cannot either.
    await mkSpace("B");
    expect((await call("POST", `/items/${id}/reply`, { text: "x" })).status).toBe(404);
    await call("POST", "/space", { id: sp });
    await call("POST", `/accounts/${acc.id}/remove`, {});
    expect((await call("POST", `/items/${id}/reply`, { text: "x" })).status).toBe(404);
    expect(conn.calls.send).toBe(0);
  });

  test("a connector without sendReply cannot reply", async () => {
    const { id } = await withItem();
    (conn as { sendReply?: unknown }).sendReply = undefined;
    expect((await call("POST", `/items/${id}/reply`, { text: "x" })).status).toBe(400);
  });
});
