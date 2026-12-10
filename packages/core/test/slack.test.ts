import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSlackConnector, FILES_SCOPE_MESSAGE } from "../src/connectors/slack";
import { isGone, type ConnectorContext } from "../src/connectors/types";
import type { Account } from "../src/model";

const fx = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "fixtures/slack", name), "utf8"));
const TOKEN = "xoxp-1111-secret-token-9999";

type Req = { method: string; params: Record<string, string>; auth: string | null };
type Handler = (p: Record<string, string>, n: number) => unknown;

function setup(handlers: Record<string, Handler>) {
  const store = new Map<string, string>();
  const reqs: Req[] = [];
  const counts: Record<string, number> = {};
  const users = fx("users.json");
  const all: Record<string, Handler> = {
    "auth.test": () => fx("auth.test.json"),
    "users.info": (p) => users[p.user] ?? { ok: false, error: "user_not_found" },
    ...handlers,
  };
  const fetchFn = (async (url: string, init: RequestInit) => {
    const method = String(url).replace("https://slack.com/api/", "");
    const params = Object.fromEntries(new URLSearchParams(String(init.body)));
    const headers = init.headers as Record<string, string>;
    reqs.push({ method, params, auth: headers.authorization ?? null });
    counts[method] = (counts[method] ?? 0) + 1;
    const h = all[method];
    const out = h ? h(params, counts[method]) : { ok: false, error: "unknown_method" };
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
  const ctx: ConnectorContext = {
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k),
    },
    fetch: fetchFn,
    openUrl: async () => {},
  };
  return { ctx, store, reqs, slack: createSlackConnector(ctx) };
}

