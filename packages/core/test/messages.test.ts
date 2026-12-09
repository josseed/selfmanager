import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost, Classification, ConversationInput, ConversationVerdict } from "../src/ai/types";
import { createApp } from "../src/app";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { AiProviderView, AppState } from "../src/contract";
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
  threadFail = false;
  threadOut: Message[] | null = null;
  resolveText?: (a: Account, t: string) => Promise<string>;
  async thread(_a: Account, m: Message) {
    if (this.threadFail) throw new Error("hilo roto");
    return this.threadOut ?? [m];
  }
  sentAs: (string | null)[] = [];
  async sendReply(_a: Account, _m: Message, text: string, as?: { name: string }) {
    this.calls.send++;
    if (this.failSend) throw new Error("fallo al enviar");
    this.sent.push(text);
    this.sentAs.push(as?.name ?? null);
  }
}

class FakeAI implements AI {
  async findSessions(): Promise<never[]> {
    return [];
  }
  /** Wave 8: one verdict per conversation, by the same keyword rules the per-message classifier used. */
  async analyze(_p: string, _c: unknown, inputs: ConversationInput[]): Promise<ConversationVerdict[]> {
    this.calls.analyze++;
    if (this.fail) throw new Error(this.fail);
    return inputs.map((c) => {
      const last = [...c.messages].reverse().find((m) => !m.mine) ?? c.messages[c.messages.length - 1];
      return {
        id: c.id,
        status: last.text.includes("resuelto") ? "resuelto" : last.text.includes("fyi") ? "info" : "te_toca",
        title: `${c.monitor ? this.tag : "Resumen"}: ${last.text}`,
        why: "porque sí", who: last.author, asksSomething: true,
      };
    });
  }
  ok = true;
  fail: string | null = null;
  calls = { classify: 0, summarize: 0, draft: 0, prompt: 0, analyze: 0 };
  constructor(readonly tag = "ia") {}
  async ready() { return this.ok; }
  async classify(_m: unknown, messages: Message[]): Promise<Classification[]> {
    this.calls.classify++;
    if (this.fail) throw new Error(this.fail);
    return messages.map((m) => ({
      messageId: m.id,
      verdict: m.text.includes("resuelto") ? "resolved" : m.text.includes("fyi") ? "info" : "work",
      title: `${this.tag}: ${m.text}`,
      asksSomething: true,
    }));
  }
  async summarize(messages: Message[]) {
    this.calls.summarize++;
    if (this.fail) throw new Error(this.fail);
    return messages.map((m) => ({ messageId: m.id, title: `Resumen: ${m.text}`, asksSomething: true }));
  }
  voices: (string | null)[] = [];
  async draft(_i?: unknown, _t?: unknown, _m?: unknown, _a?: unknown, voice?: string | null) { this.calls.draft++; this.voices.push(voice ?? null); if (this.fail) throw new Error(this.fail); return `borrador ${this.tag}`; }
  async agentPrompt() { this.calls.prompt++; return `haz esto ${this.tag}`; }
  async brief() { return ""; }
  async digest() { return []; }
  async cluster() { return { topics: [] }; }
  async areas() { return { areas: [] }; }
}

const WORK = "/h/.claude-work";
const PERSONAL = "/h/.claude-personal";
const CODEX = "/h/.codex";
const choice = (provider: "claude" | "codex", account: string) => ({ provider, account });

/** Fake AiHost: one FakeAI per (provider, account); detection is a plain list. */
class FakeHost implements AiHost {
  ais = new Map<string, FakeAI>();
  loggedOut = new Set<string>();
  installed = { claude: true, codex: true };
  async providers(): Promise<AiProviderView[]> {
    const acc = (accounts: string[]) => accounts.map((a) => ({ account: a, label: a.split("-")[1] ?? "por defecto", loggedIn: !this.loggedOut.has(a) }));
    return [
      { provider: "claude", displayName: "Claude Code", installed: this.installed.claude, version: "2.1.330", accounts: acc([WORK, PERSONAL]) },
      { provider: "codex", displayName: "Codex", installed: this.installed.codex, version: "0.171.0", accounts: acc([CODEX]) },
    ];
  }
  get(account: string): FakeAI {
    let a = this.ais.get(account);
    if (!a) this.ais.set(account, (a = new FakeAI(account === WORK ? "IA" : account.split("/").pop())));
    return a;
  }
  forChoice(c: { provider: string; account: string }): AI { return this.get(c.account); }
}

