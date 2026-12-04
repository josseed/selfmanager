import { describe, expect, test } from "bun:test";
import { createGmailConnector, pkceChallenge } from "../src/connectors/gmail";
import type { ConnectorContext } from "../src/connectors/types";
import type { Account } from "../src/model";

const enc = (s: string) => Buffer.from(s).toString("base64url");
const idToken = (email: string) => `x.${enc(JSON.stringify({ email }))}.y`;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

function fake(handler: Handler, browser?: (authUrl: URL) => void) {
  const store = new Map<string, string>();
  const calls: { url: URL; init: RequestInit }[] = [];
  const ctx: ConnectorContext = {
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k),
    },
    fetch: (async (input: any, init: RequestInit = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      calls.push({ url, init });
      return handler(url, init);
    }) as typeof fetch,
    openUrl: async (u) => {
      browser?.(new URL(u));
    },
  };
  return { ctx, store, calls };
}

const acct = (id: string, email: string): Account => ({ id, spaceId: "s", kind: "google", name: email, me: email });

function msg(id: string, o: { labels?: string[]; from?: string; to?: string; extra?: Record<string, string>; thread?: string } = {}) {
  const h = (n: string, v: string) => ({ name: n, value: v });
  return {
    id,
    threadId: o.thread ?? `th-${id}`,
    labelIds: o.labels ?? ["INBOX"],
    snippet: "hola &amp; chao",
    internalDate: "1700000000000",
    payload: {
      headers: [
        h("From", o.from ?? "Ana <ana@example.com>"),
        h("To", o.to ?? "yo@example.com"),
        h("Subject", "Asunto"),
        h("Message-ID", `<${id}@mail>`),
        ...Object.entries(o.extra ?? {}).map(([k, v]) => h(k, v)),
      ],
    },
  };
}

/** Handler that serves a mailbox of messages plus a refresh endpoint. */
function mailbox(messages: ReturnType<typeof msg>[], opts: { history?: (u: URL) => Response } = {}): Handler {
  return (url) => {
    if (url.host === "oauth2.googleapis.com") return json({ access_token: "at", expires_in: 3600 });
    const p = url.pathname.replace("/gmail/v1/users/me", "");
    if (p === "/profile") return json({ historyId: "500" });
    if (p === "/history") return opts.history ? opts.history(url) : json({ historyId: "600" });
    if (p === "/messages") return json({ messages: messages.map((m) => ({ id: m.id })) });
    const m = p.match(/^\/messages\/(.+)$/);
    if (m) {
      const found = messages.find((x) => x.id === m[1]);
      return found ? json(found) : json({}, 404);
    }
    return json({}, 404);
  };
}

async function seed(f: ReturnType<typeof fake>, a: Account) {
  await f.ctx.secrets.set("connector:google", JSON.stringify({ clientId: "cid", clientSecret: "sec" }));
  await f.ctx.secrets.set(`account:${a.id}`, JSON.stringify({ refresh_token: `rt-${a.id}` }));
}

