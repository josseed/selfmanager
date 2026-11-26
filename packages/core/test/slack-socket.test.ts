import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import { createApp } from "../src/app";
import { SlackSocket, openConnection, type SocketLike, type Timers } from "../src/connectors/slack-socket";
import type { MessageConnector } from "../src/connectors/types";
import type { Account, Message } from "../src/model";
import { Store } from "../src/store";

const APP_TOKEN = "xapp-1-A111-secret-app-token";
const USER_TOKEN = "xoxp-1111-secret-user-token";
const account: Account = { id: "acc1", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME", teamId: "T1" };

class FakeWS implements SocketLike {
  sent: any[] = [];
  closed = false;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  constructor(readonly url: string) {}
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.closed = true; }
  push(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
  drop() { this.onclose?.(); }
}

class FakeTimers implements Timers {
  pending: { fn: () => void; ms: number; id: number }[] = [];
  delays: number[] = [];
  n = 0;
  set(fn: () => void, ms: number) { this.delays.push(ms); const id = ++this.n; this.pending.push({ fn, ms, id }); return id; }
  clear(h: unknown) { this.pending = this.pending.filter((p) => p.id !== h); }
  fire() { const p = this.pending.shift(); p?.fn(); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: { groups?: Record<string, string[]>; openError?: string; own?: boolean; wrote?: string[] } = {}) {
  const sockets: FakeWS[] = [];
  const timers = new FakeTimers();
  const delivered: Message[] = [];
  const own: Message[] = [];
  const calls: { method: string; auth: string | null; params: Record<string, string> }[] = [];
  let openError = opts.openError;
  const fetchFn = (async (url: string, init: RequestInit) => {
    const method = String(url).replace("https://slack.com/api/", "");
    const auth = (init.headers as Record<string, string>).authorization ?? null;
    const params = Object.fromEntries(new URLSearchParams(String(init.body)));
    calls.push({ method, auth, params });
    const ok = (o: object) => new Response(JSON.stringify({ ok: true, ...o }));
    if (method === "apps.connections.open") {
      return openError ? new Response(JSON.stringify({ ok: false, error: openError })) : ok({ url: `wss://wss.slack.test/link/${sockets.length}` });
    }
    if (method === "usergroups.list") return ok({ usergroups: Object.keys(opts.groups ?? {}).map((id) => ({ id })) });
    if (method === "usergroups.users.list") return ok({ users: opts.groups?.[params.usergroup!] ?? [] });
    return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
  }) as unknown as typeof fetch;
  const statuses: string[] = [];
  const socket = new SlackSocket({
    account,
    appToken: APP_TOKEN,
    fetch: fetchFn,
    createSocket: (u) => { const w = new FakeWS(u); sockets.push(w); return w; },
    userToken: async () => USER_TOKEN,
    build: async (_a, ev) => ({
      id: `acc1:${ev.channel}:${ev.ts}`, accountId: "acc1", placeId: null, author: ev.user, text: String(ev.text ?? ""),
      at: "2026-01-01T10:00:00Z", url: "u", threadKey: `${ev.channel}:${ev.thread_ts ?? ev.ts}`,
    }),
    deliver: async (_a, ms) => void delivered.push(...ms),
    participated: (_a, key) => (opts.wrote ?? []).includes(key),
    onOwnMessage: (_a, m) => void own.push(m),
    onStatus: (v) => statuses.push(v.live),
    timers,
    random: () => 0.5,
  });
  return { socket, sockets, timers, delivered, own, calls, statuses, setOpenError: (e?: string) => (openError = e) };
}

const event = (over: Record<string, unknown>) => ({
  type: "events_api", envelope_id: "e" + Math.random(), payload: { team_id: "T1", event: { type: "message", channel: "C1", channel_type: "channel", user: "UOTHER", ts: "1700000000.000100", text: "hola", ...over } },
});

async function live(s: ReturnType<typeof setup>) {
  s.socket.start();
  await tick();
  s.sockets[0]!.push({ type: "hello" });
  return s.sockets[0]!;
}

async function send(s: ReturnType<typeof setup>, ws: FakeWS, over: Record<string, unknown>) {
  ws.push(event(over));
  await s.socket.idle();
}

describe("SlackSocket: conexión", () => {
  test("abre con el token xapp, conecta al wss y marca En vivo con hello", async () => {
    const s = setup();
    s.socket.start();
    await tick();
    expect(s.calls[0]).toMatchObject({ method: "apps.connections.open", auth: `Bearer ${APP_TOKEN}` });
    expect(s.sockets[0]!.url).toStartWith("wss://");
    expect(s.socket.status.live).toBe("connecting");
    s.sockets[0]!.push({ type: "hello" });
    expect(s.socket.status.live).toBe("on");
  });

  test("responde con ack a cada envelope", async () => {
    const s = setup();
    const ws = await live(s);
    ws.push({ type: "hello", envelope_id: "h1" });
    ws.push({ type: "events_api", envelope_id: "e1", payload: { event: { type: "reaction_added" } } });
    ws.push({ type: "slash_commands", envelope_id: "e2" });
    expect(ws.sent).toEqual([{ envelope_id: "h1" }, { envelope_id: "e1" }, { envelope_id: "e2" }]);
  });

  test("reconecta con backoff exponencial (1 s → 60 s) con jitter y lo reinicia tras hello", async () => {
    const s = setup();
    s.socket.start();
    for (let i = 0; i < 9; i++) {
      await tick();
      s.sockets[i]!.drop();
      s.timers.fire();
    }
    await tick();
    // random 0.5 → factor 1.0
    expect(s.timers.delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
    s.sockets[9]!.push({ type: "hello" });
    s.sockets[9]!.drop();
    expect(s.timers.delays.at(-1)).toBe(1000);
    expect(s.socket.status.live).toBe("connecting");
  });

  test("el jitter nunca pasa de 60 s", async () => {
    const s = setup();
    (s.socket as any).random = () => 0.999;
    (s.socket as any).attempt = 20;
    s.socket.start();
    await tick();
    s.sockets[0]!.drop();
    expect(Math.max(...s.timers.delays)).toBeLessThanOrEqual(60000);
  });

  test("disconnect: cierra y reconecta de inmediato", async () => {
    const s = setup();
    const ws = await live(s);
    ws.push({ type: "disconnect", reason: "refresh_requested", envelope_id: "d1" });
    expect(ws.sent).toContainEqual({ envelope_id: "d1" });
    expect(ws.closed).toBe(true);
    expect(s.timers.delays.at(-1)).toBe(0);
    s.timers.fire();
    await tick();
    expect(s.sockets).toHaveLength(2);
    ws.drop(); // the old socket closing later must not schedule anything
    expect(s.timers.pending).toHaveLength(0);
  });

  test("error de apertura transitorio reintenta; permanente se detiene con mensaje", async () => {
    const s = setup({ openError: "ratelimited" });
    s.socket.start();
    await tick();
    expect(s.socket.status.live).toBe("error");
    expect(s.timers.pending).toHaveLength(1);
    s.setOpenError("invalid_auth");
    s.timers.fire();
    await tick();
    expect(s.socket.status).toEqual({ live: "error", liveError: "El token de app no es válido." });
    expect(s.timers.pending).toHaveLength(0);
  });

  test("stop: cierra, cancela el reintento y queda en off", async () => {
    const s = setup();
    const ws = await live(s);
    ws.drop();
    s.socket.stop();
    expect(s.timers.pending).toHaveLength(0);
    expect(s.socket.status.live).toBe("off");
    const s2 = setup();
    const ws2 = await live(s2);
    s2.socket.stop();
    expect(ws2.closed).toBe(true);
    ws2.drop();
    expect(s2.timers.pending).toHaveLength(0);
  });
});

describe("SlackSocket: filtros", () => {
  test("DM y DM de grupo", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { channel_type: "im", channel: "D1", text: "oye" });
    await send(s, ws, { channel_type: "mpim", channel: "G1", text: "oye", ts: "1700000001.000100" });
    expect(s.delivered.map((m) => m.id)).toEqual(["acc1:D1:1700000000.000100", "acc1:G1:1700000001.000100"]);
  });

  test("mención directa", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { text: "<@UME> mira esto" });
    await send(s, ws, { text: "<@UOTRO> mira esto", ts: "1700000002.000100" });
    expect(s.delivered).toHaveLength(1);
  });

  test("mención a un grupo del usuario (cache 1 h) y a un grupo ajeno", async () => {
    const s = setup({ groups: { S1: ["UME", "UX"], S2: ["UX"] } });
    const ws = await live(s);
    await send(s, ws, { text: "<!subteam^S1|@devs> deploy" });
    await send(s, ws, { text: "<!subteam^S2|@ops> ojo", ts: "1700000002.000100" });
    await send(s, ws, { text: "<!subteam^S1> otra", ts: "1700000003.000100" });
    expect(s.delivered).toHaveLength(2);
    expect(s.calls.filter((c) => c.method === "usergroups.list")).toHaveLength(1);
    expect(s.calls.find((c) => c.method === "usergroups.list")!.auth).toBe(`Bearer ${USER_TOKEN}`);
    // after an hour the cache is refreshed
    (s.socket as any).now = () => Date.now() + 3_700_000;
    await send(s, ws, { text: "<!subteam^S1> de nuevo", ts: "1700000004.000100" });
    expect(s.calls.filter((c) => c.method === "usergroups.list")).toHaveLength(2);
  });

  test("@here y @channel en canales; no en DMs ajenos a nada más", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { text: "<!here> aviso" });
    await send(s, ws, { text: "<!channel|channel> aviso", channel_type: "group", ts: "1700000002.000100" });
    await send(s, ws, { text: "hola a todos", ts: "1700000003.000100" });
    expect(s.delivered).toHaveLength(2);
  });

  test("respuesta en un hilo donde participé (evento propio, lo ya respondido y no participado)", async () => {
    const s = setup({ wrote: ["C9:1600000000.000100"] });
    const ws = await live(s);
    await send(s, ws, { user: "UME", ts: "1700000010.000100", thread_ts: "1700000005.000100", text: "yo respondo" });
    await send(s, ws, { text: "respuesta", thread_ts: "1700000005.000100", ts: "1700000011.000100" });
    await send(s, ws, { text: "respuesta ajena", thread_ts: "1700000099.000100", ts: "1700000012.000100" });
    await send(s, ws, { text: "en hilo de Self Manager", channel: "C9", thread_ts: "1600000000.000100", ts: "1700000013.000100" });
    expect(s.delivered.map((m) => m.text)).toEqual(["respuesta", "en hilo de Self Manager"]);
  });

  test("hilo propio: responder a un mensaje mío raíz cuenta como participación", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { user: "UME", ts: "1700000020.000100", text: "pregunta" });
    await send(s, ws, { text: "contesto", thread_ts: "1700000020.000100", ts: "1700000021.000100" });
    expect(s.delivered.map((m) => m.text)).toEqual(["contesto"]);
  });

  test("mis mensajes van al hook onOwnMessage y no se entregan", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { user: "UME", channel_type: "im", channel: "D1", text: "<@UME> yo" });
    expect(s.own).toHaveLength(1);
    expect(s.own[0]!.author).toBe("UME");
    expect(s.delivered).toHaveLength(0);
  });

  test("ignora bots, subtipos, otros eventos y otros workspaces", async () => {
    const s = setup();
    const ws = await live(s);
    await send(s, ws, { channel_type: "im", bot_id: "B1" });
    await send(s, ws, { channel_type: "im", subtype: "message_changed" });
    await send(s, ws, { channel_type: "im", subtype: "bot_message", ts: "1700000002.000100" });
    await send(s, ws, { channel_type: "im", type: "reaction_added", ts: "1700000003.000100" });
    const other = event({ channel_type: "im", ts: "1700000004.000100" });
    other.payload.team_id = "T9";
    ws.push(other);
    await s.socket.idle();
    expect(s.delivered).toHaveLength(0);
    await send(s, ws, { channel_type: "im", subtype: "thread_broadcast", ts: "1700000005.000100" });
    await send(s, ws, { channel_type: "im", subtype: "file_share", ts: "1700000006.000100" });
    expect(s.delivered).toHaveLength(2);
  });

  test("los logs no incluyen tokens ni texto de mensajes", async () => {
    const logs: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
    try {
      const s = setup({ openError: "invalid_auth" });
      s.socket.start();
      await tick();
      const s2 = setup({ groups: {} });
      (s2.socket as any).o.build = async () => { throw new Error(`boom ${APP_TOKEN} ${USER_TOKEN} TEXTO-SECRETO`); };
      const ws = await live(s2);
      await send(s2, ws, { channel_type: "im", text: "TEXTO-SECRETO" });
    } finally {
      spy.mockRestore();
    }
    expect(logs.length).toBeGreaterThan(0);
    const all = logs.join("\n");
    expect(all).not.toContain("xapp-");
    expect(all).not.toContain("xoxp-");
    expect(all).not.toContain("TEXTO-SECRETO");
  });
});