const TOKEN = "tok";
let store: Store;
let conn: FakeConnector;
let host: FakeHost;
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
/** One scheduled pass plus the conversation worker (quiet time is 0 in these tests). */
const tick = async () => {
  await app.sync.tick();
  await app.conversations.drain();
};
const cid = (accountId: string, m: string) => `conv-${accountId}:t-${m}`;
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
  host = new FakeHost();
  ai = host.get(WORK);
  store.setSetting("ai.default", JSON.stringify(choice("claude", WORK)));
  app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0 } });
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
  test("a cycle creates one conversation item per conversation with verdicts; the second dedupes; cursors persist", async () => {
    await mkSpace("A");
    const { acc, place, monitor } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola, ¿puedes revisar?")];
    conn.placeQueue[acc.id] = [
      msg(acc.id, "m2", "falla el deploy", place.id),
      msg(acc.id, "m3", "fyi nuevo release", place.id),
      msg(acc.id, "m4", "ya resuelto", place.id),
    ];
    await tick();
    const items = Object.fromEntries(store.list("item").map((i) => [i.id, i]));
    const id = (m: string) => cid(acc.id, m);
    expect(Object.keys(items).sort()).toEqual(["m1", "m2", "m3", "m4"].map(id));
    expect(items[id("m1")]).toMatchObject({ origin: "direct", title: "Resumen: hola, ¿puedes revisar?", asksSomething: true, state: "open", verdict: null });
    expect(items[id("m2")]).toMatchObject({ origin: "monitor", verdict: "work", monitorId: monitor.id, state: "open", source: "Fake · #infra" });
    expect(items[id("m3")]).toMatchObject({ verdict: "info", state: "done" });
    expect(items[id("m4")]).toMatchObject({ verdict: "resolved", state: "done" });
    expect(items[id("m2")].message?.id).toBe("m2");
    expect(items[id("m2")].conversation).toMatchObject({ status: "te_toca", lastMessageId: "m2", messages: 1 });

    const s = await getState();
    expect(s.queue.map((q) => q.item.id).sort()).toEqual([id("m1"), id("m2")]);
    expect(s.monitors[0].counts).toEqual({ work: 1, waiting: 0, doubt: 0 });
    // What the AI closed by itself stays visible in the monitor's list and in "Se ordenó solo hoy".
    expect(s.monitors[0].messages.map((i) => i.id).sort()).toEqual(["m2", "m3", "m4"].map(id));
    expect(s.triage.autoClosedToday.map((i) => i.id).sort()).toEqual([id("m3"), id("m4")]);

    // Second cycle: same messages again (a flaky connector) → no duplicates, cursors were sent.
    conn.cursorsSeen = [];
    await tick();
    expect(store.list("item")).toHaveLength(4);
    expect(conn.cursorsSeen.sort()).toEqual(["d1", "f3"]);
    expect(ai.calls.analyze).toBe(1); // nothing new → no AI call (all four fit one batch)

    // Cursors survive a restart (new app over the same store).
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0 } });
    conn.cursorsSeen = [];
    await tick();
    expect(conn.cursorsSeen.sort()).toEqual(["d1", "f3"]);
    expect(ai.calls.analyze).toBe(1);
  });

  test("without AI: nothing is created, the conversations stay pending with an error", async () => {
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai: null, conversations: { quietMs: 0, tickMs: 0 } });
    await mkSpace("A");
    const { acc, place } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "\n  primera línea\nsegunda")];
    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "algo dudoso", place.id)];
    await tick();
    expect(store.list("item")).toHaveLength(0);
    const s = await getState();
    expect(s.triage.pending).toBe(2);
    expect(s.triage.error).toBeTruthy();
    // The cursor advanced: the pending work is kept by the engine, not by re-reading.
    expect(store.getSetting(`cursor.direct.${acc.id}`)).toBe(JSON.stringify("d1"));
  });

  test("an AI without key behaves like no AI", async () => {
    ai.ok = false;
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await tick();
    expect(ai.calls.analyze).toBe(0);
    expect(store.get("item", cid(acc.id, "m1"))).toBeNull();
    expect((await getState()).triage.pending).toBe(1);
  });

  test("a failing account is isolated, shows its error and recovers", async () => {
    await mkSpace("A");
    const a = lastAccount((await connect("t1")).body);
    const b = lastAccount((await connect("t2")).body);
    conn.failFor.add(a.id);
    conn.directQueue[b.id] = [msg(b.id, "m1", "hola")];
    await tick();
    let s = await getState();
    expect(s.accounts.find((x) => x.id === a.id)!.error).toBe("boom");
    expect(s.accounts.find((x) => x.id === b.id)!.error).toBeNull();
    expect(store.list("item")).toHaveLength(1);
    conn.failFor.clear();
    await tick();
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
    await tick();
    const sb = await getState();
    expect(sb.queue.map((q) => q.item.title)).toEqual(["Resumen: para B"]);
    const sa = (await call("POST", "/space", { id: a })).body as AppState;
    expect(sa.queue.map((q) => q.item.title)).toEqual(["Resumen: para A"]);
    expect(store.list("item", b)).toHaveLength(1);
  });

  test("a connector that is not installed marks the account instead of crashing", async () => {
    const sp = await mkSpace("A");
    store.put("account", { id: "acc-x", spaceId: sp.activeSpaceId, kind: "ghost", name: "g" });
    await tick();
    expect((await getState()).accounts[0].error).toBe("Conector no disponible");
  });

  test("demo mode never calls connectors or AI", async () => {
    await call("POST", "/demo", {});
    await tick();
    expect(conn.calls).toEqual({ connect: 0, disconnect: 0, direct: 0, fetch: 0, send: 0 });
    expect(ai.calls).toEqual({ classify: 0, summarize: 0, draft: 0, prompt: 0, analyze: 0 });
    expect((await getState()).ai).toMatchObject({ providers: [], effective: null, ready: false });
    expect((await call("POST", "/ai/choice", { scope: "app", choice: null })).status).toBe(409);
    expect((await call("POST", "/accounts", { kind: "fake", fields: { token: "x" } })).status).toBe(409);
    const item = store.list("item", "work")[0];
    expect((await call("POST", `/items/${item.id}/draft/generate`, {})).status).toBe(409);
  });

  test("scheduled passes honour the interval; forced ones run now", async () => {
    app = createApp({ store, token: TOKEN, adapter: idle, connectors: [conn], ai: host, messageInterval: 60_000 });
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

describe("AI choice per space", () => {
  const setChoice = (scope: string, c: unknown) => call("POST", "/ai/choice", { scope, choice: c });

  test("state reports providers, default, override and effective choice", async () => {
    store.deleteSettings("ai.default");
    await mkSpace("A");
    let ai0 = (await getState()).ai;
    expect(ai0).toMatchObject({ appDefault: null, spaceChoice: null, effective: null, ready: false, error: null });
    expect(ai0.providers.map((p) => p.provider)).toEqual(["claude", "codex"]);

    ai0 = (await setChoice("app", choice("claude", WORK))).body.ai;
    expect(ai0).toMatchObject({ appDefault: choice("claude", WORK), spaceChoice: null, effective: choice("claude", WORK), ready: true });
    ai0 = (await setChoice("space", choice("codex", CODEX))).body.ai;
    expect(ai0).toMatchObject({ appDefault: choice("claude", WORK), spaceChoice: choice("codex", CODEX), effective: choice("codex", CODEX) });
    ai0 = (await setChoice("space", null)).body.ai;
    expect(ai0).toMatchObject({ spaceChoice: null, effective: choice("claude", WORK) });
    ai0 = (await setChoice("app", null)).body.ai;
    expect(ai0).toMatchObject({ appDefault: null, effective: null, ready: false });
  });

  test("validates scope, provider and that the account is a detected folder", async () => {
    await mkSpace("A");
    expect((await call("POST", "/ai/choice", { choice: null })).status).toBe(400);
    expect((await setChoice("global", null)).status).toBe(400);
    expect((await call("POST", "/ai/choice", { scope: "app" })).status).toBe(400); // choice missing
    expect((await setChoice("app", "claude")).status).toBe(400);
    expect((await setChoice("app", { provider: "gpt", account: WORK })).status).toBe(400);
    expect((await setChoice("app", { provider: "claude", account: 5 })).status).toBe(400);
    expect((await setChoice("app", { provider: "claude", account: "/etc" })).status).toBe(400);
    expect((await setChoice("app", { provider: "claude", account: CODEX })).status).toBe(400); // folder of the other CLI
    expect((await setChoice("app", { provider: "codex", account: WORK })).status).toBe(400);
    expect((await setChoice("app", choice("claude", PERSONAL))).status).toBe(200);
  });

  test("a space override needs an active space", async () => {
    expect((await setChoice("space", choice("claude", WORK))).status).toBe(409);
  });

  test("each space uses its own effective choice (override or app default)", async () => {
    const a = (await mkSpace("A")).activeSpaceId;
    const accA = lastAccount((await connect("t1")).body);
    const b = (await mkSpace("B")).activeSpaceId;
    const accB = lastAccount((await connect("t2")).body);
    await setChoice("space", choice("claude", PERSONAL)); // B overrides; A follows the default (work)
    conn.directQueue[accA.id] = [msg(accA.id, "a1", "hola A")];
    conn.directQueue[accB.id] = [msg(accB.id, "b1", "hola B")];
    await tick();
    expect(host.get(WORK).calls.analyze).toBe(1);
    expect(host.get(PERSONAL).calls.analyze).toBe(1);
    expect(host.get(CODEX).calls.analyze).toBe(0);

    // Draft/prompt routes follow the item's space.
    const idB = `conv-${accB.id}:t-b1`;
    expect((await call("POST", `/items/${idB}/draft/generate`, {})).body.draft).toBe("borrador .claude-personal");
    await call("POST", "/space", { id: a });
    const idA = `conv-${accA.id}:t-a1`;
    expect((await call("POST", `/items/${idA}/draft/generate`, {})).body.draft).toBe("borrador IA");
    expect((await call("POST", `/items/${idB}/draft/generate`, {})).status).toBe(404); // other space
    expect(b).not.toBe(a);
  });

  test("an unusable choice (logged out, missing CLI) behaves like no AI and explains why", async () => {
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await tick();
    const id = `conv-${acc.id}:t-m1`;
    expect(store.get("item", id)).not.toBeNull();
    host.loggedOut.add(WORK);
    conn.directQueue[acc.id] = [msg(acc.id, "m2", "otra")];
    await tick();
    expect(ai.calls.analyze).toBe(1); // the second one waits: no usable AI
    expect(store.get("item", `conv-${acc.id}:t-m2`)).toBeNull();
    expect((await getState()).triage).toMatchObject({ pending: 1 });
    let s = (await getState()).ai;
    expect(s).toMatchObject({ effective: null, ready: false });
    expect(s.error).toContain(WORK);
    expect((await call("POST", `/items/${id}/draft/generate`, {})).status).toBe(409);

    host.loggedOut.clear();
    host.installed.claude = false;
    s = (await getState()).ai;
    expect(s).toMatchObject({ effective: null, ready: false });
    expect(s.error).toContain("no está instalado");
  });

  test("error = last failure of the effective choice, cleared on success", async () => {
    await mkSpace("A");
    const { acc, place } = await setupMonitor();
    ai.fail = "sesión vencida en /h/.claude-work";
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await tick();
    expect(store.get("item", `conv-${acc.id}:t-m1`)).toBeNull(); // stays pending, retried later
    expect((await getState()).triage).toMatchObject({ pending: 1, error: "sesión vencida en /h/.claude-work" });
    expect((await getState()).ai.error).toBe("sesión vencida en /h/.claude-work");
    // A failure of another choice does not show here.
    expect(((await setChoice("space", choice("claude", PERSONAL))).body as AppState).ai.error).toBeNull();
    await setChoice("space", null);
    expect((await getState()).ai.error).toBe("sesión vencida en /h/.claude-work");
    ai.fail = null;
    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "dos", place.id)];
    await tick();
    await app.conversations.drain({ force: true }); // the failed one is retried now (normally after the backoff)
    expect((await getState()).ai.error).toBeNull();
    expect((await getState()).triage).toMatchObject({ pending: 0, error: null });
    expect(store.get("item", `conv-${acc.id}:t-m1`)).not.toBeNull();
  });

  test("the old API-key route is gone", async () => {
    expect((await call("POST", "/ai/key", { key: "sk-x" })).status).toBe(404);
  });
});

