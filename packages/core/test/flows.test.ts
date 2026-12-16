// Wave 12: monitor flows — a "te toca" opens a T3 session with the user's prompt and, when it
// ends, a draft is written. Delivery requires opt-in.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost, ConversationInput, ConversationVerdict } from "../src/ai/types";
import { createApp } from "../src/app";
import { MessageGoneError, type Cursor, type MessageConnector } from "../src/connectors/types";
import type { AiProviderView, AppState } from "../src/contract";
import { FLOW_FOOTER, renderFlowPrompt } from "../src/flows";
import type { Account, AgentSession, AgentStatus, Item, Message, Place } from "../src/model";
import { Store } from "../src/store";

class FakeT3 implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  projects = [
    { id: "p1", adapter: "t3", name: "alpha", path: "/a" },
    { id: "p2", adapter: "t3", name: "beta", path: "/b" },
  ];
  threads: Record<string, { status: AgentStatus; lastReply: string | null }> = {};
  starts: { projectId: string; prompt: string; title: string }[] = [];
  failStart = false;
  async detect() { return { installed: true, running: true }; }
  async listProjects() { return this.projects; }
  async listSessions() { return []; }
  async start(projectId: string, prompt: string, title: string): Promise<AgentSession> {
    if (this.failStart) throw new Error("t3 caído");
    this.starts.push({ projectId, prompt, title });
    const id = `th${this.starts.length}`;
    this.threads[id] = { status: "working", lastReply: null };
    return { id, adapter: "t3", projectId, title, status: "working", lastMessage: "", updatedAt: new Date().toISOString(), url: `t3://${id}` };
  }
  async send(id: string) { this.threads[id] = { status: "working", lastReply: null }; }
  async get(id: string) { return { ...this.threads[id], url: `t3://${id}` }; }
}

let seq = 0;
const msg = (accountId: string, id: string, text: string, placeId: string | null, extra: Partial<Message> = {}): Message => ({
  id, accountId, placeId, author: "Ana", text, at: new Date(Date.now() + seq++).toISOString(), url: `https://x/${id}`, threadKey: `t-${id}`, ...extra,
});

class FakeConnector implements MessageConnector {
  info = { kind: "fake", displayName: "Fake", auth: "token" as const, fields: [{ key: "token", label: "Token", secret: true, scope: "account" as const }], sendsAs: "you" as const };
  sent: string[] = [];
  placeQueue: Record<string, Message[]> = {};
  threadOut: Record<string, Message[]> = {};
  gone = new Set<string>();
  async connect(): Promise<Account> { return { id: "x", spaceId: "x", kind: "x", name: "ws", me: "U1" }; }
  async disconnect() {}
  async listPlaces(account: Account): Promise<Place[]> {
    return [{ id: `${account.id}:C1`, accountId: account.id, name: "#infra", kind: "channel" }];
  }
  async fetchNew(account: Account, _p: Place[], _c: Cursor) {
    const messages = this.placeQueue[account.id] ?? [];
    return { messages, cursor: { value: `f${messages.length}` } };
  }
  async directToMe() { return { messages: [], cursor: { value: "d" } }; }
  async thread(_a: Account, m: Message) {
    if (this.gone.has(m.threadKey)) throw new MessageGoneError("borrado");
    return this.threadOut[m.threadKey] ?? [m];
  }
  async sendReply(_a: Account, _m: Message, text: string) { this.sent.push(text); }
}