describe("connect (OAuth loopback + PKCE)", () => {
  test("authUrl, state, PKCE, intercambio y solo el refresh token se guarda", async () => {
    const seen: URLSearchParams[] = [];
    let auth!: URL;
    let page = "";
    const f = fake(
      (url, init) => {
        if (url.pathname === "/token") {
          seen.push(new URLSearchParams(String(init.body)));
          return json({ access_token: "at", refresh_token: "rt-secret", expires_in: 3600, id_token: idToken("yo@example.com") });
        }
        return json({}, 404);
      },
      (u) => {
        auth = u;
        const redirect = u.searchParams.get("redirect_uri")!;
        // a wrong state is ignored, then the right one completes the flow
        void fetch(`${redirect}/?code=bad&state=nope`).then(() =>
          fetch(`${redirect}/?code=the-code&state=${u.searchParams.get("state")}`).then(async (r) => (page = await r.text()))
        );
      }
    );
    const c = createGmailConnector(f.ctx);
    const account = await c.connect("a1", "s1", { clientId: "cid", clientSecret: "sec" });

    expect(account).toMatchObject({ id: "a1", spaceId: "s1", kind: "google", name: "yo@example.com", me: "yo@example.com" });
    expect(auth.origin + auth.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const sp = auth.searchParams;
    expect(sp.get("client_id")).toBe("cid");
    expect(sp.get("code_challenge_method")).toBe("S256");
    expect(sp.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(sp.get("scope")).toContain("gmail.readonly");
    expect(sp.get("scope")).toContain("gmail.send");
    expect(sp.get("scope")).toContain("openid");

    expect(seen).toHaveLength(1);
    const body = seen[0]!;
    expect(body.get("code")).toBe("the-code");
    expect(await pkceChallenge(body.get("code_verifier")!)).toBe(sp.get("code_challenge")!);
    await Bun.sleep(20);
    expect(page).toContain("Listo, puedes volver a Self Manager");

    expect(JSON.parse(f.store.get("account:a1")!)).toEqual({ refresh_token: "rt-secret" });
    expect(JSON.parse(f.store.get("connector:google")!)).toEqual({ clientId: "cid", clientSecret: "sec" });
    // the loopback server is closed
    await expect(fetch(`${sp.get("redirect_uri")}/`)).rejects.toThrow();
  });

  test("reutiliza los campos de app guardados; dos cuentas son independientes", async () => {
    const seen: URLSearchParams[] = [];
    let n = 0;
    const emails = ["uno@example.com", "dos@example.com"];
    const f = fake(
      async (_url, init) => {
        seen.push(new URLSearchParams(String(init.body)));
        return json({ access_token: "at", refresh_token: `rt-${n}`, id_token: idToken(emails[n++]!) });
      },
      (u) => void fetch(`${u.searchParams.get("redirect_uri")}/?code=c&state=${u.searchParams.get("state")}`)
    );
    const c = createGmailConnector(f.ctx);
    const a1 = await c.connect("a1", "s", { clientId: "cid", clientSecret: "sec" });
    const a2 = await c.connect("a2", "s", { clientId: "", clientSecret: "" });
    expect(seen[1]!.get("client_id")).toBe("cid");
    expect(seen[1]!.get("client_secret")).toBe("sec");
    expect([a1.name, a2.name]).toEqual(emails);
    expect(JSON.parse(f.store.get("account:a1")!).refresh_token).toBe("rt-0");
    expect(JSON.parse(f.store.get("account:a2")!).refresh_token).toBe("rt-1");
  });

  test("sin credenciales de app falla en español", async () => {
    const c = createGmailConnector(fake(() => json({})).ctx);
    await expect(c.connect("a1", "s", { clientId: "", clientSecret: "" })).rejects.toThrow(/Client ID/);
  });

  test("access_denied da un error claro y cierra el servidor", async () => {
    let redirect = "";
    const f = fake(
      () => json({}),
      (u) => {
        redirect = u.searchParams.get("redirect_uri")!;
        void fetch(`${redirect}/?error=access_denied&state=${u.searchParams.get("state")}`);
      }
    );
    await expect(createGmailConnector(f.ctx).connect("a1", "s", { clientId: "c", clientSecret: "s" })).rejects.toThrow(/Cancelaste/);
    await expect(fetch(`${redirect}/`)).rejects.toThrow();
  });
});

describe("disconnect", () => {
  test("revoca y borra el secreto, aunque la revocación falle", async () => {
    const f = fake(() => {
      throw new Error("red");
    });
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    await createGmailConnector(f.ctx).disconnect(a);
    expect(f.store.has("account:a1")).toBe(false);
    expect(f.store.has("connector:google")).toBe(true);
    expect(f.calls[0]!.url.pathname).toBe("/revoke");
  });
});

describe("listPlaces", () => {
  test("INBOX + etiquetas de usuario", async () => {
    const f = fake((url) =>
      url.host === "oauth2.googleapis.com"
        ? json({ access_token: "at" })
        : json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_1", name: "Clientes", type: "user" }] })
    );
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    const places = await createGmailConnector(f.ctx).listPlaces(a);
    expect(places).toEqual([
      { id: "a1:INBOX", accountId: "a1", name: "Bandeja de entrada", kind: "inbox" },
      { id: "a1:Label_1", accountId: "a1", name: "Clientes", kind: "label" },
    ]);
  });
});

describe("fetchNew", () => {
  const a = acct("a1", "yo@example.com");
  const inbox = [{ id: "a1:INBOX", accountId: "a1", name: "Bandeja", kind: "inbox" as const }];

  test("cursor nulo: messages.list newer_than:1d, guarda historyId, salta mis mensajes", async () => {
    const f = fake(mailbox([msg("m1"), msg("m2", { from: "Yo <yo@example.com>" }), msg("m3", { labels: ["SENT"] })]));
    await seed(f, a);
    const r = await createGmailConnector(f.ctx).fetchNew(a, inbox, { value: null });
    expect(r.messages.map((m) => m.id)).toEqual(["a1:m1"]);
    expect(JSON.parse(r.cursor.value!)).toEqual({ historyId: "500" });
    const list = f.calls.find((c) => c.url.pathname.endsWith("/messages"))!.url;
    expect(list.searchParams.get("q")).toContain("newer_than:1d");
    expect(list.searchParams.get("maxResults")).toBe("50");
    expect(r.messages[0]).toMatchObject({
      author: "Ana",
      threadKey: "th-m1",
      placeId: "a1:INBOX",
      url: "https://mail.google.com/mail/u/yo%40example.com/#all/th-m1",
    });
    expect(r.messages[0]!.text).toContain("hola & chao");
  });

  test("con cursor usa History y avanza el cursor", async () => {
    const f = fake(
      mailbox([msg("m9")], {
        history: (u) => {
          expect(u.searchParams.get("startHistoryId")).toBe("400");
          expect(u.searchParams.get("labelId")).toBe("INBOX");
          return json({ historyId: "650", history: [{ messagesAdded: [{ message: { id: "m9" } }] }] });
        },
      })
    );
    await seed(f, a);
    const r = await createGmailConnector(f.ctx).fetchNew(a, inbox, { value: JSON.stringify({ historyId: "400" }) });
    expect(r.messages.map((m) => m.id)).toEqual(["a1:m9"]);
    expect(JSON.parse(r.cursor.value!).historyId).toBe("650");
    expect(f.calls.some((c) => c.url.pathname.endsWith("/messages"))).toBe(false);
  });

  test("History 404 (vencido) cae al camino de cursor nulo", async () => {
    const f = fake(mailbox([msg("m1")], { history: () => json({ error: {} }, 404) }));
    await seed(f, a);
    const r = await createGmailConnector(f.ctx).fetchNew(a, inbox, { value: JSON.stringify({ historyId: "1" }) });
    expect(r.messages.map((m) => m.id)).toEqual(["a1:m1"]);
    expect(JSON.parse(r.cursor.value!).historyId).toBe("500");
  });
});

describe("directToMe", () => {
  const a = acct("a1", "yo@example.com");
  test("solo bandeja, To directo, sin promociones ni List-Unsubscribe", async () => {
    const all = [
      msg("ok"),
      msg("cc", { to: "otro@example.com", extra: { Cc: "yo@example.com" } }),
      msg("promo", { labels: ["INBOX", "CATEGORY_PROMOTIONS"] }),
      msg("upd", { labels: ["INBOX", "CATEGORY_UPDATES"] }),
      msg("bulk", { extra: { "List-Unsubscribe": "<mailto:x@y.z>" } }),
      msg("notinbox", { labels: ["Label_1"] }),
      msg("mine", { from: "yo@example.com" }),
      msg("multi", { to: "Otro <otro@example.com>, Yo <YO@example.com>" }),
    ];
    const f = fake(mailbox(all));
    await seed(f, a);
    const r = await createGmailConnector(f.ctx).directToMe(a, { value: null });
    expect(r.messages.map((m) => m.id).sort()).toEqual(["a1:multi", "a1:ok"]);
    expect(r.messages[0]!.placeId).toBe("a1:INBOX");
  });
});

describe("thread", () => {
  test("oldest first, solo texto, snippet como respaldo", async () => {
    const fixture = await Bun.file(new URL("./fixtures/gmail/thread.json", import.meta.url)).json();
    const f = fake((url) => (url.host === "oauth2.googleapis.com" ? json({ access_token: "at" }) : json(fixture)));
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    const c = createGmailConnector(f.ctx);
    const out = await c.thread(a, { id: "a1:m2", accountId: "a1", placeId: null, author: "", text: "", at: "", url: "", threadKey: "t1" });
    expect(out.map((m) => m.id)).toEqual(["a1:m1", "a1:m2"]);
    expect(out[0]!.text).toBe("Primero & mas");
    expect(out[1]!.text).toBe("Segundo mensaje, texto plano");
    expect(out[1]!.author).toBe("Ana Pérez");
  });
});

describe("sendReply", () => {
  test("como agente: sale desde tu correo, firmado al final", async () => {
    const orig = msg("m1");
    const f = fake((url) => {
      if (url.host === "oauth2.googleapis.com") return json({ access_token: "at" });
      if (url.pathname.endsWith("/messages/send")) return json({ id: "sent" });
      return json(orig);
    });
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    const c = createGmailConnector(f.ctx);
    const inReplyTo = { id: "a1:m1", accountId: "a1", placeId: null, author: "Ana", text: "", at: "", url: "", threadKey: "th-m1" };
    await c.sendReply!(a, inReplyTo, "Lo reviso.", { name: "Nani", signature: null, byDefault: false });
    const send = f.calls.find((x) => x.url.pathname.endsWith("/messages/send"))!;
    const raw = Buffer.from(JSON.parse(String(send.init.body)).raw, "base64url").toString();
    const payload = raw.split("\r\n\r\n")[1]!;
    expect(Buffer.from(payload.replace(/\r\n/g, ""), "base64").toString()).toBe("Lo reviso.\n\n—\nEnviado con Self Manager");
  });

  test("RFC 2822: In-Reply-To, References, Re:, To y threadId", async () => {
    const orig = msg("m1", { extra: { References: "<old@mail>" } });
    const f = fake((url) => {
      if (url.host === "oauth2.googleapis.com") return json({ access_token: "at" });
      if (url.pathname.endsWith("/messages/send")) return json({ id: "sent" });
      return json(orig);
    });
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    const c = createGmailConnector(f.ctx);
    const inReplyTo = { id: "a1:m1", accountId: "a1", placeId: null, author: "Ana", text: "", at: "", url: "", threadKey: "th-m1" };
    await c.sendReply!(a, inReplyTo, "Gracias, lo reviso.\r\nBcc: x@y.z");
    const send = f.calls.find((x) => x.url.pathname.endsWith("/messages/send"))!;
    expect(send.init.method).toBe("POST");
    const body = JSON.parse(String(send.init.body));
    expect(body.threadId).toBe("th-m1");
    const raw = Buffer.from(body.raw, "base64url").toString();
    const [head, payload] = raw.split("\r\n\r\n");
    expect(head).toContain("To: Ana <ana@example.com>");
    expect(head).toContain("Subject: Re: Asunto");
    expect(head).toContain("In-Reply-To: <m1@mail>");
    expect(head).toContain("References: <old@mail> <m1@mail>");
    expect(head).not.toContain("Bcc:");
    expect(Buffer.from(payload!.replace(/\r\n/g, ""), "base64").toString()).toContain("Gracias, lo reviso.");
  });
});

describe("tokens", () => {
  test("401 refresca una vez y reintenta; el token se reutiliza", async () => {
    let refreshes = 0;
    let first = true;
    const f = fake((url, init) => {
      if (url.host === "oauth2.googleapis.com") {
        refreshes++;
        return json({ access_token: `at${refreshes}`, expires_in: 3600 });
      }
      const auth = (init.headers as Record<string, string>).authorization;
      if (first) {
        first = false;
        return json({}, 401);
      }
      expect(auth).toBe("Bearer at2");
      return json({ labels: [] });
    });
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    const c = createGmailConnector(f.ctx);
    await c.listPlaces(a);
    await c.listPlaces(a);
    expect(refreshes).toBe(2);
  });

  test("invalid_grant pide reconectar la cuenta", async () => {
    const f = fake(() => json({ error: "invalid_grant" }, 400));
    const a = acct("a1", "yo@example.com");
    await seed(f, a);
    await expect(createGmailConnector(f.ctx).listPlaces(a)).rejects.toThrow(/Vuelve a conectar/);
  });

  test("cada cuenta usa su propio refresh token", async () => {
    const used: string[] = [];
    const f = fake((url, init) => {
      if (url.host === "oauth2.googleapis.com") {
        used.push(new URLSearchParams(String(init.body)).get("refresh_token")!);
        return json({ access_token: "at" });
      }
      return json({ labels: [] });
    });
    const a = acct("a1", "uno@example.com");
    const b = acct("a2", "dos@example.com");
    await seed(f, a);
    await seed(f, b);
    const c = createGmailConnector(f.ctx);
    await c.listPlaces(a);
    await c.listPlaces(b);
    expect(used).toEqual(["rt-a1", "rt-a2"]);
  });
});