describe("openConnection", () => {
  test("rechaza tokens sin prefijo xapp- sin llamar a Slack", async () => {
    let called = false;
    const f = (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch;
    await expect(openConnection(f, "xoxp-nope")).rejects.toThrow("xapp-");
    expect(called).toBe(false);
  });
});

// ---- Routes -------------------------------------------------------------------------------------

const idle: AgentAdapter = {
  kind: "t3", displayName: "Fake",
  detect: async () => ({ installed: true, running: true }),
  listProjects: async () => [], listSessions: async () => [],
  get: async () => ({ status: "done", lastReply: null, url: "u" }),
};

describe("rutas /accounts/:id/live", () => {
  const secrets = new Map<string, string>();
  let app: ReturnType<typeof createApp>;
  let sockets: FakeWS[];
  let openError: string | undefined;
  const call = (path: string, body: unknown = {}) =>
    app.fetch(new Request(`http://x${path}`, { method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: JSON.stringify(body) }));

  beforeEach(() => {
    secrets.clear();
    sockets = [];
    openError = undefined;
    const store = new Store(mkdtempSync(join(tmpdir(), "sm-live-")));
    const space = store.put("space", { id: "sp1", name: "S", letter: "S", color: "#000", order: 0 } as any);
    void space;
    store.setSetting("activeSpace", "sp1");
    store.put("account", { ...account, error: null });
    const connector = {
      info: { kind: "slack", displayName: "Slack", auth: "token", fields: [], sendsAs: "you" },
      liveMessage: async () => ({}) as Message,
      disconnect: async () => {},
    } as unknown as MessageConnector;
    const fetchFn = (async (url: string) => {
      if (String(url).endsWith("apps.connections.open")) {
        return new Response(JSON.stringify(openError ? { ok: false, error: openError } : { ok: true, url: "wss://wss.slack.test/x" }));
      }
      return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
    }) as unknown as typeof fetch;
    app = createApp({
      store, token: "tok", adapter: idle, connectors: [connector],
      secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), remove: async (k) => void secrets.delete(k) },
      live: { fetch: fetchFn, createSocket: (u) => { const w = new FakeWS(u); sockets.push(w); return w; }, timers: new FakeTimers() },
    });
  });
  afterEach(() => app.live.stopAll());

  test("rechaza un token que no es xapp- y no guarda nada", async () => {
    const r = await call("/accounts/acc1/live", { appToken: "xoxp-1-nope" });
    expect(r.status).toBe(400);
    expect(secrets.size).toBe(0);
  });

  test("rechaza si apps.connections.open falla", async () => {
    openError = "not_allowed_token_type";
    const r = await call("/accounts/acc1/live", { appToken: APP_TOKEN });
    expect(r.status).toBe(400);
    expect(secrets.has("account:acc1:app")).toBe(false);
  });

  test("valida, guarda en el Llavero, arranca y expone live en AppState; remove lo detiene y borra", async () => {
    const r = await call("/accounts/acc1/live", { appToken: APP_TOKEN });
    expect(r.status).toBe(200);
    expect(secrets.get("account:acc1:app")).toBe(APP_TOKEN);
    const st = (await r.json()) as { accounts: Account[] };
    expect(st.accounts[0]!.live).toBe("connecting");
    await tick();
    sockets[0]!.push({ type: "hello" });
    const s2 = (await (await app.fetch(new Request("http://x/state", { headers: { authorization: "Bearer tok" } }))).json()) as { accounts: Account[] };
    expect(s2.accounts[0]!.live).toBe("on");
    expect(JSON.stringify(s2)).not.toContain("xapp-");

    const d = await call("/accounts/acc1/live/remove");
    const s3 = (await d.json()) as { accounts: Account[] };
    expect(s3.accounts[0]!.live).toBe("off");
    expect(secrets.has("account:acc1:app")).toBe(false);
    expect(sockets[0]!.closed).toBe(true);
  });

  test("cuenta inexistente → 404", async () => {
    expect((await call("/accounts/nope/live", { appToken: APP_TOKEN })).status).toBe(404);
  });
});
