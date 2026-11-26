import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSlackConnector } from "../src/connectors/slack";
import type { ConnectorContext } from "../src/connectors/types";
import type { Account } from "../src/model";

const fx = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "fixtures/slack", name), "utf8"));
const TOKEN = "xoxp-1111-secret-token-9999";

type Req = { method: string; params: Record<string, string> };
type Handler = (p: Record<string, string>) => unknown;

function setup(handlers: Record<string, Handler>) {
  const store = new Map<string, string>([["account:acc1", TOKEN]]);
  const reqs: Req[] = [];
  const users = fx("users.json");
  const all: Record<string, Handler> = {
    "auth.test": () => fx("auth.test.json"),
    "users.info": (p) => users[p.user] ?? { ok: false, error: "user_not_found" },
    ...handlers,
  };
  const fetchFn = (async (url: string, init: RequestInit) => {
    const method = String(url).replace("https://slack.com/api/", "");
    const params = Object.fromEntries(new URLSearchParams(String(init.body)));
    reqs.push({ method, params });
    const out = all[method] ? all[method](params) : { ok: false, error: "unknown_method" };
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
  const ctx: ConnectorContext = {
    secrets: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) },
    fetch: fetchFn,
    openUrl: async () => {},
  };
  return { reqs, slack: createSlackConnector(ctx) };
}