class FakeAI implements AI {
  ok = true;
  failDraft = false;
  drafts = 0;
  lastAgent: unknown = null;
  async ready() { return this.ok; }
  async analyze(_p: string, _c: unknown, inputs: ConversationInput[]): Promise<ConversationVerdict[]> {
    return inputs.map((c) => {
      const last = [...c.messages].reverse().find((m) => !m.mine) ?? c.messages[c.messages.length - 1];
      return { id: c.id, status: last.text.includes("fyi") ? "info" : "te_toca", title: `IA: ${last.text}`, why: "x", who: last.author, asksSomething: true };
    });
  }
  async draft(_i: Item, _t: Message[], _me: string, agent?: unknown) {
    this.drafts++;
    this.lastAgent = agent;
    if (this.failDraft) throw new Error("ia caída");
    return "borrador desde T3";
  }
  async classify() { return []; }
  async summarize() { return []; }
  async agentPrompt() { return ""; }
  async brief() { return ""; }
  async digest() { return []; }
  async cluster() { return { topics: [] }; }
  async areas() { return { areas: [] }; }
  async findSessions() { return []; }
}

const WORK = "/h/.claude-work";
class FakeHost implements AiHost {
  ai = new FakeAI();
  async providers(): Promise<AiProviderView[]> {
    return [{ provider: "claude", displayName: "Claude Code", installed: true, version: "2", accounts: [{ account: WORK, label: "work", loggedIn: true }] }];
  }
  forChoice(): AI { return this.ai; }
}

const TOKEN = "tok";
let dataDir: string;
let store: Store;
let t3: FakeT3;
let conn: FakeConnector;
let host: FakeHost;
let app: ReturnType<typeof createApp>;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const getState = async () => (await call("GET", "/state")).body as AppState;
/** A sync pass, the conversation worker and a flow pass. */
const tick = async () => {
  await app.sync.tick();
  await app.conversations.drain();
  await app.flows.step();
};

const TEMPLATE = "Investiga y propone respuesta para {{personas}} ({{monitor}}).\n\n{{conversacion}}";

async function setup(flow: { enabled: boolean; callbacks?: boolean; autoSend?: boolean; projectId?: string; template?: string } | null = { enabled: true }) {
  const space = (await call("POST", "/spaces", { name: "A", letter: "A", color: "#123456" })).body.activeSpaceId as string;
  await app.sync.tick(); // projects
  await call("POST", "/agents/projects/p1", { assign: true });
  const s = await call("POST", "/accounts", { kind: "fake", fields: { token: "t" } });
  const acc = s.body.accounts[0] as Account;
  const place = ((await call("GET", `/accounts/${acc.id}/places`)).body as Place[])[0];
  const body = { name: "Infra", rule: "caídas", places: [place], notify: false, ...(flow ? { flow: { projectId: "p1", template: TEMPLATE, ...flow } } : {}) };
  const r = await call("POST", "/monitors", body);
  expect(r.status).toBe(200);
  const monitor = (r.body as AppState).monitors[0];
  return { space, acc, place, monitor };
}

const monitorItems = () => store.list("item").filter((i) => i.monitorId);
const only = () => {
  const list = monitorItems();
  expect(list).toHaveLength(1);
  return list[0];
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "sm-flow-"));
  store = new Store(dataDir);
  t3 = new FakeT3();
  conn = new FakeConnector();
  host = new FakeHost();
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: WORK }));
  app = createApp({ dataDir, store, token: TOKEN, adapter: t3, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0 } });
});

describe("renderFlowPrompt", () => {
  const monitor = { name: "Infra", rule: "caídas" };
  const item = { title: "Ana pide algo", source: "Slack · #infra", url: "https://x/1", conversation: { who: "Ana" }, message: null };
  const m = { id: "1", accountId: "a", placeId: null, author: "Ana", text: "<@U1|Juan> se cayó", at: "2026-01-01T10:00:00Z", url: "u", threadKey: "t" };

  test("fills variables, keeps unknown ones, always adds the footer", () => {
    const out = renderFlowPrompt("{{monitor}} · {{personas}} · {{nada}}\n{{conversacion}}", { monitor, item, messages: [m] });
    expect(out.startsWith("Infra · Ana · {{nada}}\n<<<")).toBe(true);
    expect(out).toContain("@Juan se cayó");
    expect(out.endsWith(FLOW_FOOTER)).toBe(true);
  });

  test("without {{conversacion}} the conversation goes at the end", () => {
    const out = renderFlowPrompt("Revisa esto", { monitor, item, messages: [m] });
    expect(out.indexOf("Revisa esto")).toBeLessThan(out.indexOf("<<<"));
    expect(out.indexOf(">>>")).toBeLessThan(out.indexOf(FLOW_FOOTER));
  });
});

