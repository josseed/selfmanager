import { describe, expect, test } from "bun:test";
import { createDiscordConnector, snowflakeFromTime } from "../src/connectors/discord";
import type { Account } from "../src/model";
import type { ConnectorContext } from "../src/connectors/types";
import messages from "./fixtures/discord/messages.json";

const TOKEN = "SECRET-BOT-TOKEN-xyz";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const store = new Map<string, string>();
  const calls: { url: string; init: RequestInit }[] = [];
  const ctx: ConnectorContext = {
    secrets: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) },
    fetch: (async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return handler(String(url).replace("https://discord.com/api/v10", ""), init);
    }) as unknown as typeof fetch,
    openUrl: async () => {},
  };
  return { conn: createDiscordConnector(ctx), store, calls };
}

const account: Account = { id: "acc", spaceId: "s", kind: "discord", name: "x", me: "42" };
const withToken = (store: Map<string, string>) => store.set("account:acc", JSON.stringify({ token: TOKEN }));
const guilds = [{ id: "100", name: "Guild" }];
const channels = [
  { id: "200", type: 0, name: "general", last_message_id: "1100000000000000003" },
  { id: "201", type: 2, name: "voz" },
  { id: "202", type: 5, name: "anuncios", last_message_id: null },
];
const place = { id: "acc:200", accountId: "acc", name: "n", kind: "channel" as const };

function api(url: string): Response {
  if (url.startsWith("/users/@me/guilds")) return json(guilds);
  if (url === "/guilds/100/channels") return json(channels);
  if (url === "/guilds/100/threads/active") return json({ threads: [{ id: "300", type: 11, name: "hilo", last_message_id: null }] });
  return json({ message: "x" }, 404);
}