const account: Account = { id: "acc1", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME" };
const ts = (ago: number) => (Date.now() / 1000 - ago).toFixed(6);
const hit = (channel: Record<string, unknown>, text: string, t: string, extra: Record<string, unknown> = {}) => ({
  ts: t, user: "UME", text, channel, permalink: `https://acme.slack.com/archives/${channel.id}/p${t.replace(".", "")}`, ...extra,
});
const sentMsg = (over: Record<string, unknown> = {}) =>
  ({ id: `acc1:D1:${ts(500)}`, accountId: "acc1", placeId: "acc1:D1", author: "me", text: "x", where: "DM", at: new Date().toISOString(), url: "u", threadKey: `D1:${ts(500)}`, ...over }) as any;

describe("slack seguimiento (sentByMe / answers)", () => {
  test("sentByMe: DMs, grupos e hilos con mención; ignora canales sin mención, viejos y ajenos", async () => {
    const t1 = ts(300), t2 = ts(200), t3 = ts(100), t4 = ts(50), old = ts(3 * 86400);
    const s = setup({
      "search.messages": () => ({
        ok: true,
        messages: { matches: [
          hit({ id: "D1", is_im: true }, "¿Revisas el PR?", t1),
          hit({ id: "G1", is_mpim: true }, "¿Alguien lo mira?", t2),
          hit({ id: "C1", name: "scrapers" }, "<@UALICE> ¿puedes mirar esto?", t3, { permalink: "https://acme.slack.com/archives/C1/p1?thread_ts=1700000000.000100&cid=C1" }),
          hit({ id: "C1", name: "scrapers" }, "listo, desplegado", t4),
          hit({ id: "D1", is_im: true }, "viejo", old),
          { ...hit({ id: "D1", is_im: true }, "de otro", t4), user: "UALICE" },
        ] },
      }),
      "conversations.info": (p) => ({ ok: true, channel: p.channel === "D1" ? { id: "D1", is_im: true, user: "UBOB" } : p.channel === "G1" ? { id: "G1", is_mpim: true } : { id: "C1", name: "scrapers" } }),
      "conversations.members": () => ({ ok: true, members: ["UME", "UALICE", "UBOB"] }),
    });
    const r = await s.slack.sentByMe!(account, { value: ts(86400 - 10) });
    expect(r.messages.map((m) => [m.kind, m.who])).toEqual([["dm", "Bob Paz"], ["mpim", "alice, Bob Paz"], ["thread", "alice"]]);
    expect(r.messages[0].text).toBe("¿Revisas el PR?");
    expect(r.messages[2].threadKey).toBe("C1:1700000000.000100");
    expect(r.messages[0]).toMatchObject({ id: `acc1:D1:${t1}`, where: "DM", accountId: "acc1" });
    expect(r.cursor.value).toBe(t4);
    expect(s.reqs.filter((x) => x.method === "search.messages")).toHaveLength(1);
    expect(s.reqs.find((x) => x.method === "search.messages")!.params.query).toBe("from:<@UME>");
    expect(s.reqs.some((x) => x.method === "chat.postMessage")).toBe(false);
  });

  test("sentByMe sin permiso de búsqueda devuelve vacío y el cursor intacto", async () => {
    const s = setup({ "search.messages": () => ({ ok: false, error: "missing_scope", needed: "search:read" }) });
    const r = await s.slack.sentByMe!(account, { value: null });
    expect(r.messages).toEqual([]);
    expect(r.cursor.value).toBeNull();
  });

  test("sentByMe: error de autenticación falla sin filtrar el token", async () => {
    const s = setup({ "search.messages": () => ({ ok: false, error: "invalid_auth" }) });
    const err = (await s.slack.sentByMe!(account, { value: null }).catch((e) => e)) as Error;
    expect(err.message).not.toContain("secret-token");
  });

  test("answers en DM: primer mensaje humano de otra persona después del tuyo", async () => {
    const mineTs = ts(500);
    const s = setup({
      "conversations.history": () => ({ ok: true, messages: [
        { ts: ts(100), user: "UALICE", text: "segunda" },
        { ts: ts(300), user: "UME", text: "mío otra vez" },
        { ts: ts(200), user: "UALICE", text: "primera" },
        { ts: ts(250), bot_id: "B1", text: "bot" },
      ] }),
      "conversations.info": () => ({ ok: true, channel: { id: "D1", is_im: true, user: "UALICE" } }),
    });
    const a = await s.slack.answers!(account, sentMsg({ id: `acc1:D1:${mineTs}`, threadKey: `D1:${mineTs}` }));
    expect(a?.text).toBe("primera");
    expect(a?.author).toBe("alice");
    expect(s.reqs.find((x) => x.method === "conversations.history")!.params).toMatchObject({ channel: "D1", oldest: mineTs });
  });

  test("answers en hilo usa conversations.replies; sin respuesta devuelve null", async () => {
    const root = ts(900), mineTs = ts(500);
    const s = setup({
      "conversations.replies": () => ({ ok: true, messages: [{ ts: root, user: "UALICE", text: "raíz" }, { ts: mineTs, user: "UME", text: "mío" }] }),
      "conversations.info": () => ({ ok: true, channel: { id: "C1", name: "scrapers" } }),
    });
    const m = sentMsg({ id: `acc1:C1:${mineTs}`, placeId: "acc1:C1", where: "#scrapers", threadKey: `C1:${root}` });
    expect(await s.slack.answers!(account, m)).toBeNull();
    expect(s.reqs.find((x) => x.method === "conversations.replies")!.params).toMatchObject({ channel: "C1", ts: root });
    expect(s.reqs.some((x) => x.method === "conversations.history")).toBe(false);
  });

  test("answers con rate limit sostenido lanza error sin enviar nada", async () => {
    const s = setup({ "conversations.history": () => new Response("{}", { status: 429, headers: { "retry-after": "0" } }) });
    await expect(s.slack.answers!(account, sentMsg())).rejects.toThrow(/limit/i);
    expect(s.reqs.some((x) => x.method === "chat.postMessage")).toBe(false);
  });

  test("sendReply devuelve el mensaje enviado para poder seguirlo", async () => {
    const t = ts(0);
    const s = setup({ "chat.postMessage": () => ({ ok: true, ts: t }) });
    const out = await s.slack.sendReply!(account, sentMsg({ threadKey: "D1:1700000000.000100" }), "hola");
    expect(out).toMatchObject({ id: `acc1:D1:${t}`, text: "hola", threadKey: "D1:1700000000.000100", where: "DM" });
  });
});