describe("monitor flow", () => {
  test("te toca → one T3 session with the prompt; when it ends → draft; never sends", async () => {
    const { acc, place } = await setup();
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "se cayó el deploy", place.id)];
    await tick();
    expect(t3.starts).toHaveLength(1);
    expect(t3.starts[0].projectId).toBe("p1");
    expect(t3.starts[0].title).toBe("Infra: IA: se cayó el deploy");
    expect(t3.starts[0].prompt).toContain("Investiga y propone respuesta para Ana (Infra).");
    expect(t3.starts[0].prompt).toContain("se cayó el deploy");
    expect(t3.starts[0].prompt).toContain(FLOW_FOOTER);
    let it = only();
    expect(it.agentRun).toMatchObject({ sessionId: "th1", status: "working", flow: { draft: "pending" } });

    await tick();
    expect(t3.starts).toHaveLength(1); // never twice

    t3.threads.th1 = { status: "done", lastReply: "Era el certificado; propongo: «ya está arreglado»" };
    await tick();
    it = only();
    expect(it.agentRun?.status).toBe("done");
    expect(it.agentRun?.flow?.draft).toBe("done");
    expect(it.draft).toBe("borrador desde T3");
    expect(host.ai.lastAgent).toMatchObject({ status: "done" });
    expect((await getState()).notices.some((n) => n.title === "Infra · Borrador listo")).toBe(true);
    expect(store.get("usageEvent", "flowRun:th1")).toMatchObject({ operation: "flowRun", ok: true });

    await tick();
    expect(host.ai.drafts).toBe(1);
    expect(conn.sent).toEqual([]);
  });

  test("info conversations and disabled flows open nothing", async () => {
    const { acc, place, monitor } = await setup();
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "fyi: mantención el lunes", place.id)];
    await tick();
    expect(t3.starts).toHaveLength(0);

    await call("POST", `/monitors/${monitor.id}`, { flow: { enabled: false, projectId: "p1", template: TEMPLATE } });
    conn.placeQueue[acc.id] = [msg(acc.id, "m2", "se cayó", place.id)];
    await tick();
    expect(t3.starts).toHaveLength(0);
  });

  test("what waited on you before switching it on is left alone; new ones go", async () => {
    const { acc, place, monitor } = await setup(null);
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "viejo", place.id)];
    await tick();
    expect(monitorItems()).toHaveLength(1);
    await Bun.sleep(5);
    const r = await call("POST", `/monitors/${monitor.id}`, { flow: { enabled: true, projectId: "p1", template: TEMPLATE } });
    expect(r.body.monitors[0].flow).toMatchObject({ enabled: true, projectId: "p1" });
    await tick();
    expect(t3.starts).toHaveLength(0);

    await Bun.sleep(5);
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "viejo", place.id), msg(acc.id, "m2", "nuevo", place.id)];
    await tick();
    expect(t3.starts).toHaveLength(1);
    expect(t3.starts[0].prompt).toContain("nuevo");
  });

  test("turning te toca again after you closed it opens a new session", async () => {
    const { acc, place } = await setup();
    const m1 = msg(acc.id, "m1", "ayuda", place.id);
    conn.placeQueue[acc.id] = [m1];
    await tick();
    t3.threads.th1 = { status: "done", lastReply: "ok" };
    await tick();
    const id = only().id;
    await call("POST", `/items/${id}`, { action: "done" });
    conn.threadOut[m1.threadKey] = [m1, msg(acc.id, "m3", "otra cosa", place.id, { threadKey: m1.threadKey })];
    conn.placeQueue[acc.id] = [m1, msg(acc.id, "m3", "otra cosa", place.id, { threadKey: m1.threadKey })];
    await tick();
    expect(t3.starts).toHaveLength(2);
  });

  test("a draft of yours is kept; T3 asking waits; T3 failing writes nothing", async () => {
    const { acc, place } = await setup();
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await tick();
    const id = only().id;
    await call("POST", `/items/${id}`, { action: "draft", draft: "lo mío" });

    t3.threads.th1 = { status: "waiting", lastReply: "¿qué entorno?" };
    await tick();
    expect(only().agentRun?.flow?.draft).toBe("pending");

    await call("POST", `/items/${id}/agent/reply`, { text: "prod" });
    t3.threads.th1 = { status: "done", lastReply: "listo" };
    await tick();
    expect(only().draft).toBe("lo mío");
    expect(only().agentRun?.flow).toMatchObject({ draft: "skipped", note: "Ya tenías un borrador" });
    expect(host.ai.drafts).toBe(0);
  });

  test("T3 fails → skipped; AI fails → failed with a notice", async () => {
    const { acc, place } = await setup();
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await tick();
    t3.threads.th1 = { status: "failed", lastReply: null };
    await tick();
    expect(only().agentRun?.flow?.draft).toBe("skipped");
    expect(store.get("usageEvent", "flowRun:th1")?.ok).toBe(false);
  });

  test("AI failing leaves no draft and tells you", async () => {
    const { acc, place } = await setup();
    host.ai.failDraft = true;
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await tick();
    t3.threads.th1 = { status: "done", lastReply: "x" };
    await tick();
    expect(only().agentRun?.flow?.draft).toBe("failed");
    expect(only().draft).toBeNull();
    expect((await getState()).notices.some((n) => n.body.includes("falló la IA"))).toBe(true);
  });

  test("T3 down → error on the item, not retried alone; Reintentar opens it", async () => {
    const { acc, place } = await setup();
    t3.failStart = true;
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id)];
    await tick();
    expect(only().flowError?.error).toBe("No se pudo abrir la sesión en T3");
    t3.failStart = false;
    await tick();
    expect(t3.starts).toHaveLength(0);
    const r = await call("POST", `/items/${only().id}/flow/retry`, {});
    expect(r.status).toBe(200);
    expect(t3.starts).toHaveLength(1);
    expect(only().flowError).toBeNull();
    expect((await call("POST", `/items/${only().id}/flow/retry`, {})).status).toBe(409);
  });

  test("at most 2 working per space and a daily cap per monitor", async () => {
    const { acc, place, monitor } = await setup();
    conn.placeQueue[acc.id] = ["a", "b", "c"].map((x) => msg(acc.id, x, `pide ${x}`, place.id));
    await tick();
    expect(t3.starts).toHaveLength(2);
    t3.threads.th1 = { status: "done", lastReply: "x" };
    await tick();
    expect(t3.starts).toHaveLength(3);
    expect((await getState()).monitors[0].flowToday).toBe(3);

    t3.threads.th2 = { status: "done", lastReply: "x" };
    t3.threads.th3 = { status: "done", lastReply: "x" };
    await tick();
    const d = new Date();
    store.setSetting(`flow.count.${monitor.id}`, `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}|20`);
    conn.placeQueue[acc.id] = [...conn.placeQueue[acc.id], msg(acc.id, "d", "pide d", place.id)];
    await tick();
    expect(t3.starts).toHaveLength(3);
    const capped = monitorItems().find((i) => i.flowError)!;
    expect(capped.flowError?.error).toContain("Tope de 20");
    await call("POST", `/items/${capped.id}/flow/retry`, {});
    expect(t3.starts).toHaveLength(4); // retry skips the cap once
  });

  test("validation: the project must be of the space; preview fills the prompt and sends nothing", async () => {
    const { monitor, acc, place } = await setup();
    const bad = (flow: unknown) => call("POST", `/monitors/${monitor.id}`, { flow });
    expect((await bad({ enabled: true, projectId: "p2", template: "x" })).status).toBe(400); // not assigned
    expect((await bad({ enabled: true, projectId: "p1", template: "" })).status).toBe(400);
    expect((await bad({ enabled: "si", projectId: "p1", template: "x" })).status).toBe(400);
    expect((await bad({ enabled: true, projectId: "p1", template: "x".repeat(20_001) })).status).toBe(400);
    expect((await bad(null)).body.monitors[0].flow).toBeNull();

    const ex = await call("POST", "/monitors/flow/preview", { template: "Hola {{personas}}", name: "Nuevo" });
    expect(ex.body.sample).toBeNull();
    expect(ex.body.prompt).toContain("Hola Ana");

    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "real", place.id)];
    await tick();
    const pv = await call("POST", "/monitors/flow/preview", { template: "{{titulo}}", monitorId: monitor.id });
    expect(pv.body).toMatchObject({ sample: "IA: real" });
    expect(pv.body.prompt.startsWith("IA: real\n\n<<<")).toBe(true);
    expect(t3.starts).toHaveLength(0); // flow removed above
    expect((await call("POST", "/monitors/flow/preview", { template: "x", monitorId: "nope" })).status).toBe(404);
  });

  test("the state carries the editor defaults and flow issues", async () => {
    const { monitor } = await setup();
    let s = await getState();
    expect(s.flow.defaultTemplate).toContain("{{conversacion}}");
    expect(s.flow.variables.map((v) => v.key)).toContain("personas");
    expect(s.monitors[0].flowIssue).toBeNull();
    await call("POST", "/agents/projects/p1", { assign: false });
    s = await getState();
    expect(s.monitors[0].flowIssue).toContain("ya no está");
    expect(monitor.id).toBeTruthy();
  });

  test("Lanzar flujo: a te toca from before the flow opens T3 on demand, once", async () => {
    const { acc, place, monitor } = await setup(null);
    const past = { at: new Date(Date.now() - 60_000).toISOString() };
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "viejo", place.id, past)];
    await tick();
    const id = only().id;
    expect((await call("POST", `/items/${id}/flow/launch`, {})).status).toBe(409); // no flow yet
    await Bun.sleep(5);
    await call("POST", `/monitors/${monitor.id}`, { flow: { enabled: true, projectId: "p1", template: TEMPLATE } });
    await tick();
    expect(t3.starts).toHaveLength(0);

    const r = await call("POST", `/items/${id}/flow/launch`, {});
    expect(r.status).toBe(200);
    expect(t3.starts).toHaveLength(1);
    expect(t3.starts[0].prompt).toContain("viejo");
    expect(r.body).toMatchObject({ flowQueued: null, agentRun: { status: "working", flow: { draft: "pending" } } });
    expect((await call("POST", `/items/${id}/flow/launch`, {})).status).toBe(409); // already taken
    await tick();
    expect(t3.starts).toHaveLength(1);
  });

  test("Lanzar flujo waits for a free slot and survives the daily cap", async () => {
    const { acc, place, monitor } = await setup(null);
    const ago = (n: number) => ({ at: new Date(Date.now() - n * 1000).toISOString() });
    conn.placeQueue[acc.id] = [msg(acc.id, "a", "uno", place.id, ago(30)), msg(acc.id, "b", "dos", place.id, ago(20)), msg(acc.id, "c", "tres", place.id, ago(10))];
    await tick();
    await Bun.sleep(5);
    await call("POST", `/monitors/${monitor.id}`, { flow: { enabled: true, projectId: "p1", template: TEMPLATE } });
    store.setSetting(`flow.count.${monitor.id}`, `${new Date().toISOString().slice(0, 10)}|99`);
    const ids = monitorItems().map((i) => i.id);
    for (const id of ids) expect((await call("POST", `/items/${id}/flow/launch`, {})).status).toBe(200);
    expect(t3.starts).toHaveLength(2); // two at a time
    const queued = monitorItems().find((i) => i.flowQueued)!;
    expect(queued.flowFor).toBeFalsy();
    t3.threads.th1 = { status: "done", lastReply: "ok" };
    await tick();
    expect(t3.starts).toHaveLength(3);
    expect(store.get("item", queued.id)).toMatchObject({ flowQueued: null, flowError: null });
  });

  test("a message deleted at the source closes its conversation (thread view and flow)", async () => {
    const { acc, place, monitor } = await setup(null);
    const m1 = msg(acc.id, "m1", "borrado luego", place.id);
    conn.placeQueue[acc.id] = [m1];
    await tick();
    const id = only().id;
    conn.gone.add(m1.threadKey);
    const r = await call("GET", `/items/${id}/thread`);
    expect(r.status).toBe(200);
    expect(r.body.gone).toBe("El mensaje fue borrado en Fake.");
    expect(r.body.messages.map((m: Message) => m.id)).toEqual(["m1"]);
    expect(store.get("item", id)).toMatchObject({ state: "done", conversation: { status: "resuelto", autoClosed: { reason: "El mensaje fue borrado en Fake." } } });
    expect((await getState()).triage.autoClosedToday.map((i) => i.id)).toContain(id);

    // A flow never opens T3 for a deleted one.
    const m2 = msg(acc.id, "m2", "también borrado", place.id);
    conn.placeQueue[acc.id] = [m2];
    await tick();
    const id2 = monitorItems().find((i) => i.id !== id)!.id;
    await Bun.sleep(5);
    await call("POST", `/monitors/${monitor.id}`, { flow: { enabled: true, projectId: "p1", template: TEMPLATE } });
    conn.gone.add(m2.threadKey);
    const l = await call("POST", `/items/${id2}/flow/launch`, {});
    expect(l.body.state).toBe("done");
    expect(t3.starts).toHaveLength(0);
    expect((await getState()).monitors[0].flowToday).toBe(0);
  });

  test("the refresh pass closes conversations whose message was deleted and keeps going", async () => {
    const { acc, place } = await setup(null);
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "uno", place.id), msg(acc.id, "m2", "dos", place.id)];
    await tick();
    const [a, b] = monitorItems().sort((x, y) => x.id.localeCompare(y.id));
    const reads: string[] = [];
    const withConv = Object.assign(Object.create(conn) as MessageConnector, {
      async conversation(_acc: Account, ref: { key: string }) {
        reads.push(ref.key);
        if (ref.key === a.conversation!.ref.key) throw new MessageGoneError("borrado");
        return [b.message!];
      },
    });
    await app.conversations.refresh(store.get("account", acc.id)!, withConv);
    expect(reads).toHaveLength(2);
    expect(store.get("item", a.id)?.state).toBe("done");
    expect(store.get("item", b.id)?.state).toBe("open");
  });
});