const account: Account = { id: "acc1", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME" };
const withToken = (s: ReturnType<typeof setup>) => s.store.set("account:acc1", TOKEN);
const now = () => Date.now() / 1000;
const ts = (ago: number) => (now() - ago).toFixed(6);

describe("slack connector", () => {
  test("info", () => {
    const { slack } = setup({});
    expect(slack.info).toMatchObject({ kind: "slack", displayName: "Slack", auth: "token", sendsAs: "you" });
    expect(slack.info.fields).toHaveLength(1);
    expect(slack.info.fields[0]).toMatchObject({ key: "token", secret: true, scope: "account" });
  });

  test("connect valida con auth.test y guarda el token en el llavero", async () => {
    const s = setup({});
    const a = await s.slack.connect("acc1", "sp1", { token: TOKEN });
    expect(a).toEqual({ id: "acc1", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME", teamId: "T1", teamUrl: "https://acme.slack.com/" });
    expect(s.store.get("account:acc1")).toBe(TOKEN);
    expect(s.reqs[0].auth).toBe(`Bearer ${TOKEN}`);
  });

  test("connect rechaza tokens que no son xoxp- sin llamar a Slack", async () => {
    const s = setup({});
    await expect(s.slack.connect("acc1", "sp1", { token: "xoxb-123" })).rejects.toThrow(/xoxp-/);
    expect(s.reqs).toHaveLength(0);
    expect(s.store.size).toBe(0);
  });

  test("connect con token inválido da error claro y no guarda nada", async () => {
    const s = setup({ "auth.test": () => ({ ok: false, error: "invalid_auth" }) });
    await expect(s.slack.connect("acc1", "sp1", { token: TOKEN })).rejects.toThrow(/no es válido/);
    expect(s.store.size).toBe(0);
  });

  test("disconnect revoca y borra el secreto, aunque revoke falle", async () => {
    const s = setup({ "auth.revoke": () => ({ ok: false, error: "boom" }) });
    withToken(s);
    await s.slack.disconnect(account);
    expect(s.reqs.map((r) => r.method)).toEqual(["auth.revoke"]);
    expect(s.store.size).toBe(0);
  });

  test("listPlaces pagina y devuelve canales", async () => {
    const s = setup({
      "users.conversations": (p) => (p.cursor === "PAGE2" ? fx("channels-page2.json") : fx("channels-page1.json")),
    });
    withToken(s);
    const places = await s.slack.listPlaces(account);
    expect(places).toEqual([
      { id: "acc1:C1", accountId: "acc1", name: "infra", kind: "channel" },
      { id: "acc1:C2", accountId: "acc1", name: "ventas", kind: "channel" },
      { id: "acc1:C3", accountId: "acc1", name: "random", kind: "channel" },
    ]);
    expect(s.reqs.filter((r) => r.method === "users.conversations")).toHaveLength(2);
  });

  describe("conversation (hilo)", () => {
    const ref = { accountId: "acc1", key: "acc1:C1:100.000001", kind: "thread" as const, threadKey: "C1:100.000001", placeId: "acc1:C1" };
    const replies = () => ({
      ok: true,
      messages: [
        { ts: "100.000001", user: "UALICE", text: "pregunta", thread_ts: "100.000001" },
        { ts: "100.000002", user: "UME", bot_id: "B9", app_id: "A9", text: "mi respuesta", thread_ts: "100.000001" },
        { ts: "100.000003", bot_id: "B1", text: "respuesta de bot", thread_ts: "100.000001", bot_profile: { name: "T3" } },
      ],
    });

    test("un mensaje propio con bot_id cuenta como mío; las respuestas de bots entran como contexto", async () => {
      const s = setup({ "conversations.replies": replies });
      withToken(s);
      const out = await s.slack.conversation!(account, ref, 20);
      expect(out.map((x) => [x.text, !!x.mine, !!x.bot])).toEqual([
        ["pregunta", false, false],
        ["mi respuesta", true, false],
        ["respuesta de bot", false, true],
      ]);
    });

    test("un mensaje borrado (thread_not_found) es 'gone'; otros errores no", async () => {
      const s = setup({ "conversations.replies": () => ({ ok: false, error: "thread_not_found" }) });
      withToken(s);
      const e1 = await s.slack.conversation!(account, ref, 20).catch((e) => e);
      expect(isGone(e1)).toBe(true);
      const e2 = await s.slack.thread(account, { id: "acc1:C1:100.000001", threadKey: ref.threadKey } as any).catch((e) => e);
      expect(isGone(e2)).toBe(true);
      const t = setup({ "conversations.replies": () => ({ ok: false, error: "channel_not_found" }) });
      withToken(t);
      const e3 = await t.slack.conversation!(account, ref, 20).catch((e) => e);
      expect(isGone(e3)).toBe(false);
    });

    test("las imágenes de un mensaje vienen como files (solo imágenes de Slack)", async () => {
      const s = setup({
        "conversations.replies": () => ({ ok: true, messages: [{
          ts: "100.000001", user: "UALICE", text: "", subtype: "file_share", thread_ts: "100.000001",
          files: [
            { id: "F1", name: "captura.png", mimetype: "image/png", size: 10, original_w: 800, original_h: 600, url_private: "https://files.slack.com/files-pri/T1-F1/captura.png", thumb_720: "https://files.slack.com/files-tmb/T1-F1/captura_720.png" },
            { id: "F2", name: "doc.pdf", mimetype: "application/pdf", url_private: "https://files.slack.com/files-pri/T1-F2/doc.pdf" },
            { id: "F3", name: "malo.png", mimetype: "image/png", url_private: "https://evil.example/x.png" },
            { id: "F4", name: "borrada.png", mimetype: "image/png", mode: "tombstone", url_private: "https://files.slack.com/x" },
          ],
        }] }),
      });
      withToken(s);
      const [m] = await s.slack.conversation!(account, ref, 20);
      expect(m.files).toEqual([{ id: "F1", name: "captura.png", mimetype: "image/png", size: 10, w: 800, h: 600, url: "https://files.slack.com/files-pri/T1-F1/captura.png", thumb: "https://files.slack.com/files-tmb/T1-F1/captura_720.png" }]);
    });

    test("thread() también marca lo propio como mío", async () => {
      const s = setup({ "conversations.replies": replies });
      withToken(s);
      const out = await s.slack.thread(account, { id: "acc1:C1:100.000001", threadKey: ref.threadKey } as any);
      expect(out.find((x) => x.text === "mi respuesta")).toMatchObject({ mine: true });
      expect(out.find((x) => x.text === "mi respuesta")!.bot).toBeUndefined();
    });

    test("una respuesta de bot en un hilo no es disparador en fetchNew", async () => {
      const s = setup({
        "conversations.history": () => ({ ok: true, messages: [{ ts: "100.000001", user: "UALICE", text: "x", reply_count: 2, latest_reply: "100.000003", thread_ts: "100.000001" }] }),
        "conversations.replies": replies,
      });
      withToken(s);
      const place = { id: "acc1:C1", accountId: "acc1", name: "infra", kind: "channel" as const };
      const r = await s.slack.fetchNew(account, [place], { value: null });
      expect(r.messages.map((x) => x.text)).not.toContain("respuesta de bot");
      expect(r.messages.map((x) => x.text)).not.toContain("mi respuesta");
    });
  });

  describe("fetchNew", () => {
    const place = { id: "acc1:C1", accountId: "acc1", name: "infra", kind: "channel" as const };

    test("Wave 11: un post de bot de nivel superior se lee con su nombre y bot:true; sus respuestas en hilos no", async () => {
      const t1 = ts(300), t2 = ts(200), t3 = ts(100);
      const s = setup({
        "conversations.history": () => ({
          ok: true,
          messages: [
            { ts: t3, bot_id: "B1", text: "respuesta de bot", thread_ts: t1 },
            { ts: t2, bot_id: "B1", subtype: "bot_message", text: "otro hallazgo", username: "Dwight" },
            { ts: t1, bot_id: "B1", user: "UBOT", text: "hallazgo", bot_profile: { name: "Dwight Schrute" } },
          ],
        }),
      });
      withToken(s);
      const r = await s.slack.fetchNew(account, [place], { value: null });
      expect(r.messages.map((m) => [m.text, m.author, m.bot])).toEqual([
        ["hallazgo", "Dwight Schrute", true],
        ["otro hallazgo", "Dwight", true],
      ]);
    });

    test("Wave 11: botPostsSince devuelve solo posts de bot de nivel superior recientes", async () => {
      const t1 = ts(300), t2 = ts(200), t3 = ts(100);
      const s = setup({
        "conversations.history": () => ({
          ok: true,
          messages: [
            { ts: t3, user: "UALICE", text: "humano" },
            { ts: t2, bot_id: "B1", text: "en hilo", thread_ts: t1 },
            { ts: t1, bot_id: "B1", text: "hallazgo", bot_profile: { name: "Dwight Schrute" } },
          ],
        }),
      });
      withToken(s);
      const r = await s.slack.botPostsSince!(account, [place], new Date(Date.now() - 48 * 3600_000).toISOString());
      expect(r.map((m) => [m.text, m.author, m.bot])).toEqual([["hallazgo", "Dwight Schrute", true]]);
    });

    test("sin cursor: últimas 24h, filtra sistema y mensajes propios (los bots de nivel superior se quedan)", async () => {
      const t1 = ts(300), t2 = ts(200), t3 = ts(100), t4 = ts(50);
      const s = setup({
        "conversations.history": () => ({
          ok: true,
          messages: [
            { ts: t4, user: "UBOB", text: "hilo", thread_ts: t1 },
            { ts: t3, user: "UME", text: "mío" },
            { ts: t2, subtype: "channel_join", user: "UBOB", text: "se unió" },
            { ts: t2, bot_id: "B1", text: "bot" },
            { ts: t1, user: "UALICE", text: "hola" },
          ],
        }),
      });
      withToken(s);
      const r = await s.slack.fetchNew(account, [place], { value: null });
      expect(r.messages.map((m) => m.text)).toEqual(["hola", "bot", "hilo"]);
      const [m1, , m2] = r.messages;
      expect(m1).toMatchObject({ id: `acc1:C1:${t1}`, accountId: "acc1", placeId: "acc1:C1", author: "alice", threadKey: `C1:${t1}` });
      expect(m1.url).toBe(`https://acme.slack.com/archives/C1/p${t1.replace(".", "")}`);
      expect(m2.author).toBe("Bob Paz");
      expect(m2.threadKey).toBe(`C1:${t1}`);
      expect(m2.url).toContain(`?thread_ts=${t1}&cid=C1`);
      expect(JSON.parse(r.cursor.value!)).toEqual({ C1: t4 });
      const h = s.reqs.find((x) => x.method === "conversations.history")!;
      expect(h.params.limit).toBe("50");
      expect(Math.abs(Number(h.params.oldest) - (now() - 86400))).toBeLessThan(5);
      // un lookup por autor, sin N+1
      expect(s.reqs.filter((x) => x.method === "users.info")).toHaveLength(2);
    });

    test("con cursor: pasa oldest y solo trae lo nuevo; conserva el cursor de otros canales", async () => {
      const old = "1700000000.000100", fresh = "1700000100.000200";
      const s = setup({
        "conversations.history": (p) => ({
          ok: true,
          messages: [
            { ts: fresh, user: "UALICE", text: "nuevo" },
            { ts: old, user: "UALICE", text: "viejo" },
          ].filter((m) => Number(m.ts) > Number(p.oldest)),
        }),
      });
      withToken(s);
      const r = await s.slack.fetchNew(account, [place], { value: JSON.stringify({ C1: old, C9: "1.0" }) });
      expect(r.messages.map((m) => m.text)).toEqual(["nuevo"]);
      expect(s.reqs.find((x) => x.method === "conversations.history")!.params.oldest).toBe(old);
      expect(JSON.parse(r.cursor.value!)).toEqual({ C1: fresh, C9: "1.0" });
      const again = await s.slack.fetchNew(account, [place], r.cursor);
      expect(again.messages).toHaveLength(0);
      expect(JSON.parse(again.cursor.value!)).toEqual({ C1: fresh, C9: "1.0" });
    });

    test("respuestas en hilos: trae las nuevas, salta bots y el padre, y guarda marca por hilo", async () => {
      const base = ts(3000), parent = ts(90000), r1 = ts(2000), r2 = ts(1000);
      const s = setup({
        "conversations.history": () => ({
          ok: true,
          messages: [{ ts: parent, bot_id: "B1", text: "post del bot", reply_count: 3, latest_reply: r2 }],
        }),
        "conversations.replies": (p) => ({
          ok: true,
          messages: [
            { ts: parent, bot_id: "B1", text: "post del bot", thread_ts: parent },
            { ts: ts(90000), user: "UALICE", text: "viejo", thread_ts: parent },
            { ts: r1, user: "UBOB", text: "respuesta", thread_ts: parent },
            { ts: r2, bot_id: "B1", text: "bot", thread_ts: parent },
          ].filter((m) => Number(m.ts) > Number(p.oldest)),
        }),
      });
      withToken(s);
      const r = await s.slack.fetchNew(account, [place], { value: JSON.stringify({ C1: base }) });
      expect(r.messages.map((m) => m.text)).toEqual(["respuesta"]);
      expect(r.messages[0]).toMatchObject({ id: `acc1:C1:${r1}`, threadKey: `C1:${parent}` });
      // sin marca mira 24h atrás aunque el cursor del canal sea más nuevo
      expect(Math.abs(Number(s.reqs.find((x) => x.method === "conversations.replies")!.params.oldest) - (now() - 86400))).toBeLessThan(5);
      expect(JSON.parse(r.cursor.value!)).toEqual({ C1: base, [`C1/${parent}`]: r2 });
      const again = await s.slack.fetchNew(account, [place], r.cursor);
      expect(again.messages).toHaveLength(0);
      expect(s.reqs.filter((x) => x.method === "conversations.replies")).toHaveLength(1);
    });

    test("hilos: salta los que no tienen actividad nueva y prefiere los más recientes bajo el tope", async () => {
      const parents = Array.from({ length: 17 }, (_, i) => ({ p: ts(100000 + i), latest: ts(2000 + i * 100) })); // i=0 es el más reciente
      const stale = ts(120000), staleLatest = ts(9000);
      const s = setup({
        "conversations.history": () => ({
          ok: true,
          messages: [
            ...parents.map(({ p, latest }) => ({ ts: p, user: "UALICE", text: "padre", reply_count: 2, latest_reply: latest })),
            { ts: stale, user: "UALICE", text: "viejo", reply_count: 1, latest_reply: staleLatest },
          ],
        }),
        "conversations.replies": () => ({ ok: true, messages: [] }),
      });
      withToken(s);
      const r = await s.slack.fetchNew(account, [place], { value: JSON.stringify({ [`C1/${stale}`]: staleLatest }) });
      const called = s.reqs.filter((x) => x.method === "conversations.replies").map((x) => x.params.ts);
      expect(called).toHaveLength(15);
      expect(called).toEqual(parents.slice(0, 15).map((x) => x.p)); // más reciente primero, sin el hilo con marca al día
      const marks = JSON.parse(r.cursor.value!);
      expect(marks[`C1/${stale}`]).toBe(staleLatest);
      expect(marks[`C1/${parents[16].p}`]).toBeUndefined(); // los que no entraron esperan a la siguiente vuelta
      expect(marks[`C1/${parents[0].p}`]).toBe(parents[0].latest);
    });

    test("error de Slack sale en español", async () => {
      const s = setup({ "conversations.history": () => ({ ok: false, error: "channel_not_found" }) });
      withToken(s);
      await expect(s.slack.fetchNew(account, [place], { value: null })).rejects.toThrow(/no encontró el canal/);
    });

    test("missing_scope indica el permiso", async () => {
      const s = setup({ "conversations.history": () => ({ ok: false, error: "missing_scope", needed: "channels:history" }) });
      withToken(s);
      await expect(s.slack.fetchNew(account, [place], { value: null })).rejects.toThrow(/channels:history/);
    });
  });

  test("directToMe sin search:read devuelve igual los DMs", async () => {
    const s = setup({
      "conversations.list": () => fx("ims.json"),
      "conversations.history": (p) => ({ ok: true, messages: p.channel === "D1" ? [{ ts: ts(500), user: "UALICE", text: "dm" }] : [] }),
      "search.messages": () => ({ ok: false, error: "missing_scope", needed: "search:read" }),
    });
    withToken(s);
    const r = await s.slack.directToMe(account, { value: null });
    expect(r.messages.map((m) => m.text)).toEqual(["dm"]);
  });

  test("directToMe junta DMs/MPIMs y menciones sin duplicar", async () => {
    const tDm = ts(500), tMention = ts(400), tDup = ts(300), tOwn = ts(200);
    const s = setup({
      "conversations.list": () => fx("ims.json"),
      "conversations.history": (p) => ({
        ok: true,
        messages:
          p.channel === "D1"
            ? [
                { ts: tDup, user: "UALICE", text: "dm que también menciona <@UME>" },
                { ts: tDm, user: "UALICE", text: "dm" },
              ]
            : [],
      }),
      "search.messages": () => ({
        ok: true,
        messages: {
          matches: [
            { ts: tDup, user: "UALICE", text: "dm que también menciona <@UME>", channel: { id: "D1" }, permalink: "https://acme.slack.com/archives/D1/x" },
            { ts: tMention, user: "UBOB", text: "hey <@UME>", channel: { id: "C1" }, permalink: `https://acme.slack.com/archives/C1/p1?thread_ts=${tMention}` },
            { ts: tOwn, user: "UME", text: "yo <@UME>", channel: { id: "C1" }, permalink: "https://acme.slack.com/archives/C1/y" },
          ],
        },
      }),
    });
    withToken(s);
    const r = await s.slack.directToMe(account, { value: null });
    expect(r.messages.map((m) => m.text)).toEqual(["dm", "hey <@UME>", "dm que también menciona <@UME>"]);
    expect(new Set(r.messages.map((m) => m.id)).size).toBe(3);
    expect(s.reqs.filter((x) => x.method === "search.messages").map((x) => x.params.query)).toEqual(["is:dm", "<@UME>"]);
    const cur = JSON.parse(r.cursor.value!);
    expect(cur.D1).toBe(tDup);
    expect(cur._mentions).toBe(tOwn);
    // segunda vuelta con el cursor: nada nuevo
    const s2 = await s.slack.directToMe(account, r.cursor);
    expect(s2.messages).toHaveLength(0);
  });

  describe("directToMe resiliente", () => {
    const convList = (n: number, extra: Record<string, unknown> = {}) => ({
      ok: true,
      channels: Array.from({ length: n }, (_, i) => ({ id: `D${String(i).padStart(2, "0")}`, is_im: true, ...extra })),
    });
    const noSearch = { "search.messages": () => ({ ok: true, messages: { matches: [] } }) };

    test("un DM cerrado (channel_not_found) se salta y el resto se devuelve", async () => {
      const s = setup({
        "conversations.list": () => convList(3),
        "conversations.history": (p) =>
          p.channel === "D01" ? { ok: false, error: "channel_not_found" } : { ok: true, messages: [{ ts: ts(100), user: "UALICE", text: `hi ${p.channel}` }] },
        ...noSearch,
      });
      withToken(s);
      const r = await s.slack.directToMe(account, { value: null });
      expect(r.messages.map((m) => m.text).sort()).toEqual(["hi D00", "hi D02"]);
      const cur = JSON.parse(r.cursor.value!);
      expect(cur.D01).toBeUndefined();
      expect(cur.D00).toBeDefined();
    });

    test("ignora cerradas (is_open=false); las de updated viejo igual se visitan, después", async () => {
      const s = setup({
        "conversations.list": () => ({
          ok: true,
          channels: [
            { id: "DCLOSED", is_im: true, is_open: false },
            { id: "DOLD", is_im: true, is_open: true, updated: (Date.now() - 3 * 86400_000) },
            { id: "DNEW", is_im: true, is_open: true, updated: Date.now() - 1000 },
          ],
        }),
        "conversations.history": () => ({ ok: true, messages: [] }),
        ...noSearch,
      });
      withToken(s);
      await s.slack.directToMe(account, { value: null });
      expect(s.reqs.filter((x) => x.method === "conversations.history").map((x) => x.params.channel)).toEqual(["DNEW", "DOLD"]);
    });

    test("en un DM, lo que ya respondiste no se devuelve", async () => {
      const a = ts(300), mine = ts(200), b = ts(100);
      const s = setup({
        "conversations.list": () => convList(1),
        "conversations.history": () => ({
          ok: true,
          messages: [
            { ts: b, user: "UALICE", text: "nueva" },
            { ts: mine, user: "UME", text: "respuesta mía" },
            { ts: a, user: "UALICE", text: "ya respondida" },
          ],
        }),
        ...noSearch,
      });
      withToken(s);
      const r = await s.slack.directToMe(account, { value: null });
      expect(r.messages.map((m) => m.text)).toEqual(["nueva"]);
      expect(JSON.parse(r.cursor.value!).D00).toBe(b);
    });

    test("DM con mensajes nuevos según search va primero aunque su updated sea viejo", async () => {
      const t = ts(60);
      const s = setup({
        "conversations.list": () => convList(40, { updated: Date.now() - 6 * 86400_000 }),
        "conversations.history": (p) => ({ ok: true, messages: p.channel === "D37" ? [{ ts: t, user: "UALICE", text: "¿me ayudas?" }] : [] }),
        "search.messages": (p) => ({
          ok: true,
          messages: { matches: p.query === "is:dm" ? [{ ts: t, user: "UALICE", channel: { id: "D37" } }] : [] },
        }),
      });
      withToken(s);
      const r = await s.slack.directToMe(account, { value: JSON.stringify({ _rr: "D02" }) });
      expect(r.messages.map((m) => m.text)).toEqual(["¿me ayudas?"]);
      const hist = s.reqs.filter((x) => x.method === "conversations.history").map((x) => x.params.channel);
      expect(hist[0]).toBe("D37");
      expect(hist.length).toBeLessThanOrEqual(15);
      // el round-robin sigue desde donde iba, sin contar el DM caliente
      expect(hist[1]).toBe("D03");
      expect(JSON.parse(r.cursor.value!)._rr).not.toBe("D37");
      // con el cursor al día, la siguiente vuelta ya no lo trata como caliente
      s.reqs.length = 0;
      const r2 = await s.slack.directToMe(account, r.cursor);
      expect(r2.messages).toHaveLength(0);
    });

    test("ratelimited a mitad del bucle devuelve parcial y la siguiente vuelta continúa", async () => {
      let limited = true;
      const t = ts(100); // fixed: a fresh ts per call would look new again on the second pass
      const s = setup({
        "conversations.list": () => convList(6),
        "conversations.history": (p) => {
          if (p.channel === "D03" && limited) return new Response("{}", { status: 429, headers: { "retry-after": "30" } });
          return { ok: true, messages: [{ ts: t, user: "UALICE", text: p.channel }] };
        },
        ...noSearch,
      });
      withToken(s);
      const r1 = await s.slack.directToMe(account, { value: null });
      expect(r1.messages.map((m) => m.text).sort()).toEqual(["D00", "D01", "D02"]);
      expect(s.reqs.filter((x) => x.method === "search.messages" && x.params.query === "<@UME>")).toHaveLength(1);
      limited = false;
      s.reqs.length = 0;
      const r2 = await s.slack.directToMe(account, r1.cursor);
      expect(s.reqs.filter((x) => x.method === "conversations.history")[0].params.channel).toBe("D03");
      expect(r2.messages.map((m) => m.text).sort()).toEqual(["D03", "D04", "D05"]);
    });

    test("tope de 15 llamadas por vuelta y se visitan todos en 3 vueltas", async () => {
      const s = setup({
        "conversations.list": () => convList(40),
        "conversations.history": () => ({ ok: true, messages: [] }),
        ...noSearch,
      });
      withToken(s);
      let cursor = { value: null as string | null };
      const visited = new Set<string>();
      for (let i = 0; i < 3; i++) {
        s.reqs.length = 0;
        const r = await s.slack.directToMe(account, cursor);
        const hist = s.reqs.filter((x) => x.method === "conversations.history");
        expect(hist.length).toBeLessThanOrEqual(15);
        for (const h of hist) visited.add(h.params.channel);
        cursor = r.cursor;
      }
      expect(visited.size).toBe(40);
    });

    test("errores de autenticación siguen fallando", async () => {
      const s = setup({
        "conversations.list": () => convList(2),
        "conversations.history": () => ({ ok: false, error: "token_revoked" }),
        ...noSearch,
      });
      withToken(s);
      await expect(s.slack.directToMe(account, { value: null })).rejects.toThrow(/revocado/);
    });

    test("cursores viejos (sin _rr) siguen funcionando", async () => {
      const s = setup({
        "conversations.list": () => fx("ims.json"),
        "conversations.history": () => ({ ok: true, messages: [] }),
        ...noSearch,
      });
      withToken(s);
      const r = await s.slack.directToMe(account, { value: JSON.stringify({ D1: ts(50), _mentions: ts(50) }) });
      expect(r.messages).toEqual([]);
    });
  });

  test("thread devuelve el hilo ordenado de más viejo a más nuevo", async () => {
    const s = setup({
      "conversations.replies": () => ({
        ok: true,
        messages: [
          { ts: "1700000003.000000", user: "UBOB", text: "tres" },
          { ts: "1700000001.000000", user: "UALICE", text: "uno", thread_ts: "1700000001.000000" },
          { ts: "1700000002.000000", user: "UME", text: "dos", thread_ts: "1700000001.000000" },
        ],
      }),
    });
    withToken(s);
    const msg = { id: "acc1:C1:1700000003.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };
    const r = await s.slack.thread(account, msg);
    expect(r.map((m) => m.text)).toEqual(["uno", "dos", "tres"]);
    expect(s.reqs.find((x) => x.method === "conversations.replies")!.params).toMatchObject({ channel: "C1", ts: "1700000001.000000" });
  });

  test("thread sigue la paginación de conversations.replies hasta el final", async () => {
    const s = setup({
      "conversations.replies": (p) =>
        p.cursor === "CUR2"
          ? { ok: true, messages: [{ ts: "1700000003.000000", user: "UBOB", text: "tres" }] }
          : {
              ok: true,
              has_more: true,
              response_metadata: { next_cursor: "CUR2" },
              messages: [
                { ts: "1700000001.000000", user: "UALICE", text: "uno", thread_ts: "1700000001.000000" },
                { ts: "1700000002.000000", user: "UME", text: "dos", thread_ts: "1700000001.000000" },
              ],
            },
    });
    withToken(s);
    const msg = { id: "acc1:C1:1700000001.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };
    const r = await s.slack.thread(account, msg);
    expect(r.map((m) => m.text)).toEqual(["uno", "dos", "tres"]);
    const calls = s.reqs.filter((x) => x.method === "conversations.replies");
    expect(calls).toHaveLength(2);
    expect(calls[1].params).toMatchObject({ cursor: "CUR2" });
  });

  test("thread conserva el mensaje enfocado aunque el recorte lo descartaría", async () => {
    const messages = Array.from({ length: 30 }, (_, i) => ({
      ts: `${1700000001 + i}.000000`,
      user: "UBOB",
      text: `m${i}`,
      thread_ts: "1700000001.000000",
    }));
    const s = setup({ "conversations.replies": () => ({ ok: true, messages }) });
    withToken(s);
    const msg = { id: "acc1:C1:1700000006.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };
    const r = await s.slack.thread(account, msg);
    const texts = r.map((m) => m.text);
    expect(r.length).toBeLessThanOrEqual(20);
    expect(texts[0]).toBe("m0");
    expect(texts).toContain("m5");
    expect(texts[texts.length - 1]).toBe("m29");
    expect(texts).toEqual([...texts].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
  });

  test("thread de un mensaje suelto usa el historial reciente", async () => {
    const s = setup({
      "conversations.replies": () => ({ ok: true, messages: [{ ts: "1700000003.000000", user: "UBOB", text: "tres" }] }),
      "conversations.history": () => ({
        ok: true,
        messages: [
          { ts: "1700000003.000000", user: "UBOB", text: "tres" },
          { ts: "1700000002.000000", user: "UALICE", text: "dos" },
        ],
      }),
    });
    withToken(s);
    const msg = { id: "acc1:C1:1700000003.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000003.000000" };
    const r = await s.slack.thread(account, msg);
    expect(r.map((m) => m.text)).toEqual(["dos", "tres"]);
  });

  test("conversation de un DM devuelve los últimos N incluyendo los propios y sin bots", async () => {
    const s = setup({
      "conversations.history": () => ({
        ok: true,
        messages: [
          { ts: "1700000005.000000", user: "UME", text: "cinco" },
          { ts: "1700000004.000000", bot_id: "B1", text: "bot" },
          { ts: "1700000003.000000", user: "UALICE", text: "", files: [{ id: "F1" }], subtype: "file_share" },
          { ts: "1700000002.000000", user: "UALICE", text: "dos" },
          { ts: "1700000001.000000", user: "UALICE", text: "uno" },
        ],
      }),
    });
    withToken(s);
    const ref = { accountId: "acc1", key: "acc1:D1", kind: "dm" as const, threadKey: "D1:1700000005.000000", placeId: "acc1:D1" };
    const r = await s.slack.conversation!(account, ref, 3);
    expect(r.map((m) => m.text)).toEqual(["dos", "", "cinco"]);
    expect(r.map((m) => m.mine)).toEqual([undefined, undefined, true]);
    expect(r[2].author).toBeTruthy();
    expect(s.reqs.find((x) => x.method === "conversations.history")!.params).toMatchObject({ channel: "D1" });
  });

  test("conversation de un hilo pagina y devuelve la raíz + últimas respuestas", async () => {
    const s = setup({
      "conversations.replies": (p) =>
        p.cursor === "CUR2"
          ? { ok: true, messages: [{ ts: "1700000004.000000", user: "UME", text: "cuatro", thread_ts: "1700000001.000000" }] }
          : {
              ok: true,
              has_more: true,
              response_metadata: { next_cursor: "CUR2" },
              messages: [
                { ts: "1700000001.000000", user: "UALICE", text: "raiz", thread_ts: "1700000001.000000" },
                { ts: "1700000002.000000", user: "UBOB", text: "dos", thread_ts: "1700000001.000000" },
                { ts: "1700000003.000000", user: "UBOB", text: "tres", thread_ts: "1700000001.000000" },
              ],
            },
    });
    withToken(s);
    const ref = { accountId: "acc1", key: "acc1:C1:1700000001.000000", kind: "thread" as const, threadKey: "C1:1700000001.000000", placeId: "acc1:C1" };
    const r = await s.slack.conversation!(account, ref, 3);
    expect(r.map((m) => m.text)).toEqual(["raiz", "tres", "cuatro"]);
    expect(r[2].mine).toBe(true);
    expect(r[0].mine).toBeUndefined();
    expect(s.reqs.filter((x) => x.method === "conversations.replies")).toHaveLength(2);
  });

  test("conversation de un hilo de un solo mensaje devuelve solo la raíz", async () => {
    const s = setup({ "conversations.replies": () => ({ ok: true, messages: [{ ts: "1700000001.000000", user: "UALICE", text: "solo" }] }) });
    withToken(s);
    const ref = { accountId: "acc1", key: "acc1:C1:1700000001.000000", kind: "thread" as const, threadKey: "C1:1700000001.000000", placeId: "acc1:C1" };
    const r = await s.slack.conversation!(account, ref, 5);
    expect(r.map((m) => m.text)).toEqual(["solo"]);
  });

  test("sendReply publica en el mismo canal con thread_ts del padre", async () => {
    const s = setup({ "chat.postMessage": () => ({ ok: true, ts: "1.1" }) });
    withToken(s);
    const msg = { id: "acc1:C1:1700000003.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };
    await s.slack.sendReply!(account, msg, "listo");
    const post = s.reqs.filter((r) => r.method === "chat.postMessage");
    expect(post).toHaveLength(1);
    expect(post[0].params).toEqual({ channel: "C1", thread_ts: "1700000001.000000", text: "listo" });
  });

  test("sendReply convierte @Nombre en mención real, en el hilo correcto", async () => {
    const s = setup({
      "conversations.replies": () => ({ ok: true, messages: [{ ts: "1700000001.000000", user: "UAT", text: "hola" }] }),
      "users.info": (p) => ({ ok: true, user: { id: p.user, real_name: "Atenea Gómez", profile: { display_name: "Atenea" } } }),
      "chat.postMessage": () => ({ ok: true, ts: "1.1" }),
    });
    withToken(s);
    const msg = { id: "acc1:C1:1700000003.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };
    await s.slack.sendReply!(account, msg, "@atenea investiga a&b @Fulano");
    const post = s.reqs.filter((r) => r.method === "chat.postMessage");
    expect(post).toHaveLength(1);
    expect(post[0].params).toEqual({ channel: "C1", thread_ts: "1700000001.000000", text: "<@UAT> investiga a&amp;b @Fulano" });
    expect(s.reqs.filter((r) => r.method === "conversations.replies")).toHaveLength(1);
  });

  describe("agente", () => {
    const BOT = "xoxb-2222-bot-secret-8888";
    const agent = { name: "Nani", avatarUrl: "https://x.test/a.png", signature: null, byDefault: false };
    const withBot: Account = { ...account, teamId: "T1", agentBot: { botId: "BAG", userId: "UBOT", name: "selfmanager", postsAs: "Nani" } };
    const msg = { id: "acc1:C1:1700000003.000000", accountId: "acc1", placeId: "acc1:C1", author: "bob", text: "", at: "", url: "", threadKey: "C1:1700000001.000000" };

    test("setAgentBot valida xoxb- con auth.test, exige mismo workspace y guarda en el llavero", async () => {
      const s = setup({ "auth.test": (_p) => ({ ok: true, team_id: "T1", user_id: "UBOT", user: "selfmanager", bot_id: "BAG", url: "https://acme.slack.com/" }) });
      await expect(s.slack.setAgentBot!(withBot, "xoxp-nope")).rejects.toThrow(/xoxb-/);
      expect(await s.slack.setAgentBot!(withBot, BOT)).toEqual({ agentBot: { botId: "BAG", userId: "UBOT", name: "selfmanager", postsAs: "Nani" } });
      expect(s.store.get("account:acc1:bot")).toBe(BOT);
      expect(await s.slack.setAgentBot!(withBot, null)).toEqual({ agentBot: null });
      expect(s.store.has("account:acc1:bot")).toBe(false);
      const other = setup({ "auth.test": () => ({ ok: true, team_id: "T2", bot_id: "BAG" }) });
      await expect(other.slack.setAgentBot!(withBot, BOT)).rejects.toThrow(/otro workspace/);
      expect(other.store.size).toBe(0);
    });

    test("setAgentBot acepta el bot de cualquier app pero exige chat:write.customize", async () => {
      const s = setup({
        "auth.test": () => new Response(JSON.stringify({ ok: true, team_id: "T1", bot_id: "BX", user_id: "UX", user: "deploybot" }), { headers: { "x-oauth-scopes": "chat:write,commands" } }),
      });
      await expect(s.slack.setAgentBot!(withBot, BOT)).rejects.toThrow(/chat:write.customize/);
      expect(s.store.size).toBe(0);
    });

    test("con bot: publica con el token del bot, nombre y avatar de la identidad, sin firma", async () => {
      const s = setup({ "chat.postMessage": () => ({ ok: true, ts: "1.1" }) });
      withToken(s);
      s.store.set("account:acc1:bot", BOT);
      const sent = await s.slack.sendReply!(withBot, msg, "listo", agent);
      const post = s.reqs.filter((r) => r.method === "chat.postMessage");
      expect(post).toHaveLength(1);
      expect(post[0].auth).toBe(`Bearer ${BOT}`);
      expect(post[0].params).toEqual({ channel: "C1", thread_ts: "1700000001.000000", text: "listo", username: "Nani", icon_url: "https://x.test/a.png" });
      expect(sent && sent.text).toBe("listo");
    });

    test("el bot no puede escribir ahí (DM): sale desde tu cuenta con la firma", async () => {
      const s = setup({ "chat.postMessage": (_p, n) => (n === 1 ? { ok: false, error: "channel_not_found" } : { ok: true, ts: "1.1" }) });
      withToken(s);
      s.store.set("account:acc1:bot", BOT);
      const sent = await s.slack.sendReply!(withBot, msg, "listo", { ...agent, avatarUrl: null });
      const post = s.reqs.filter((r) => r.method === "chat.postMessage");
      expect(post.map((r) => r.auth)).toEqual([`Bearer ${BOT}`, `Bearer ${TOKEN}`]);
      expect(post[0].params.icon_emoji).toBe(":robot_face:");
      const { blocks, ...rest } = post[1].params;
      expect(rest).toEqual({ channel: "C1", thread_ts: "1700000001.000000", text: "listo" });
      expect(JSON.parse(blocks)).toEqual([
        { type: "section", text: { type: "mrkdwn", text: "listo" } },
        { type: "context", elements: [{ type: "mrkdwn", text: "Enviado con <@UBOT>" }] },
      ]);
      expect(sent && sent.text).toBe("listo");
    });

    test("otros errores del bot no caen al token del usuario", async () => {
      const s = setup({ "chat.postMessage": () => ({ ok: false, error: "msg_too_long" }) });
      withToken(s);
      s.store.set("account:acc1:bot", BOT);
      await expect(s.slack.sendReply!(withBot, msg, "x", agent)).rejects.toThrow(/demasiado largo/);
      expect(s.reqs.filter((r) => r.method === "chat.postMessage")).toHaveLength(1);
    });

    test("sin bot: firma personalizada desde tu cuenta", async () => {
      const s = setup({ "chat.postMessage": () => ({ ok: true, ts: "1.1" }) });
      withToken(s);
      await s.slack.sendReply!(account, msg, "listo", { ...agent, signature: "Nani · agente de J" });
      const post = s.reqs.filter((r) => r.method === "chat.postMessage");
      expect(post).toHaveLength(1);
      expect(post[0].auth).toBe(`Bearer ${TOKEN}`);
      expect(post[0].params.text).toBe("listo");
      expect(JSON.parse(post[0].params.blocks)[1].elements[0].text).toBe("Nani · agente de J");
    });

    test("texto muy largo para un bloque: va plano con la nota al final", async () => {
      const s = setup({ "chat.postMessage": () => ({ ok: true, ts: "1.1" }) });
      withToken(s);
      const long = "a".repeat(3001);
      await s.slack.sendReply!(account, msg, long, agent);
      const post = s.reqs.filter((r) => r.method === "chat.postMessage");
      expect(post[0].params.blocks).toBeUndefined();
      expect(post[0].params.text).toBe(`${long}\n\n_Enviado con Self Manager_`);
    });

    test("lo que publicó el bot del agente cuenta como tuyo en la conversación", async () => {
      const s = setup({
        "conversations.replies": () => ({
          ok: true,
          messages: [
            { ts: "100.000001", user: "UALICE", text: "pregunta", thread_ts: "100.000001" },
            { ts: "100.000002", bot_id: "BAG", subtype: "bot_message", username: "Nani", text: "respuesta del agente", thread_ts: "100.000001" },
            { ts: "100.000003", bot_id: "BAG", subtype: "bot_message", bot_profile: { name: "deploybot" }, text: "otro uso de la misma app", thread_ts: "100.000001" },
          ],
        }),
      });
      withToken(s);
      const ref = { accountId: "acc1", key: "acc1:C1:100.000001", kind: "thread" as const, threadKey: "C1:100.000001", placeId: "acc1:C1" };
      const out = await s.slack.conversation!(withBot, ref, 20);
      expect(out.map((x) => [x.text, x.author, !!x.mine, !!x.bot])).toEqual([
        ["pregunta", expect.any(String), false, false],
        ["respuesta del agente", "Nani", true, false],
        ["otro uso de la misma app", "deploybot", false, true],
      ]);
    });
  });

  test("429: espera Retry-After una vez y reintenta", async () => {
    const s = setup({
      "users.conversations": (_p, n) =>
        n === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "0" } }) : fx("channels-page2.json"),
    });
    withToken(s);
    const places = await s.slack.listPlaces(account);
    expect(places).toHaveLength(1);
    expect(s.reqs.filter((r) => r.method === "users.conversations")).toHaveLength(2);
  });

  test("429 persistente falla tras un solo reintento", async () => {
    const s = setup({ "users.conversations": () => new Response("{}", { status: 429, headers: { "retry-after": "0" } }) });
    withToken(s);
    await expect(s.slack.listPlaces(account)).rejects.toThrow(/429/);
    expect(s.reqs.filter((r) => r.method === "users.conversations")).toHaveLength(2);
  });

  test("el token nunca aparece en los errores", async () => {
    const failures: Array<() => Promise<unknown>> = [];
    const mk = (h: Record<string, Handler>) => {
      const s = setup(h);
      withToken(s);
      return s;
    };
    const bad = { ok: false, error: `invalid_auth ${TOKEN}` };
    const boom = { "users.conversations": () => bad, "conversations.history": () => bad, "chat.postMessage": () => bad };
    let s = mk(boom);
    failures.push(() => s.slack.listPlaces(account));
    failures.push(() => s.slack.fetchNew(account, [{ id: "acc1:C1", accountId: "acc1", name: "x", kind: "channel" }], { value: null }));
    failures.push(() => s.slack.sendReply!(account, { id: "a:C1:1", accountId: "acc1", placeId: null, author: "", text: "", at: "", url: "", threadKey: "C1:1" }, "x"));
    failures.push(() => setup({ "auth.test": () => bad }).slack.connect("acc1", "sp1", { token: TOKEN }));
    failures.push(() => setup({ "auth.test": () => new Response(`<html>${TOKEN}</html>`, { status: 502 }) }).slack.connect("acc1", "sp1", { token: TOKEN }));
    const net = setup({});
    (net.ctx as { fetch: unknown }).fetch = async () => {
      throw new Error(`connect failed ${TOKEN}`);
    };
    failures.push(() => createSlackConnector(net.ctx).connect("acc1", "sp1", { token: TOKEN }));
    failures.push(() => setup({}).slack.connect("acc1", "sp1", { token: TOKEN.replace("xoxp", "xoxb") }));
    for (const f of failures) {
      let err: unknown;
      try {
        await f();
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect(String((err as Error).message)).not.toContain("secret-token");
    }
  });
  test("sentByMe: respuesta propia en hilo sin mención se devuelve; mensaje propio de canal sin hilo ni mención se omite", async () => {
    const tReply = ts(200), tTop = ts(100), parent = "1700000000.000100";
    const hit = (t: string, text: string, extra = "") => ({
      ts: t, user: "UME", text, channel: { id: "C1", name: "scrapers" },
      permalink: `https://acme.slack.com/archives/C1/p${t.replace(".", "")}${extra}`,
    });
    const s = setup({
      "search.messages": () => ({
        ok: true,
        messages: { matches: [hit(tReply, "listo, ya lo arreglé", `?thread_ts=${parent}&cid=C1`), hit(tTop, "listo, desplegado")] },
      }),
      "conversations.info": () => ({ ok: true, channel: { id: "C1", name: "scrapers" } }),
    });
    withToken(s);
    const r = await s.slack.sentByMe!(account, { value: ts(86400 - 10) });
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]).toMatchObject({ kind: "thread", text: "listo, ya lo arreglé", threadKey: `C1:${parent}` });
    expect(r.cursor.value).toBe(tTop);
    expect(s.reqs.some((x) => x.method === "chat.postMessage")).toBe(false);
  });

  describe("downloadFile", () => {
    const file = { id: "F1", name: "a.png", mimetype: "image/png", url: "https://files.slack.com/files-pri/T1-F1/a.png", thumb: "https://files.slack.com/files-tmb/T1-F1/a_720.png" };
    const withFetch = (fn: (url: string, init: RequestInit) => Response) => {
      const s = setup({});
      withToken(s);
      const seen: { url: string; auth: string | null }[] = [];
      const slack = createSlackConnector({ ...s.ctx, fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url: String(url), auth: (init.headers as Record<string, string>).authorization ?? null });
        return fn(String(url), init);
      }) as unknown as typeof fetch });
      return { slack, seen };
    };

    test("baja la miniatura o el original con el token", async () => {
      const { slack, seen } = withFetch(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }));
      const r = await slack.downloadFile!(account, file, true);
      expect([...r.bytes]).toEqual([1, 2, 3]);
      expect(r.mimetype).toBe("image/png");
      expect(seen[0]).toEqual({ url: file.thumb, auth: `Bearer ${TOKEN}` });
      await slack.downloadFile!(account, file, false);
      expect(seen[1].url).toBe(file.url);
    });

    test("sin files:read Slack redirige al login: error claro", async () => {
      const { slack } = withFetch(() => new Response("", { status: 302, headers: { location: "https://acme.slack.com/?redir=x", "content-type": "text/html" } }));
      await expect(slack.downloadFile!(account, file, false)).rejects.toThrow(FILES_SCOPE_MESSAGE);
    });

    test("nunca manda el token fuera de Slack", async () => {
      const { slack, seen } = withFetch(() => new Response(new Uint8Array([1])));
      await expect(slack.downloadFile!(account, { ...file, url: "https://evil.example/a.png", thumb: undefined }, false)).rejects.toThrow();
      expect(seen).toHaveLength(0);
    });
  });
});