describe("drafts and agent prompts", () => {
  async function withItem() {
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await tick();
    return `conv-${acc.id}:t-m1`;
  }

  test("draft/generate stores the draft; agent/prompt returns a prompt", async () => {
    const id = await withItem();
    const d = await call("POST", `/items/${id}/draft/generate`, {});
    expect(d.body.draft).toBe("borrador IA");
    expect(store.get("item", id)!.draft).toBe("borrador IA");
    const p = await call("POST", `/items/${id}/agent/prompt`, {});
    expect(p.body).toEqual({ prompt: "haz esto IA" });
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
    await tick();
    return { spaceId, acc, id: `conv-${acc.id}:t-m1` };
  }

  test("no code path other than POST /items/:id/reply calls sendReply", async () => {
    const { id } = await withItem();
    // A full cycle plus every other route that touches items.
    await tick();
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
    expect(r.body).toMatchObject({ state: "open" }); // a conversation item is not closed by the reply
    expect(r.body.repliedAt).toBeTruthy();
    expect(conn.calls.send).toBe(1);
    expect(conn.sent).toEqual(["hecho"]);

    // The sync never sends on its own.
    await tick();
    expect(conn.calls.send).toBe(1);
  });

  test("conversation item: several replies allowed, not done, re-analysis forced with the sent message, no extra item", async () => {
    const { id } = await withItem();
    const before = store.list("item").length;
    (conn as { sendReply: unknown }).sendReply = async (_a: Account, m: Message, text: string) => {
      conn.calls.send++;
      conn.sent.push(text);
      return { ...m, id: `${m.id}-sent${conn.calls.send}`, author: "Yo", text, at: new Date().toISOString() };
    };
    const seenBatches: string[][] = [];
    const orig = ai.analyze.bind(ai);
    ai.analyze = async (p: string, c: unknown, inputs: ConversationInput[]) => (seenBatches.push(inputs.flatMap((i) => i.messages.map((x) => x.text))), orig(p, c, inputs));
    const r1 = await call("POST", `/items/${id}/reply`, { text: "uno" });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ state: "open", draft: null });
    expect((await call("POST", `/items/${id}/reply`, { text: "dos" })).status).toBe(200);
    await app.conversations.drain();
    expect(conn.sent).toEqual(["uno", "dos"]);
    expect(seenBatches.flat()).toContain("dos");
    expect(store.get("item", id)!.conversation!.analyzedAt).toBeTruthy();
    expect(store.list("item").filter((i) => i.origin === "outgoing")).toHaveLength(0);
    expect(store.list("item").length).toBe(before);
  });

  test("a reply to a non-conversation item still marks it done and allows only one", async () => {
    const { id } = await withItem();
    const it = store.get("item", id)!;
    store.put("item", { ...it, id: "legacy", conversation: undefined });
    expect((await call("POST", "/items/legacy/reply", { text: "hecho" })).body).toMatchObject({ state: "done" });
    expect((await call("POST", "/items/legacy/reply", { text: "otra" })).status).toBe(409);
  });

  test("quitar y volver a conectar la misma cuenta conserva su id, sus ítems y los canales del monitor", async () => {
    await mkSpace("A");
    const { acc, place, monitor } = await setupMonitor("t1");
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hola")];
    await tick();
    const before = store.list("item").filter((i) => i.message?.accountId === acc.id).map((i) => i.id).sort();
    expect(before.length).toBeGreaterThan(0);
    await call("POST", `/accounts/${acc.id}/remove`, {});
    expect(store.get("account", acc.id)).toBeNull();
    expect(store.get("monitor", monitor.id)!.placeIds).toEqual([]);
    const s = await connect("t1");
    expect(lastAccount(s.body).id).toBe(acc.id);
    expect(store.list("account")).toHaveLength(1);
    expect(store.get("monitor", monitor.id)!.placeIds).toEqual([place.id]);
    expect(store.get("place", place.id)).toBeTruthy();
    expect(store.list("item").filter((i) => i.message?.accountId === acc.id).map((i) => i.id).sort()).toEqual(before);
    // Connecting the same account again while it is connected doesn't duplicate it either.
    expect(lastAccount((await connect("t1")).body).id).toBe(acc.id);
    expect(store.list("account")).toHaveLength(1);
  });

  test("reply as the space's agent identity: passes it to the connector; 400 without one or with a bad `as`", async () => {
    const { id, spaceId: sp, acc } = await withItem();
    (conn as unknown as { myName: unknown }).myName = async () => "José Pérez";
    await call("GET", "/state");
    await new Promise((r) => setTimeout(r, 5));
    expect(store.get("account", acc.id)!.meName).toBe("José Pérez");
    expect((await call("GET", "/state")).body.spaces.find((s: { id: string }) => s.id === sp).ownerName).toBe("José");
    expect((await call("POST", `/items/${id}/reply`, { text: "x", as: "agent" })).status).toBe(400);
    expect((await call("POST", `/items/${id}/reply`, { text: "x", as: "bot" })).status).toBe(400);
    expect((await call("POST", `/items/${id}/draft/generate`, { as: "agent" })).status).toBe(400);
    expect(conn.calls.send).toBe(0);
    expect((await call("POST", `/spaces/${sp}`, { agent: { name: "Nani", avatarUrl: "http://no" } })).status).toBe(400);
    const st = await call("POST", `/spaces/${sp}`, { agent: { name: " Nani ", avatarUrl: "https://x.test/a.png", byDefault: true } });
    expect(st.status).toBe(200);
    expect(st.body.spaces.find((s: { id: string }) => s.id === sp).agent).toEqual({ name: "Nani", avatarUrl: "https://x.test/a.png", signature: null, byDefault: true });
    expect((await call("POST", `/items/${id}/reply`, { text: "uno", as: "agent" })).status).toBe(200);
    expect((await call("POST", `/items/${id}/reply`, { text: "dos" })).status).toBe(200);
    expect(conn.sentAs).toEqual(["Nani", null]);
    const d = await call("POST", `/items/${id}/draft/generate`, { as: "agent" });
    expect(d.status).toBe(200);
    expect(ai.voices.at(-1)).toBe("Nani");
    expect((await call("POST", `/spaces/${sp}`, { agent: null })).body.spaces.find((s: { id: string }) => s.id === sp).agent).toBeNull();
  });

  test("two sends at the same time: the second is a 409", async () => {
    const { id } = await withItem();
    let release!: () => void;
    (conn as { sendReply: unknown }).sendReply = () => new Promise<void>((r) => { release = r; conn.calls.send++; });
    const first = call("POST", `/items/${id}/reply`, { text: "uno" });
    await new Promise((r) => setTimeout(r, 5));
    expect((await call("POST", `/items/${id}/reply`, { text: "dos" })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect(conn.calls.send).toBe(1);
  });

  test("a failed send is not retried and leaves the item open", async () => {
    const { id } = await withItem();
    conn.failSend = true;
    const r = await call("POST", `/items/${id}/reply`, { text: "hola" });
    expect(r.status).toBe(502);
    expect(conn.calls.send).toBe(1);
    await tick();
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

describe("thread route and Slack-like text", () => {
  async function withItem() {
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [{ ...msg(acc.id, "m1", "hola"), where: "DM" }];
    await tick();
    return { acc, id: `conv-${acc.id}:t-m1` };
  }

  test("returns the connector thread with focusId; appends the item's message if missing", async () => {
    const { acc, id } = await withItem();
    conn.threadOut = [msg(acc.id, "m0", "antes")];
    const r = await call("GET", `/items/${id}/thread`);
    expect(r.status).toBe(200);
    expect(r.body.focusId).toBe("m1");
    expect(r.body.messages.map((m: Message) => m.id)).toEqual(["m0", "m1"]);
    conn.threadOut = [msg(acc.id, "m1", "hola"), msg(acc.id, "m2", "después")];
    const r2 = await call("GET", `/items/${id}/thread`);
    expect(r2.body.messages.map((m: Message) => m.id)).toEqual(["m1", "m2"]);
  });

  test("a conversation item shows its analysed conversation, not the channel around it", async () => {
    const { acc, id } = await withItem();
    conn.threadOut = [msg(acc.id, "x1", "otro tema"), msg(acc.id, "m1", "hola"), msg(acc.id, "x2", "otro tema más")];
    const refs: unknown[] = [];
    (conn as { conversation?: unknown }).conversation = async (_a: unknown, ref: unknown) => { refs.push(ref); return [msg(acc.id, "m1", "hola")]; };
    const r = await call("GET", `/items/${id}/thread`);
    expect(r.body.messages.map((m: Message) => m.id)).toEqual(["m1"]);
    expect(refs).toHaveLength(1);
    (conn as { conversation?: unknown }).conversation = undefined;
  });

  test("404 unknown or in another space, 502 on connector error", async () => {
    const { id } = await withItem();
    conn.threadFail = true;
    const bad = await call("GET", `/items/${id}/thread`);
    expect(bad.status).toBe(502);
    expect(bad.body.error).toBe("hilo roto");
    expect((await call("GET", "/items/nope/thread")).status).toBe(404);
    await mkSpace("B");
    expect((await call("GET", `/items/${id}/thread`)).status).toBe(404);
  });

  test("item.source uses message.where", async () => {
    const { id } = await withItem();
    expect(store.get("item", id)!.source).toBe("Fake · DM");
  });

  test("migration fills labels of unlabeled tokens once, idempotently", async () => {
    await mkSpace("A");
    const { acc } = await setupMonitor();
    conn.directQueue[acc.id] = [msg(acc.id, "m1", "hey <@U9> mira"), msg(acc.id, "m2", "ya <@U1|Ana> *ok*")];
    await tick();
    const id = `conv-${acc.id}:t-m1`;
    expect(store.get("item", id)!.message!.text).toContain("<@U9>");
    let n = 0;
    conn.resolveText = async (_a, t) => (n++, t.replace("<@U9>", "<@U9|Ana>"));
    await tick();
    const it = store.get("item", id)!;
    expect(it.message!.text).toBe("hey <@U9|Ana> mira");
    expect(it.excerpt).toBe("hey @Ana mira");
    expect(it.title).not.toContain("<");
    const calls = n;
    await tick();
    expect(n).toBe(calls); // labeled items are not touched again
    expect(store.get("item", id)!.message!.text).toBe("hey <@U9|Ana> mira");
    expect(store.get("item", `conv-${acc.id}:t-m2`)!.message!.text).toBe("ya <@U1|Ana> *ok*");
  });
});