describe("T3 delivery and callbacks", () => {
  async function start(callbacks = true, autoSend = true) {
    const { acc, place } = await setup({ enabled: true, autoSend, callbacks });
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "consulta", place.id)];
    await tick();
    if (!callbacks) t3.threads.th1 = { status: "done", lastReply: "listo" };
  }

  test("manual task uses the existing draft and reply pipeline once", async () => {
    const { acc, place } = await setup(null);
    conn.placeQueue[acc.id] = [msg(acc.id, "m1", "consulta", place.id)];
    await tick();
    const r = await call("POST", `/items/${only().id}/agent`, { projectId: "p1", prompt: "investiga", autoSend: true });
    expect(r.status).toBe(200);
    t3.threads.th1 = { status: "done", lastReply: "listo" };
    await tick();
    await tick();
    expect(conn.sent).toEqual(["borrador desde T3"]);
    expect(only().agentRun?.flow?.delivery).toBe("sent");
    expect(only().draft).toBeNull();
  });

  test("ambiguous send is not retried and leaves the draft", async () => {
    await start(false);
    let attempts = 0;
    conn.sendReply = async () => { attempts++; throw new Error("timeout"); };
    await tick();
    await tick();
    expect(attempts).toBe(1);
    expect(only().draft).toBe("borrador desde T3");
    expect(only().agentRun?.flow?.delivery).toBe("review");
  });

  test("incomplete drafts stay for review", async () => {
    await start(false);
    host.ai.draft = async () => "Se cargaron [completar: cantidad] documentos";
    await tick();
    expect(conn.sent).toEqual([]);
    expect(only().draft).toContain("[completar:");
  });

  test("a new incoming message invalidates automatic delivery", async () => {
    await start(false);
    const it = only();
    store.update("item", it.id, { message: { ...it.message!, id: "m2" } });
    await tick();
    expect(conn.sent).toEqual([]);
  });

  const config = () => join(dataDir, "t3-callbacks", only().agentRun!.flow!.callbackId + ".curl");
  async function post(body: object, file = config()) {
    const p = Bun.spawn(["curl", "-q", "-sS", "--config", file, "--data-binary", "@-", "-w", "%{http_code}"], {
      stdin: new Blob([JSON.stringify(body)]), stdout: "pipe", stderr: "pipe",
    });
    return (await new Response(p.stdout).text()).slice(-3);
  }
  const finish = async () => {
    t3.threads.th1 = { status: "done", lastReply: "private session summary" };
    await tick();
  };
  function due() {
    const i = only();
    i.agentRun!.flow!.resumeAt = Date.now() - 1;
    store.put("item", i);
  }
  test("local curl → private progress → draft → restart → same session → second draft", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => app.fetch(req) });
    try {
      app.callbacks.listen(server.port!);
      await start();
      expect(t3.starts[0].prompt).toContain(config());
      const first = only().agentRun!.flow!.callbackId;
      const path = "/t3/result/" + first;
      expect((await call("POST", path, { status: "wrong scope" })).status).toBe(401);
      expect(await post({ status: "bad", followUpMinutes: 0 })).toBe("400");
      expect(await post({ status: "bad", autoSend: true })).toBe("400");
      expect(await post({ progress: "Internal note" })).toBe("200");
      expect((await getState()).notices.some(n => n.body === "Internal note")).toBe(true);
      const result = { status: "Private status", draft: "Public update", followUpMinutes: 15 };
      expect(await post(result)).toBe("200");
      expect(await post(result)).toBe("200");
      expect(await post({ status: "unexpected" })).toBe("409");
      expect(conn.sent).toEqual([]);
      await finish();
      expect(conn.sent).toEqual(["Public update"]);
      expect(only().agentRun?.flow?.resumeAt).toBeGreaterThan(Date.now());
      expect(await Bun.file(config()).exists()).toBe(false);
      app = createApp({ dataDir, store, token: "new", adapter: t3, connectors: [conn], ai: host, conversations: { quietMs: 0, tickMs: 0 } });
      app.callbacks.listen(server.port!);
      due();
      await tick();
      expect(t3.starts).toHaveLength(1);
      expect(t3.threads.th1.status).toBe("working");
      expect(only().agentRun!.flow!.callbackId).not.toBe(first);
      expect(await post({ status: "checked", draft: "Public follow-up" })).toBe("200");
      await finish();
      await tick();
      expect(conn.sent).toEqual(["Public update", "Public follow-up"]);
      expect(only().agentRun?.flow?.resumeAt).toBeUndefined();
      expect(host.ai.drafts).toBe(0);
    } finally { server.stop(true); }
  });

  test("missing callback never falls back to sharing T3 text", async () => {
    await start();
    await finish();
    expect(only().agentRun?.flow?.draft).toBe("failed");
    expect(conn.sent).toEqual([]);
    expect(host.ai.drafts).toBe(0);
  });

  test("review remains mandatory without autoSend, even after restart during a turn", async () => {
    await start(true, false);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    try {
      app.callbacks.listen(server.port!);
      expect(await post({ status: "Internal", draft: "Review me" })).toBe("200");
      await finish();
      expect(only().draft).toBe("Review me");
      expect(conn.sent).toEqual([]);
    } finally { server.stop(true); }
  });
});