describe("discord connector", () => {
  test("info", () => {
    const { conn } = setup(() => json({}));
    expect(conn.info).toMatchObject({ kind: "discord", auth: "token", sendsAs: "bot" });
    expect(conn.info.fields.map((f) => [f.key, f.secret])).toEqual([["token", true], ["userId", false]]);
  });

  test("connect rechaza usuarios (no bot) y token inválido, sin filtrar el token", async () => {
    const a = setup(() => json({ id: "1", username: "persona" }));
    await expect(a.conn.connect("acc", "s", { token: TOKEN, userId: "123456789012345678" })).rejects.toThrow(/no es de un bot/);
    expect(a.store.size).toBe(0);
    const b = setup(() => json({ message: "401: Unauthorized" }, 401));
    const err = await b.conn.connect("acc", "s", { token: TOKEN, userId: "123456789012345678" }).then(() => new Error("no falló"), (e) => e as Error);
    expect(err.message).toMatch(/inválido/);
    expect(err.message).not.toContain(TOKEN);
  });

  test("connect OK guarda el secreto y nombra la cuenta", async () => {
    const { conn, store, calls } = setup((u) => (u === "/users/@me" ? json({ id: "9", username: "MiBot", bot: true }) : json(guilds)));
    const acc = await conn.connect("acc", "s", { token: TOKEN, userId: "123456789012345678" });
    expect(acc.name).toBe("MiBot · 1 servidores");
    expect(acc.me).toBe("123456789012345678");
    expect(JSON.parse(store.get("account:acc")!)).toEqual({ token: TOKEN });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bot ${TOKEN}`);
    await conn.disconnect(acc);
    expect(store.size).toBe(0);
  });

  test("listPlaces: canales de texto/anuncios e hilos activos", async () => {
    const { conn, store } = setup(api);
    withToken(store);
    const places = await conn.listPlaces(account);
    expect(places.map((p) => [p.id, p.name, p.kind])).toEqual([
      ["acc:200", "Guild · #general", "channel"],
      ["acc:202", "Guild · #anuncios", "channel"],
      ["acc:300", "Guild · #hilo", "channel"],
    ]);
  });

  test("fetchNew: cursor snowflake, sin cursor usa 24h, filtra bots", async () => {
    const { conn, store, calls } = setup((u) => (u.startsWith("/channels/200/messages") ? json(messages) : json([], 404)));
    withToken(store);
    const before = BigInt(snowflakeFromTime(Date.now() - 24 * 3600_000));
    const r = await conn.fetchNew(account, [place], { value: null });
    const after = BigInt(new URL(calls[0]!.url).searchParams.get("after")!);
    expect(after >= before && after - before < 5000n << 22n).toBe(true);
    expect(calls[0]!.url).toContain("limit=50");
    expect(r.messages.map((m) => m.author)).toEqual(["ana", "Luis"]);
    expect(r.messages[0]!.url).toBe("https://discord.com/channels/100/200/1100000000000000002");
    expect(r.messages[1]!.threadKey).toBe("200:999");
    expect(JSON.parse(r.cursor.value!)).toEqual({ "200": "1100000000000000003" });
    await conn.fetchNew(account, [place], r.cursor);
    expect(calls[1]!.url).toContain("after=1100000000000000003");
  });

  test("directToMe: menciones y respuestas a ti; ignora canales sin actividad", async () => {
    const { conn, store, calls } = setup((u) => {
      if (u.startsWith("/channels/200/messages")) return json(messages);
      if (u.startsWith("/channels/")) throw new Error("no debería escanear " + u);
      return api(u);
    });
    withToken(store);
    const r = await conn.directToMe(account, { value: JSON.stringify({ "200": "1100000000000000000" }) });
    expect(r.messages.map((m) => m.author)).toEqual(["ana", "Luis"]);
    expect(calls.filter((c) => c.url.includes("/messages")).length).toBe(1);
    expect(JSON.parse(r.cursor.value!)["200"]).toBe("1100000000000000003");
  });

  test("sendReply: message_reference y sin menciones masivas", async () => {
    const { conn, store, calls } = setup(() => json({ id: "1" }));
    withToken(store);
    const msg = { id: "acc:200:55", accountId: "acc", placeId: "acc:200", author: "a", text: "t", at: "", url: "https://discord.com/channels/100/200/55", threadKey: "200" };
    await conn.sendReply!(account, msg, "listo");
    const c = calls[0]!;
    expect(c.url).toBe("https://discord.com/api/v10/channels/200/messages");
    expect(c.init.method).toBe("POST");
    const body = JSON.parse(String(c.init.body));
    expect(body.content).toBe("listo");
    expect(body.message_reference.message_id).toBe("55");
    expect(body.allowed_mentions).toEqual({ parse: [], replied_user: true });
  });

  test("429: reintenta una vez con retry_after", async () => {
    let n = 0;
    const { conn, store, calls } = setup(() => (n++ === 0 ? json({ retry_after: 0 }, 429) : json([])));
    withToken(store);
    await conn.fetchNew(account, [place], { value: null });
    expect(calls.length).toBe(2);
    const always = setup(() => json({ retry_after: 0 }, 429));
    withToken(always.store);
    await expect(always.conn.fetchNew(account, [place], { value: null })).rejects.toThrow(/429/);
    expect(always.calls.length).toBe(2);
  });

  test("403 explica permisos / Message Content; el token no aparece en errores", async () => {
    const { conn, store } = setup(() => json({ message: "Missing Access" }, 403));
    withToken(store);
    const err = await conn.fetchNew(account, [place], { value: null }).then(() => new Error("no falló"), (e) => e as Error);
    expect(err.message).toMatch(/Message Content/);
    expect(err.message).not.toContain(TOKEN);
  });

  test("thread: ordenado de más antiguo a más nuevo", async () => {
    const { conn, store, calls } = setup(() => json(messages));
    withToken(store);
    const msg = { id: "x", accountId: "acc", placeId: "acc:200", author: "a", text: "t", at: "", url: "https://discord.com/channels/100/200/1100000000000000002", threadKey: "200" };
    const t = await conn.thread(account, msg);
    expect(calls[0]!.url).toContain("around=1100000000000000002");
    expect(t.map((m) => m.text)[0]).toBe("otro bot");
  });
});
