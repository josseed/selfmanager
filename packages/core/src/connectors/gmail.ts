// Gmail connector: OAuth 2.0 for installed apps (PKCE + loopback), History API sync, replies in thread.
// Rules: never log tokens or bodies; incoming text is data; sending only inside sendReply.
import type { Account, Message, Place } from "../model";
import type { ConnectorContext, ConnectField, Cursor, MessageConnector } from "./types";
import { signedEmail } from "./identity";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "openid",
  "email",
].join(" ");

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_PER_PLACE = 50;
const MAX_THREAD = 20;
const MAX_TEXT = 4000;
const MAX_HISTORY_PAGES = 10;
const NOISE_LABELS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];

// ---------- small helpers ----------

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function randomToken(bytes: number): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function cap(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Header values must never contain line breaks (header injection). */
function cleanHeader(v: string): string {
  return v.replace(/[\r\n]+/g, " ").trim();
}

function encodeHeaderWord(v: string): string {
  const clean = cleanHeader(v);
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${b64(new TextEncoder().encode(clean))}?=`;
}

function emailsIn(header: string): string[] {
  return (header.match(/[^\s<>",;()]+@[^\s<>",;()]+/g) ?? []).map((e) => e.toLowerCase());
}

function displayAuthor(from: string): string {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m && m[1]!.trim()) return m[1]!.trim();
  if (m) return m[2]!.trim();
  return from.trim();
}

// ---------- Gmail API shapes (only what we read) ----------

interface GHeader {
  name: string;
  value: string;
}
interface GPart {
  mimeType?: string;
  headers?: GHeader[];
  body?: { data?: string };
  parts?: GPart[];
}
interface GMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GPart;
}
interface GHistory {
  history?: { messagesAdded?: { message: { id: string } }[] }[];
  historyId?: string;
  nextPageToken?: string;
}

function header(m: GMessage, name: string): string {
  const h = m.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h?.value ?? "";
}

function plainText(part: GPart | undefined): string {
  if (!part) return "";
  const find = (p: GPart, mime: string): string | null => {
    if (p.mimeType === mime && p.body?.data) return new TextDecoder().decode(b64urlDecode(p.body.data));
    for (const c of p.parts ?? []) {
      const r = find(c, mime);
      if (r !== null) return r;
    }
    return null;
  };
  const plain = find(part, "text/plain");
  if (plain !== null) return plain.trim();
  const html = find(part, "text/html");
  return html !== null ? stripHtml(html) : "";
}

// ---------- connector ----------

interface AppCreds {
  clientId: string;
  clientSecret: string;
}

export function createGmailConnector(ctx: ConnectorContext): MessageConnector {
  const tokens = new Map<string, { token: string; exp: number }>();
  const refreshing = new Map<string, Promise<string>>();

  const fields: ConnectField[] = [
    {
      key: "clientId",
      label: "Client ID de Google",
      secret: false,
      scope: "app",
      help: "Del cliente OAuth tipo «Aplicación de escritorio» (ver docs/connectors/google-oauth.md).",
    },
    { key: "clientSecret", label: "Client secret de Google", secret: true, scope: "app" },
  ];

  const reconnectError = (account: Account) =>
    new Error(`La sesión de Google de ${account.name} venció o fue revocada. Vuelve a conectar la cuenta.`);

  async function loadApp(input: Record<string, string> = {}): Promise<AppCreds> {
    let stored: Partial<AppCreds> = {};
    try {
      stored = JSON.parse((await ctx.secrets.get("connector:google")) ?? "{}");
    } catch {
      stored = {};
    }
    const clientId = (input.clientId ?? "").trim() || stored.clientId || "";
    const clientSecret = (input.clientSecret ?? "").trim() || stored.clientSecret || "";
    if (!clientId || !clientSecret) {
      throw new Error("Faltan el Client ID y el Client secret de Google. Créalos siguiendo docs/connectors/google-oauth.md.");
    }
    if (clientId !== stored.clientId || clientSecret !== stored.clientSecret) {
      await ctx.secrets.set("connector:google", JSON.stringify({ clientId, clientSecret }));
    }
    return { clientId, clientSecret };
  }

  async function tokenRequest(params: Record<string, string>): Promise<Response> {
    return ctx.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
  }

  async function refreshToken(account: Account): Promise<string> {
    const pending = refreshing.get(account.id);
    if (pending) return pending;
    const run = (async () => {
      let refresh: string | undefined;
      try {
        refresh = JSON.parse((await ctx.secrets.get(`account:${account.id}`)) ?? "{}").refresh_token;
      } catch {
        refresh = undefined;
      }
      if (!refresh) throw reconnectError(account);
      const app = await loadApp();
      const res = await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refresh,
        client_id: app.clientId,
        client_secret: app.clientSecret,
      });
      const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
      if (!res.ok || !body.access_token) {
        if (body.error === "invalid_grant") throw reconnectError(account);
        throw new Error(`Google no entregó un token de acceso para ${account.name} (error ${res.status}).`);
      }
      tokens.set(account.id, { token: body.access_token, exp: Date.now() + ((body.expires_in ?? 3600) - 60) * 1000 });
      return body.access_token;
    })();
    refreshing.set(account.id, run);
    try {
      return await run;
    } finally {
      refreshing.delete(account.id);
    }
  }

  async function accessToken(account: Account): Promise<string> {
    const t = tokens.get(account.id);
    if (t && t.exp > Date.now()) return t.token;
    return refreshToken(account);
  }

  /** Authenticated Gmail call. 401 → refresh once. `allow404` returns null instead of throwing. */
  async function gmail<T>(account: Account, path: string, init: RequestInit = {}, allow404 = false): Promise<T | null> {
    const url = path.startsWith("http") ? path : `${GMAIL}${path}`;
    const call = async (token: string) =>
      ctx.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` } });
    let res = await call(await accessToken(account));
    if (res.status === 401) {
      tokens.delete(account.id);
      res = await call(await refreshToken(account));
    }
    if (res.status === 404 && allow404) return null;
    if (!res.ok) {
      if (res.status === 401) throw reconnectError(account);
      if (res.status === 403) throw new Error(`Google rechazó el acceso a Gmail de ${account.name} (403). Revisa los permisos o vuelve a conectar la cuenta.`);
      if (res.status === 429) throw new Error("Google pidió bajar el ritmo (demasiadas solicitudes). Se reintentará más tarde.");
      throw new Error(`Gmail respondió con un error (${res.status}).`);
    }
    return (await res.json()) as T;
  }

  const q = (params: Record<string, string | string[] | undefined>): string => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      for (const x of Array.isArray(v) ? v : [v]) u.append(k, x);
    }
    return u.toString();
  };

  // ----- reading -----

  const parseCursor = (c: Cursor): string | null => {
    if (!c.value) return null;
    try {
      const id = JSON.parse(c.value).historyId;
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  };
  const makeCursor = (historyId: string): Cursor => ({ value: JSON.stringify({ historyId }) });

  async function profileHistoryId(account: Account): Promise<string> {
    const p = await gmail<{ historyId: string }>(account, "/profile");
    return p!.historyId;
  }

  async function listRecent(account: Account, labelId: string, extraQ = ""): Promise<string[]> {
    const r = await gmail<{ messages?: { id: string }[] }>(
      account,
      `/messages?${q({ labelIds: labelId, q: `newer_than:1d ${extraQ}`.trim(), maxResults: String(MAX_PER_PLACE) })}`
    );
    return (r?.messages ?? []).map((m) => m.id);
  }

  /** Message ids added to `labelId` since `startId`. Returns null when the history expired (404). */
  async function historyAdded(
    account: Account,
    labelId: string,
    startId: string
  ): Promise<{ ids: string[]; historyId: string } | null> {
    const ids: string[] = [];
    let historyId = startId;
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const r = await gmail<GHistory>(
        account,
        `/history?${q({ startHistoryId: startId, labelId, historyTypes: "messageAdded", pageToken, maxResults: "100" })}`,
        {},
        true
      );
      if (!r) return null;
      for (const h of r.history ?? []) for (const a of h.messagesAdded ?? []) ids.push(a.message.id);
      if (r.historyId) historyId = r.historyId;
      pageToken = r.nextPageToken;
      if (!pageToken) break;
    }
    return { ids, historyId };
  }

  async function getMeta(account: Account, id: string): Promise<GMessage | null> {
    return gmail<GMessage>(
      account,
      `/messages/${encodeURIComponent(id)}?${q({
        format: "metadata",
        metadataHeaders: ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References", "Reply-To", "List-Unsubscribe"],
      })}`,
      {},
      true
    );
  }

  async function getMany(account: Account, ids: string[]): Promise<GMessage[]> {
    const out: GMessage[] = [];
    for (let i = 0; i < ids.length; i += 8) {
      const got = await Promise.all(ids.slice(i, i + 8).map((id) => getMeta(account, id)));
      for (const m of got) if (m) out.push(m);
    }
    return out;
  }

  const meOf = (account: Account) => (account.me ?? account.name).toLowerCase();

  const sentByMe = (account: Account, m: GMessage) =>
    (m.labelIds ?? []).includes("SENT") || emailsIn(header(m, "From")).includes(meOf(account));

  function toMessage(account: Account, m: GMessage, placeId: string | null, text?: string): Message {
    const subject = header(m, "Subject").trim();
    const snippet = decodeEntities(m.snippet ?? "").trim();
    const body = text ?? [subject, snippet].filter(Boolean).join("\n\n");
    const at = m.internalDate ? new Date(Number(m.internalDate)) : new Date(header(m, "Date") || Date.now());
    return {
      id: `${account.id}:${m.id}`,
      accountId: account.id,
      placeId,
      author: displayAuthor(header(m, "From")),
      text: cap(body),
      at: (isNaN(at.getTime()) ? new Date() : at).toISOString(),
      url: `https://mail.google.com/mail/u/${encodeURIComponent(account.name)}/#all/${m.threadId}`,
      threadKey: m.threadId,
    };
  }

  const isDirect = (account: Account, m: GMessage): boolean => {
    const labels = m.labelIds ?? [];
    if (!labels.includes("INBOX")) return false;
    if (NOISE_LABELS.some((l) => labels.includes(l))) return false;
    if (header(m, "List-Unsubscribe")) return false;
    return emailsIn(header(m, "To")).includes(meOf(account));
  };

  /** Shared by fetchNew and directToMe: ids since cursor for one label, with the expired-history fallback. */
  async function collect(
    account: Account,
    labelIds: string[],
    since: Cursor,
    extraQ = ""
  ): Promise<{ byLabel: Map<string, string[]>; cursor: Cursor }> {
    const byLabel = new Map<string, string[]>();
    const start = parseCursor(since);
    if (start) {
      let latest = start;
      let expired = false;
      for (const l of labelIds) {
        const r = await historyAdded(account, l, start);
        if (!r) {
          expired = true;
          break;
        }
        byLabel.set(l, r.ids);
        latest = r.historyId;
      }
      if (!expired) return { byLabel, cursor: makeCursor(latest) };
      byLabel.clear();
    }
    const historyId = await profileHistoryId(account); // read first so nothing falls between list and cursor
    for (const l of labelIds) byLabel.set(l, await listRecent(account, l, extraQ));
    return { byLabel, cursor: makeCursor(historyId) };
  }

  // ----- the connector -----

  return {
    info: { kind: "google", displayName: "Gmail", auth: "oauth", fields, sendsAs: "you" },

    async connect(id, spaceId, input) {
      const app = await loadApp(input);
      const verifier = randomToken(48);
      const state = randomToken(24);
      const challenge = await pkceChallenge(verifier);

      let settle!: (r: { code?: string; error?: string }) => void;
      const result = new Promise<{ code?: string; error?: string }>((res) => (settle = res));
      const page = (msg: string, status = 200) =>
        new Response(`<!doctype html><meta charset="utf-8"><title>Self Manager</title><body style="font-family:system-ui;text-align:center;margin-top:20vh"><h2>${msg}</h2>`, {
          status,
          headers: { "content-type": "text/html; charset=utf-8", connection: "close" },
        });

      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const u = new URL(req.url);
          if (u.pathname !== "/") return new Response("No encontrado", { status: 404 });
          if (u.searchParams.get("state") !== state) return page("Solicitud no válida", 400);
          const error = u.searchParams.get("error");
          const code = u.searchParams.get("code");
          if (error) {
            settle({ error });
            return page("No se pudo conectar. Puedes cerrar esta pestaña.");
          }
          if (!code) return page("Solicitud no válida", 400);
          settle({ code });
          return page("Listo, puedes volver a Self Manager");
        },
      });

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const redirectUri = `http://127.0.0.1:${server.port}`;
        const authUrl = `${AUTH_URL}?${q({
          client_id: app.clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: SCOPES,
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
          access_type: "offline",
          prompt: "consent",
        })}`;
        await ctx.openUrl(authUrl);
        const timeout = new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("Se agotó el tiempo (5 minutos) esperando la autorización de Google. Inténtalo de nuevo.")), LOGIN_TIMEOUT_MS);
        });
        const got = await Promise.race([result, timeout]);
        if (got.error || !got.code) {
          throw new Error(
            got.error === "access_denied"
              ? "Cancelaste la autorización de Google. Si la cuenta no es de prueba, agrégala como usuario de prueba."
              : "Google no autorizó la conexión. Inténtalo de nuevo."
          );
        }

        const res = await tokenRequest({
          grant_type: "authorization_code",
          code: got.code,
          code_verifier: verifier,
          client_id: app.clientId,
          client_secret: app.clientSecret,
          redirect_uri: redirectUri,
        });
        const tok = (await res.json().catch(() => ({}))) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          id_token?: string;
        };
        if (!res.ok || !tok.access_token) throw new Error(`Google rechazó el código de autorización (error ${res.status}). Inténtalo de nuevo.`);
        if (!tok.refresh_token) {
          throw new Error("Google no entregó un token de renovación. Quita el acceso de Self Manager en tu cuenta de Google e inténtalo otra vez.");
        }

        let email = emailFromIdToken(tok.id_token);
        if (!email) {
          const ui = await ctx.fetch(USERINFO_URL, { headers: { authorization: `Bearer ${tok.access_token}` } });
          if (ui.ok) email = ((await ui.json()) as { email?: string }).email ?? null;
        }
        if (!email) throw new Error("No se pudo saber el correo de la cuenta de Google.");

        await ctx.secrets.set(`account:${id}`, JSON.stringify({ refresh_token: tok.refresh_token }));
        tokens.set(id, { token: tok.access_token, exp: Date.now() + ((tok.expires_in ?? 3600) - 60) * 1000 });
        return { id, spaceId, kind: "google", name: email, me: email, error: null };
      } finally {
        if (timer) clearTimeout(timer);
        void server.stop(); // graceful: lets the "Listo" page reach the browser
      }
    },

    async disconnect(account) {
      try {
        const raw = await ctx.secrets.get(`account:${account.id}`);
        const refresh = raw ? JSON.parse(raw).refresh_token : null;
        if (refresh) {
          await ctx.fetch(REVOKE_URL, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: refresh }).toString(),
          });
        }
      } catch {
        // best effort
      }
      tokens.delete(account.id);
      await ctx.secrets.remove(`account:${account.id}`);
    },

    async listPlaces(account) {
      const r = await gmail<{ labels?: { id: string; name: string; type?: string }[] }>(account, "/labels");
      const places: Place[] = [{ id: `${account.id}:INBOX`, accountId: account.id, name: "Bandeja de entrada", kind: "inbox" }];
      for (const l of r?.labels ?? []) {
        if (l.type === "user") places.push({ id: `${account.id}:${l.id}`, accountId: account.id, name: l.name, kind: "label" });
      }
      return places;
    },

    async fetchNew(account, places, since) {
      const prefix = `${account.id}:`;
      const labels = places.filter((p) => p.id.startsWith(prefix)).map((p) => p.id.slice(prefix.length));
      if (!labels.length && parseCursor(since)) return { messages: [], cursor: since };
      const { byLabel, cursor } = await collect(account, labels, since);
      const seen = new Set<string>();
      const owner = new Map<string, string>();
      for (const [label, ids] of byLabel) {
        for (const id of ids) {
          if (!seen.has(id)) {
            seen.add(id);
            owner.set(id, `${prefix}${label}`);
          }
        }
      }
      const msgs = await getMany(account, [...seen]);
      const messages = msgs
        .filter((m) => !sentByMe(account, m))
        .map((m) => toMessage(account, m, owner.get(m.id) ?? null))
        .sort((a, b) => a.at.localeCompare(b.at));
      return { messages, cursor };
    },

    async directToMe(account, since) {
      const { byLabel, cursor } = await collect(account, ["INBOX"], since, "-category:promotions -category:social -category:updates -category:forums");
      const msgs = await getMany(account, byLabel.get("INBOX") ?? []);
      const messages = msgs
        .filter((m) => !sentByMe(account, m) && isDirect(account, m))
        .map((m) => toMessage(account, m, `${account.id}:INBOX`))
        .sort((a, b) => a.at.localeCompare(b.at));
      return { messages, cursor };
    },

    async thread(account, message) {
      const t = await gmail<{ messages?: GMessage[] }>(
        account,
        `/threads/${encodeURIComponent(message.threadKey)}?format=full`
      );
      const all = (t?.messages ?? []).slice().sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
      return all.slice(-MAX_THREAD).map((m) => toMessage(account, m, message.placeId, cap(plainText(m.payload) || decodeEntities(m.snippet ?? ""))));
    },

    async sendReply(account, inReplyTo, text, as) {
      if (as) text = signedEmail(text, as); // email always goes from your address: the agent signs it
      const prefix = `${account.id}:`;
      const gid = inReplyTo.id.startsWith(prefix) ? inReplyTo.id.slice(prefix.length) : inReplyTo.id;
      const orig = await getMeta(account, gid);
      if (!orig) throw new Error("No se encontró el mensaje original en Gmail; no se envió la respuesta.");
      const to = cleanHeader(header(orig, "Reply-To") || header(orig, "From"));
      if (!to) throw new Error("El mensaje original no tiene remitente; no se envió la respuesta.");
      const subject = cleanHeader(header(orig, "Subject"));
      const messageId = cleanHeader(header(orig, "Message-ID"));
      const refs = cleanHeader([header(orig, "References"), messageId].filter(Boolean).join(" "));
      const lines = [
        `To: ${to}`,
        `Subject: ${encodeHeaderWord(/^re:/i.test(subject) ? subject : `Re: ${subject}`)}`,
        ...(messageId ? [`In-Reply-To: ${messageId}`] : []),
        ...(refs ? [`References: ${refs}`] : []),
        "MIME-Version: 1.0",
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
      ];
      const bodyB64 = b64(new TextEncoder().encode(text)).replace(/(.{76})/g, "$1\r\n");
      const raw = `${lines.join("\r\n")}\r\n\r\n${bodyB64}`;
      await gmail(account, "/messages/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ raw: b64url(new TextEncoder().encode(raw)), threadId: orig.threadId }),
      });
    },
  };
}

function emailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(idToken.split(".")[1] ?? "")));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}