describe("activate follow-up on existing T3 sessions", () => {
  async function existing(count: number) {
    const { acc, place } = await setup(null);
    conn.placeQueue[acc.id] = Array.from({ length: count }, (_, i) => msg(acc.id, "q" + i, "consulta " + i, place.id));
    await tick();
    return monitorItems().map((it, i) => {
      const id = "previous-" + i;
      t3.threads[id] = { status: "done", lastReply: "investigated" };
      const startedAt = new Date().toISOString();
      store.update("item", it.id, { draft: i === 0 ? "mi borrador" : null, agentRun: {
        sessionId: id, adapter: t3.kind, status: "done", reply: "investigated", projectName: "alpha", url: "", startedAt,
      } });
      return { id: it.id, sessionId: id, startedAt, messageId: it.message!.id };
    });
  }
  test("one existing session accepts a callback and keeps the user draft", async () => {
    const targets = await existing(1);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    try {
      app.callbacks.listen(server.port!);
      expect((await call("POST", "/follow-ups/activate", { targets, autoSend: true })).status).toBe(200);
      await app.flows.step();
      expect(t3.starts).toHaveLength(0);
      expect(t3.threads["previous-0"].status).toBe("working");
      const file = join(dataDir, "t3-callbacks", only().agentRun!.flow!.callbackId + ".curl");
      const p = Bun.spawn(["curl", "-q", "-fsS", "--config", file, "--data-binary", JSON.stringify({ status: "revisado", draft: "nueva propuesta" })]);
      expect(await p.exited).toBe(0);
      t3.threads["previous-0"].status = "done";
      await tick();
      expect(only().draft).toBe("mi borrador");
      expect(only().agentRun?.flow?.result?.draft).toBe("nueva propuesta");
      expect(conn.sent).toEqual([]);
    } finally { server.stop(true); }
  });
  test("batch validates the whole selection before queueing, then limits concurrency", async () => {
    const targets = await existing(3);
    const post = (list: typeof targets) => call("POST", "/follow-ups/activate", { targets: list, autoSend: false });
    expect((await post([targets[0], { ...targets[1], sessionId: "replaced" }])).status).toBe(409);
    expect(monitorItems().every(i => !i.agentRun?.flow)).toBe(true);
    expect((await post(targets)).body.queued).toBe(3);
    await app.flows.step();
    expect(monitorItems().filter(i => i.agentRun?.status === "working")).toHaveLength(2);
    expect(monitorItems().filter(i => i.agentRun?.flow?.resumeAt)).toHaveLength(1);
    expect((await post(targets)).status).toBe(409);
    const working = monitorItems().find(i => i.agentRun?.status === "working")!;
    t3.threads[working.agentRun!.sessionId].status = "done";
    await tick();
    expect(monitorItems().filter(i => i.agentRun?.flow?.resumeAt)).toHaveLength(0);
    expect(t3.starts).toHaveLength(0);
    expect(conn.sent).toEqual([]);
  });
  test("a session resumed outside Self Manager is left alone", async () => {
    const targets = await existing(1);
    t3.threads["previous-0"].status = "waiting";
    await call("POST", "/follow-ups/activate", { targets, autoSend: false });
    await app.flows.step();
    expect(t3.threads["previous-0"].status).toBe("waiting");
    expect(only().agentRun?.flow?.note).toContain("No se pudo retomar");
  });
});
