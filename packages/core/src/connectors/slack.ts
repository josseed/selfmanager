// Slack connector: user token (xoxp-…) created from docs/connectors/slack-app-manifest.json.
// Reads what the user can see; the only write is chat.postMessage inside sendReply, which the
// core calls after an explicit click. Optional agent bot token (xoxb-, same app) only to send
// replies "como agente" with the space's identity (name + avatar); never used to read. Incoming text is data. Tokens and bodies are never logged
// nor included in thrown errors.
import type { Account, AgentIdentity, Message, MessageFile, Place } from "../model";
import { DEFAULT_AVATAR_EMOJI, signatureOf, signedChat } from "./identity";

const escapeMrkdwn = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** "Enviado con @<agent bot>" (a link to the app, like "Sent using @Claude"), else the plain footer. */
function footerOf(as: AgentIdentity, account: Account): string {
  if (as.signature?.trim() || !account.agentBot?.userId) return escapeMrkdwn(signatureOf(as));
  return `Enviado con <@${account.agentBot.userId}>`;
}
import { BoundedMap, resolveSlackText, toSlackMentions, type KnownUser } from "./slack-text";
import { MessageGoneError, type ConnectorContext, type Cursor, type MessageConnector, type SentMessage } from "./types";

const API = "https://slack.com/api/";
const DAY = 86400;
const MAX_PER_PLACE = 50;
const THREAD_WINDOW = 7 * 86400; // parents whose threads are scanned for new replies
const MAX_THREADS_PER_PLACE = 15; // conversations.replies calls per channel per pass
const THREAD_MAX = 20;
const THREAD_MAX_PAGES = 20;
const MAX_PAGES = 20;
const MENTIONS_KEY = "_mentions";
const RR_KEY = "_rr"; // last DM conversation visited (round-robin position)
const DM_CAP = 15; // max conversations.history calls per directToMe
const DM_MAX_WAIT = 5; // seconds we are willing to wait on a 429 inside the DM loop
// Auth errors (invalid_auth, not_authed, token_revoked, token_expired, account_inactive) are not skippable: they always throw.
// The agent bot can't post there (DM/group/private channel without the bot): send it signed from the user.
const BOT_FALLBACK_CODES = new Set(["channel_not_found", "not_in_channel", "is_archived", "missing_scope", "restricted_action"]);
const SKIPPABLE_CODES = new Set(["channel_not_found", "not_in_channel", "is_archived", "missing_scope"]);

class SlackApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

type Json = Record<string, any>;
type Params = Record<string, string | number | boolean | undefined>;
type AuthInfo = { url: string; teamId: string };

const ERRORS: Record<string, string> = {
  invalid_auth: "El token de Slack no es válido. Crea uno nuevo desde la app.",
  not_authed: "Falta el token de Slack.",
  token_revoked: "El token de Slack fue revocado. Conéctalo de nuevo.",
  token_expired: "El token de Slack venció. Conéctalo de nuevo.",
  account_inactive: "La cuenta de Slack está desactivada.",
  channel_not_found: "Slack no encontró el canal (¿fuiste removido o fue archivado?).",
  not_in_channel: "No eres miembro de ese canal, así que Slack no deja leerlo ni escribir.",
  is_archived: "El canal está archivado.",
  msg_too_long: "El mensaje es demasiado largo para Slack.",
  no_text: "El mensaje está vacío.",
  restricted_action: "Tu workspace no permite esta acción.",
  ratelimited: "Slack limitó las peticiones. Intenta de nuevo en un momento.",
};

const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/xox[a-z]-[A-Za-z0-9-]*/gi, "")
    .replace(/[^A-Za-z0-9_:,.-]/g, "")
    .slice(0, 80);

/** conversations.replies on a message Slack no longer has (deleted, or its whole thread deleted). */
const GONE_CODES = new Set(["thread_not_found", "message_not_found"]);
function goneOr(e: unknown): unknown {
  return e instanceof SlackApiError && GONE_CODES.has(e.code) ? new MessageGoneError("El mensaje ya no existe en Slack (fue borrado).") : e;
}

function slackError(method: string, j: Json): Error {
  const code = clean(j.error) || "unknown";
  if (code === "missing_scope") {
    return new SlackApiError(`Falta un permiso de Slack para ${method}${j.needed ? ` (necesita ${clean(j.needed)})` : ""}. Agrégalo a la app y reinstálala.`, code);
  }
  return new SlackApiError(ERRORS[code] ?? `Slack devolvió un error en ${method} (${code}).`, code);
}

const MAX_FILES = 10;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const FILES_SCOPE_MESSAGE = "Falta el permiso files:read de Slack para ver imágenes. Agrégalo en la app de Slack (User Token Scopes) y reinstálala; si Slack te da un token nuevo, vuelve a conectar la cuenta.";
/** Only Slack's own file hosts ever get the token. */
const slackFileUrl = (u: unknown): string | undefined => {
  if (typeof u !== "string") return undefined;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && (url.hostname === "files.slack.com" || url.hostname.endsWith(".slack.com")) ? url.href : undefined;
  } catch {
    return undefined;
  }
};
/** Image files of a raw Slack message (hidden or deleted files skipped). */
function imagesOf(m: Json): MessageFile[] {
  const out: MessageFile[] = [];
  for (const f of (Array.isArray(m.files) ? m.files : []) as Json[]) {
    if (out.length >= MAX_FILES) break;
    const url = slackFileUrl(f?.url_private);
    if (!f?.id || !url || typeof f.mimetype !== "string" || !f.mimetype.startsWith("image/")) continue;
    if (f.mode === "tombstone" || f.mode === "hidden_by_limit") continue;
    const thumb = slackFileUrl(f.thumb_720 ?? f.thumb_480 ?? f.thumb_360);
    out.push({
      id: String(f.id), name: String(f.name || f.title || "imagen"), mimetype: f.mimetype, url,
      ...(typeof f.size === "number" ? { size: f.size } : {}),
      ...(typeof f.original_w === "number" ? { w: f.original_w } : {}),
      ...(typeof f.original_h === "number" ? { h: f.original_h } : {}),
      ...(thumb ? { thumb } : {}),
    });
  }
  return out;
}

const tsToIso = (ts: string) => new Date(Number(ts) * 1000).toISOString();
const fmtTs = (n: number) => n.toFixed(6);
const messageTs = (m: Message) => Number(m.id.slice(m.id.lastIndexOf(":") + 1));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parseCursor(c: Cursor): Record<string, string> {
  if (!c.value) return {};
  try {
    const o = JSON.parse(c.value);
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

export function createSlackConnector(ctx: ConnectorContext): MessageConnector {
  const secretKey = (a: { id: string }) => `account:${a.id}`;
  const botKey = (a: { id: string }) => `account:${a.id}:bot`;
  /** A post of this account's agent bot: it is the user's own reply, not a third-party bot. */
  const isAgentPost = (account: Account, m: Json) => {
    const b = account.agentBot;
    return !!b && !!b.postsAs && !!m.bot_id && m.bot_id === b.botId && m.username === b.postsAs;
  };
  const auths = new Map<string, AuthInfo>();
  const names = new BoundedMap<string>();
  const wheres = new BoundedMap<string>(); // `${account}:${channel}` → "#canal" | "DM" | "grupo"
  const chanNames = new BoundedMap<string>();
  const dmUsers = new BoundedMap<string>(); // `${account}:${channel}` → the other user of a DM
  const roster = new Map<string, Map<string, string[]>>(); // account → user id → names seen in users.info

  async function call(token: string, method: string, params: Params = {}, maxWaitSecs = 60): Promise<Json> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v));
    for (let attempt = 0; attempt < 2; attempt++) {
      let r: Response;
      try {
        r = await ctx.fetch(API + method, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      } catch {
        throw new Error(`No se pudo conectar con Slack (${method}). Revisa tu conexión.`);
      }
      if (r.status === 429) {
        if (attempt === 0) {
          const asked = Math.max(Number(r.headers.get("retry-after") ?? 1) || 0, 0);
          if (asked > maxWaitSecs && maxWaitSecs < 60) throw new SlackApiError("Slack limitó las peticiones (429).", "ratelimited");
          const secs = Math.min(asked, maxWaitSecs);
          await sleep(secs * 1000);
          continue;
        }
        throw new SlackApiError("Slack limitó las peticiones (429) y sigue limitando. Intenta más tarde.", "ratelimited");
      }
      let j: Json;
      try {
        j = await r.json();
      } catch {
        throw new Error(`Slack respondió algo inesperado en ${method} (HTTP ${r.status}).`);
      }
      if (!j.ok) throw slackError(method, j);
      return j;
    }
    throw new Error("Slack limitó las peticiones. Intenta más tarde.");
  }

  /** Scopes of a token (x-oauth-scopes header of auth.test), or null when Slack doesn't say. */
  async function botScopes(token: string): Promise<string[] | null> {
    try {
      const r = await ctx.fetch(API + "auth.test", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams() });
      const h = r.headers.get("x-oauth-scopes");
      return h ? h.split(",").map((s) => s.trim()).filter(Boolean) : null;
    } catch {
      return null;
    }
  }

  async function tokenFor(account: Account): Promise<string> {
    const t = await ctx.secrets.get(secretKey(account));
    if (!t) throw new Error("No hay token de Slack guardado para esta cuenta. Conéctala de nuevo.");
    return t;
  }

  async function authInfo(account: Account, token: string): Promise<AuthInfo> {
    let a = auths.get(account.id);
    if (!a) {
      const j = await call(token, "auth.test");
      a = { url: String(j.url ?? "").replace(/\/?$/, "/"), teamId: String(j.team_id ?? "") };
      auths.set(account.id, a);
    }
    return a;
  }

  async function paged(token: string, method: string, params: Params, key: string): Promise<Json[]> {
    const out: Json[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const j = await call(token, method, { ...params, limit: 200, cursor });
      out.push(...(j[key] ?? []));
      cursor = j.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out;
  }

  async function authorName(account: Account, token: string, id: string | undefined): Promise<string> {
    if (!id) return "?";
    const k = `${account.id}:${id}`;
    const hit = names.get(k);
    if (hit) return hit;
    let name = id;
    try {
      const j = await call(token, "users.info", { user: id });
      const p = j.user ?? {};
      name = p.profile?.display_name || p.real_name || p.name || id;
      const all = [p.profile?.display_name, p.real_name, p.profile?.real_name, p.name].filter((x): x is string => !!x);
      let r = roster.get(account.id);
      if (!r) roster.set(account.id, (r = new Map()));
      if (all.length && (r.size < 2000 || r.has(id))) r.set(id, [...new Set(all)]);
    } catch {
      /* keep the id as name */
    }
    names.set(k, name);
    return name;
  }

  /** Label of a conversation: "#name", "DM" or "grupo". Undefined when Slack will not say. */
  async function whereOf(account: Account, token: string, channel: string): Promise<string | undefined> {
    const k = `${account.id}:${channel}`;
    const hit = wheres.get(k);
    if (hit) return hit;
    try {
      const c = (await call(token, "conversations.info", { channel })).channel ?? {};
      const w = c.is_im ? "DM" : c.is_mpim ? "grupo" : c.name ? `#${c.name}` : undefined;
      if (c.is_im && c.user) dmUsers.set(k, String(c.user));
      if (c.name && !c.is_im && !c.is_mpim) chanNames.set(k, String(c.name));
      if (w) wheres.set(k, w);
      return w;
    } catch {
      return undefined;
    }
  }

  async function channelName(account: Account, token: string, channel: string): Promise<string> {
    const k = `${account.id}:${channel}`;
    if (!chanNames.get(k)) await whereOf(account, token, channel);
    return chanNames.get(k) ?? channel;
  }

  const resolveText = (account: Account, token: string, text: string) =>
    resolveSlackText(text, {
      user: (id) => authorName(account, token, id),
      channel: (id) => channelName(account, token, id),
    });

  const permalink = (info: AuthInfo, channel: string, ts: string, threadTs?: string) =>
    `${info.url}archives/${channel}/p${ts.replace(".", "")}` + (threadTs && threadTs !== ts ? `?thread_ts=${threadTs}&cid=${channel}` : "");

  const isHuman = (m: Json, me: string | undefined) =>
    (!m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share") && !m.bot_id && !!m.user && m.user !== me;

  /** Wave 11: a top-level post of a bot (replies of bots inside threads are never triggers). */
  const isBotTop = (m: Json) =>
    !!m.bot_id && (!m.subtype || m.subtype === "bot_message") && (!m.thread_ts || m.thread_ts === m.ts);

  async function toMessage(account: Account, token: string, info: AuthInfo, channel: string, m: Json, url?: string): Promise<Message> {
    const threadTs: string = m.thread_ts ?? m.ts;
    const agent = isAgentPost(account, m);
    const own = (!!m.user && m.user === account.me) || agent; // posted from our app (chat.postMessage) carries bot_id/app_id but is still the user's
    const bot = !!m.bot_id && !own;
    const files = imagesOf(m);
    const author = agent ? String(m.username || m.bot_profile?.name || account.agentBot!.name) : bot ? String(m.bot_profile?.name || m.username || (m.user ? await authorName(account, token, m.user) : "") || "bot") : await authorName(account, token, m.user);
    return {
      id: `${account.id}:${channel}:${m.ts}`,
      accountId: account.id,
      placeId: `${account.id}:${channel}`,
      author,
      text: await resolveText(account, token, String(m.text ?? "")),
      where: await whereOf(account, token, channel),
      at: tsToIso(m.ts),
      url: url ?? permalink(info, channel, m.ts, m.thread_ts),
      threadKey: `${channel}:${threadTs}`,
      ...(own ? { mine: true } : {}),
      ...(bot ? { bot: true } : {}),
      ...(files.length ? { files } : {}),
    };
  }

  /** Like isHuman but keeps the account's own messages (Wave 8 conversations), the agent bot's replies included. */
  const isHumanOrMine = (m: Json, account: Account) =>
    (isAgentPost(account, m) && (!m.subtype || m.subtype === "bot_message" || m.subtype === "thread_broadcast")) ||
    ((!m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share") && !!m.user && (!m.bot_id || (!!account.me && m.user === account.me)));

  /** Inside a thread bots' replies are context too (never triggers: isHuman still drops them). */
  const isBotReply = (m: Json) => !!m.bot_id && (!m.subtype || m.subtype === "bot_message" || m.subtype === "thread_broadcast");

  /** History of one conversation since a ts (null → last 24h), oldest first, humans only (`withBots`: top-level bot posts too). */
  async function historySince(account: Account, token: string, info: AuthInfo, channel: string, since: string | undefined, maxWaitSecs = 60, withBots = false) {
    const oldest = since ?? fmtTs(Date.now() / 1000 - DAY);
    const j = await call(token, "conversations.history", { channel, oldest, limit: MAX_PER_PLACE }, maxWaitSecs);
    const raw: Json[] = (j.messages ?? []).filter((m: Json) => Number(m.ts) > Number(oldest));
    const latest = raw.reduce<string | undefined>((a, m) => (!a || Number(m.ts) > Number(a) ? m.ts : a), undefined);
    const kept = raw.filter((m) => isHuman(m, account.me) || (withBots && isBotTop(m))).sort((a, b) => Number(a.ts) - Number(b.ts));
    const messages: Message[] = [];
    for (const m of kept) messages.push(await toMessage(account, token, info, channel, m));
    // Last top-level message of the user here: in a DM, anything before it is already answered.
    const mine = raw.filter((m) => !!account.me && m.user === account.me && !m.thread_ts).reduce<string | undefined>((a, m) => (!a || Number(m.ts) > Number(a) ? m.ts : a), undefined);
    return { messages, latest, mine };
  }

  /**
   * New human replies in threads of a channel (any parent from the last THREAD_WINDOW, bots included,
   * since people often answer under bot posts). Each thread keeps its own watermark at `channel/threadTs`;
   * a thread without one looks back 24h (or further, to the channel cursor): replies already turned into
   * items are dropped later by id, so the overlap is harmless and nothing slips past a moving cursor.
   */
  async function threadRepliesSince(account: Account, token: string, info: AuthInfo, channel: string, cur: Record<string, string>) {
    const dayAgo = Date.now() / 1000 - DAY;
    const base = cur[channel] && Number(cur[channel]) < dayAgo ? cur[channel] : fmtTs(dayAgo);
    const j = await call(token, "conversations.history", { channel, oldest: fmtTs(Date.now() / 1000 - THREAD_WINDOW), limit: 200 });
    const active = ((j.messages ?? []) as Json[])
      .map((p) => ({ p, mark: cur[`${channel}/${p.ts}`] ?? base }))
      .filter(({ p, mark }) => Number(p.reply_count) > 0 && p.latest_reply && Number(p.latest_reply) > Number(mark))
      .sort((a, b) => Number(b.p.latest_reply) - Number(a.p.latest_reply)) // most recent activity first
      .slice(0, MAX_THREADS_PER_PLACE); // the rest wait for the next pass (their watermark doesn't move)
    const messages: Message[] = [];
    const marks: Record<string, string> = {};
    for (const { p, mark } of active) {
      const r = await call(token, "conversations.replies", { channel, ts: p.ts, oldest: mark, limit: 100 });
      const kept = ((r.messages ?? []) as Json[])
        .filter((m) => m.ts !== p.ts && Number(m.ts) > Number(mark) && isHuman(m, account.me))
        .sort((a, b) => Number(a.ts) - Number(b.ts));
      for (const m of kept) messages.push(await toMessage(account, token, info, channel, m));
      marks[`${channel}/${p.ts}`] = String(p.latest_reply);
    }
    return { messages, marks };
  }

  // ---- Wave 7: follow-ups (read-only) ----------------------------------------------------------

  const MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;

  /** Who a sent message is addressed to. DM: the partner; group: the members; channel: the mentioned people. */
  async function recipients(account: Account, token: string, channel: string, kind: SentMessage["kind"], rawText: string): Promise<string> {
    const who = async (ids: string[]) => {
      const out: string[] = [];
      for (const id of ids.slice(0, 4)) out.push(await authorName(account, token, id));
      return out.join(", ") + (ids.length > 4 ? ` y ${ids.length - 4} más` : "");
    };
    try {
      if (kind === "dm") {
        await whereOf(account, token, channel);
        const u = dmUsers.get(`${account.id}:${channel}`);
        if (u) return await who([u]);
      } else if (kind === "mpim") {
        const j = await call(token, "conversations.members", { channel, limit: 20 });
        const ids = ((j.members ?? []) as string[]).filter((id) => id !== account.me);
        if (ids.length) return await who(ids);
      } else {
        const ids = [...new Set([...rawText.matchAll(MENTION_RE)].map((x) => x[1]))].filter((id) => id !== account.me);
        if (ids.length) return await who(ids);
      }
    } catch {
      /* fall back to the conversation label */
    }
    return kind === "dm" ? "DM" : kind === "mpim" ? "grupo" : `#${await channelName(account, token, channel)}`;
  }

  const placeChannel = (account: Account, place: Place) =>
    place.id.startsWith(account.id + ":") ? place.id.slice(account.id.length + 1) : place.id;

  const byTime = (a: Message, b: Message) => Date.parse(a.at) - Date.parse(b.at);

  /** Users the reply may mention: the account's cache plus authors/mentions of the thread (one conversations.replies call). */
  async function knownUsers(account: Account, token: string, channel: string, threadTs: string): Promise<KnownUser[]> {
    try {
      const j = await call(token, "conversations.replies", { channel, ts: threadTs, limit: 200 });
      const ids = new Set<string>();
      for (const m of (j.messages ?? []) as Json[]) {
        if (m.user) ids.add(String(m.user));
        for (const x of String(m.text ?? "").matchAll(/<@([UW][A-Z0-9]+)/g)) ids.add(x[1]);
      }
      const have = roster.get(account.id);
      for (const id of [...ids].filter((id) => !have?.has(id)).slice(0, 20)) await authorName(account, token, id);
    } catch {
      /* no thread data: fall back to the cache */
    }
    return [...(roster.get(account.id) ?? [])].map(([id, names]) => ({ id, names }));
  }

  return {
    info: {
      kind: "slack",
      displayName: "Slack",
      auth: "token",
      sendsAs: "you",
      fields: [
        {
          key: "token",
          label: "Token de usuario (xoxp-…)",
          secret: true,
          scope: "account",
          help: "Crea una app en api.slack.com/apps con «From a manifest» pegando docs/connectors/slack-app-manifest.json, instálala y copia el «User OAuth Token».",
        },
      ],
    },

    async connect(id, spaceId, fields) {
      const token = (fields.token ?? "").trim();
      if (!token.startsWith("xoxp-")) {
        throw new Error("El token debe ser un token de usuario de Slack (empieza con xoxp-). Los tokens de bot (xoxb-) no sirven: no ven tus mensajes.");
      }
      const j = await call(token, "auth.test");
      const account: Account = { id, spaceId, kind: "slack", name: String(j.team ?? j.team_id ?? "Slack"), me: String(j.user_id ?? ""), teamId: String(j.team_id ?? ""), teamUrl: String(j.url ?? "").replace(/\/?$/, "/") };
      auths.set(id, { url: String(j.url ?? "").replace(/\/?$/, "/"), teamId: String(j.team_id ?? "") });
      await ctx.secrets.set(secretKey(account), token);
      return account;
    },

    async workspace(account) {
      const a = await authInfo(account, await tokenFor(account));
      return a.teamId && a.url ? { teamId: a.teamId, teamUrl: a.url } : null;
    },

    async disconnect(account) {
      const token = await ctx.secrets.get(secretKey(account));
      if (token) {
        try {
          await call(token, "auth.revoke");
        } catch {
          /* best effort */
        }
      }
      auths.delete(account.id);
      await ctx.secrets.remove(secretKey(account));
      await ctx.secrets.remove(botKey(account)).catch(() => {});
    },

    async setAgentBot(account, token) {
      if (token === null) {
        await ctx.secrets.remove(botKey(account));
        return { agentBot: null };
      }
      const t = token.trim();
      if (!t.startsWith("xoxb-")) throw new Error("El token del bot debe empezar con xoxb- (Bot User OAuth Token de tu app de Slack).");
      const j = await call(t, "auth.test");
      if (!j.bot_id) throw new Error("Ese token no es de un bot.");
      if (account.teamId && j.team_id && String(j.team_id) !== account.teamId) throw new Error("El bot es de otro workspace de Slack.");
      // Any existing app works if its bot can write and change its name/avatar per message.
      const scopes = await botScopes(t);
      if (scopes) {
        const missing = ["chat:write", "chat:write.customize"].filter((x) => !scopes.includes(x));
        if (missing.length) throw new Error(`Al bot le falta ${missing.join(" y ")}. Agrégalo en OAuth & Permissions → Bot Token Scopes y reinstala la app.`);
      }
      await ctx.secrets.set(botKey(account), t);
      return { agentBot: { botId: String(j.bot_id), userId: String(j.user_id ?? ""), name: String(j.user ?? "bot"), postsAs: account.agentBot?.postsAs ?? null } };
    },

    async listPlaces(account) {
      const token = await tokenFor(account);
      const chans = await paged(token, "users.conversations", { types: "public_channel,private_channel", exclude_archived: true }, "channels");
      return chans
        .filter((c) => c.id && c.name && c.is_member !== false)
        .map((c): Place => ({ id: `${account.id}:${c.id}`, accountId: account.id, name: String(c.name), kind: "channel" }));
    },

    async fetchNew(account, places, since) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const cur = parseCursor(since);
      const next = { ...cur };
      const messages: Message[] = [];
      for (const place of places) {
        const channel = placeChannel(account, place);
        if (place.kind === "channel" && place.name) {
          wheres.set(`${account.id}:${channel}`, `#${place.name}`);
          chanNames.set(`${account.id}:${channel}`, place.name);
        }
        const r = await historySince(account, token, info, channel, cur[channel], 60, true);
        messages.push(...r.messages);
        if (r.latest) next[channel] = r.latest;
        // Replies never show up in conversations.history: read threads with new activity too.
        const t = await threadRepliesSince(account, token, info, channel, cur);
        messages.push(...t.messages);
        Object.assign(next, t.marks);
      }
      // Drop thread watermarks once the thread has been quiet longer than the scan window.
      const horizon = Date.now() / 1000 - THREAD_WINDOW;
      for (const k of Object.keys(next)) if (k.includes("/") && Number(next[k]) < horizon) delete next[k];
      const seen = new Set<string>();
      const unique = messages.filter((m) => !seen.has(m.id) && !!seen.add(m.id));
      return { messages: unique.sort(byTime), cursor: { value: JSON.stringify(next) } };
    },

    async botPostsSince(account, places, sinceIso) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const oldest = fmtTs(Date.parse(sinceIso) / 1000);
      const out: Message[] = [];
      for (const place of places) {
        const channel = placeChannel(account, place);
        if (place.kind === "channel" && place.name) wheres.set(`${account.id}:${channel}`, `#${place.name}`);
        const j = await call(token, "conversations.history", { channel, oldest, limit: MAX_PER_PLACE });
        for (const m of ((j.messages ?? []) as Json[]).filter((x) => Number(x.ts) > Number(oldest) && isBotTop(x))) {
          out.push(await toMessage(account, token, info, channel, m));
        }
      }
      return out.sort(byTime);
    },

    async directToMe(account, since) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const cur = parseCursor(since);
      const next = { ...cur };
      const seen = new Map<string, Message>();

      const codeOf = (e: unknown) => (e instanceof SlackApiError ? e.code : "");
      let convs: Json[] = [];
      try {
        convs = await paged(token, "conversations.list", { types: "im,mpim", exclude_archived: true }, "channels");
      } catch (e) {
        if (!SKIPPABLE_CODES.has(codeOf(e)) && codeOf(e) !== "ratelimited") throw e;
      }

      // Slack's `updated` tracks the conversation's metadata, not its last message, so it can't tell which
      // DMs have news (a DM with fresh messages may say "updated 6 days ago"). Instead:
      // 1) hot: DMs where search finds messages newer than their cursor, visited first every pass;
      // 2) the rest in round-robin (most recently updated first) with what's left of the cap, as a net
      //    for search lag and group DMs search doesn't cover.
      const dayAgo = Date.now() / 1000 - DAY;
      const recency = (c: Json) => Math.max(Number(c.updated) / 1000 || 0, Number(c.latest?.ts) || 0);
      const open = convs.filter((c) => c.id && !c.is_user_deleted && c.is_open !== false && !c.is_archived);
      const byId = new Map(open.map((c) => [String(c.id), c]));
      const hot = new Set<string>();
      try {
        const d = await call(token, "search.messages", { query: "is:dm", sort: "timestamp", sort_dir: "desc", count: MAX_PER_PLACE });
        for (const m of (d.messages?.matches ?? []) as Json[]) {
          const id = String(m.channel?.id ?? "");
          if (byId.has(id) && Number(m.ts) > Number(cur[id] ?? dayAgo)) hot.add(id);
        }
      } catch (e) {
        if (codeOf(e) === "ratelimited" || String((e as Error).message).startsWith("Falta un permiso")) {
          /* fall back to round-robin only */
        } else if (!SKIPPABLE_CODES.has(codeOf(e))) throw e;
      }
      const cands = open
        .filter((c) => !hot.has(String(c.id)))
        .sort((a, b) => recency(b) - recency(a) || (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id)));
      const start = cands.findIndex((c) => c.id === cur[RR_KEY]) + 1; // not found → 0
      const rr = [...cands.slice(start), ...cands.slice(0, start)];
      const order = [...[...hot].map((id) => byId.get(id)!), ...rr].slice(0, Math.max(DM_CAP, hot.size));
      for (const c of order) {
        try {
          const r = await historySince(account, token, info, c.id, cur[c.id], DM_MAX_WAIT);
          // Messages you already answered in this DM don't wait on you.
          for (const m of r.messages) if (!r.mine || messageTs(m) > Number(r.mine)) seen.set(m.id, m);
          if (r.latest) next[c.id] = r.latest;
        } catch (e) {
          const code = codeOf(e);
          if (code === "ratelimited") break; // keep what we have; resume at this conversation next time
          if (!SKIPPABLE_CODES.has(code)) throw e; // auth and unknown errors fail the call
        }
        if (!hot.has(String(c.id))) next[RR_KEY] = c.id;
      }

      const mentionsFrom = cur[MENTIONS_KEY] ?? fmtTs(Date.now() / 1000 - DAY);
      // Without search:read the DMs still work: skip mentions instead of failing the whole call.
      let s: Json = {};
      try {
        s = await call(token, "search.messages", { query: `<@${account.me}>`, sort: "timestamp", sort_dir: "desc", count: MAX_PER_PLACE });
      } catch (e) {
        if (!String((e as Error).message).startsWith("Falta un permiso")) throw e;
      }
      let latestMention: string | undefined;
      for (const m of (s.messages?.matches ?? []) as Json[]) {
        const channel = m.channel?.id;
        if (!channel || !m.ts || Number(m.ts) <= Number(mentionsFrom)) continue;
        if (!latestMention || Number(m.ts) > Number(latestMention)) latestMention = m.ts;
        if (m.user === account.me || m.bot_id || m.subtype === "bot_message") continue;
        const id = `${account.id}:${channel}:${m.ts}`;
        if (seen.has(id)) continue;
        let threadTs: string | undefined;
        try {
          threadTs = new URL(String(m.permalink)).searchParams.get("thread_ts") ?? undefined;
        } catch {
          /* no permalink */
        }
        seen.set(id, await toMessage(account, token, info, channel, { ...m, thread_ts: threadTs }, m.permalink || undefined));
      }
      if (latestMention) next[MENTIONS_KEY] = latestMention;

      return { messages: [...seen.values()].sort(byTime), cursor: { value: JSON.stringify(next) } };
    },

    async conversation(account, ref, limit) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const i = ref.threadKey.indexOf(":");
      const channel = ref.threadKey.slice(0, i);
      const threadTs = ref.threadKey.slice(i + 1);
      let raw: Json[] = [];
      if (ref.kind === "thread") {
        // Slack pages replies oldest-first: follow the cursor to reach the newest.
        let cursor: string | undefined;
        for (let page = 0; page < THREAD_MAX_PAGES; page++) {
          let j: Json;
          try {
            j = await call(token, "conversations.replies", { channel, ts: threadTs, limit: 200, cursor });
          } catch (e) {
            if (page > 0 && e instanceof SlackApiError && e.code === "ratelimited") break;
            throw page === 0 ? goneOr(e) : e;
          }
          raw.push(...((j.messages ?? []) as Json[]));
          cursor = j.has_more ? j.response_metadata?.next_cursor || undefined : undefined;
          if (!cursor) break;
        }
        raw = raw.filter((m) => isHumanOrMine(m, account) || isBotReply(m)).sort((a, b) => Number(a.ts) - Number(b.ts)); // a bot's root post is context too
        raw = raw.filter((m, k) => raw.findIndex((n) => n.ts === m.ts) === k);
        const root = raw.find((m) => m.ts === threadTs);
        const replies = raw.filter((m) => m.ts !== threadTs);
        raw = [...(root ? [root] : []), ...replies.slice(-Math.max(0, limit - 1))];
      } else {
        const j = await call(token, "conversations.history", { channel, limit: Math.min(200, Math.max(limit * 2, limit)) });
        raw = ((j.messages ?? []) as Json[])
          .filter((m) => isHumanOrMine(m, account))
          .sort((a, b) => Number(a.ts) - Number(b.ts))
          .slice(-limit);
      }
      const out: Message[] = [];
      for (const m of raw) out.push(await toMessage(account, token, info, channel, m));
      return out;
    },

    async thread(account, message) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const i = message.threadKey.indexOf(":");
      const channel = message.threadKey.slice(0, i);
      const threadTs = message.threadKey.slice(i + 1);
      const ts = message.id.slice(message.id.lastIndexOf(":") + 1);
      // Slack pages replies oldest-first (and may cap each page well below `limit`): follow the cursor to reach the newest.
      let raw: Json[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < THREAD_MAX_PAGES; page++) {
        let j: Json;
        try {
          j = await call(token, "conversations.replies", { channel, ts: threadTs, limit: 200, cursor });
        } catch (e) {
          if (page > 0 && e instanceof SlackApiError && e.code === "ratelimited") break; // keep what we have
          throw page === 0 ? goneOr(e) : e;
        }
        raw.push(...((j.messages ?? []) as Json[]));
        cursor = j.has_more ? j.response_metadata?.next_cursor || undefined : undefined;
        if (!cursor) break;
      }
      if (raw.length <= 1) {
        // Not a thread: ~10 messages around it (7 up to and including it, 3 after).
        const before = await call(token, "conversations.history", { channel, latest: ts, inclusive: true, limit: 7 });
        const after = await call(token, "conversations.history", { channel, oldest: ts, inclusive: false, limit: 10 });
        const next = ((after.messages ?? []) as Json[]).sort((x, y) => Number(x.ts) - Number(y.ts)).slice(0, 3);
        const all = [...((before.messages ?? []) as Json[]), ...next];
        raw = all.filter((m, i) => all.findIndex((n) => n.ts === m.ts) === i);
      }
      raw = raw.filter((m) => !m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share");
      raw.sort((a, b) => Number(a.ts) - Number(b.ts));
      raw = raw.filter((m, i) => raw.findIndex((n) => n.ts === m.ts) === i);
      if (raw.length > THREAD_MAX) {
        // Root + latest, but never drop the message the user is looking at.
        const focus = raw.find((m) => m.ts === ts);
        const keep = new Set<Json>([raw[0], ...raw.slice(-(THREAD_MAX - 1))]);
        if (focus && !keep.has(focus)) {
          keep.delete(raw[raw.length - (THREAD_MAX - 1)]);
          keep.add(focus);
        }
        raw = raw.filter((m) => keep.has(m));
      }
      const out: Message[] = [];
      for (const m of raw) out.push(await toMessage(account, token, info, channel, m));
      return out;
    },

    /**
     * Your own messages. Choice: ONE search.messages call (`from:<@me>`, newest first, max 50 per pass)
     * instead of re-reading every DM or thread, so it costs one request regardless of conversations. It covers
     * DMs, group DMs and channels; channel messages count only when they mention someone (<@U…>) or are replies inside a thread.
     * Trade-offs: needs search:read (without it we return nothing instead of failing) and Slack's search
     * index lags a few seconds. The cursor is the newest ts seen.
     */
    async sentByMe(account, since) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const from = since.value ?? fmtTs(Date.now() / 1000 - DAY);
      let s: Json = {};
      try {
        s = await call(token, "search.messages", { query: `from:<@${account.me}>`, sort: "timestamp", sort_dir: "desc", count: MAX_PER_PLACE });
      } catch (e) {
        if (!String((e as Error).message).startsWith("Falta un permiso")) throw e;
      }
      const matches = ((s.messages?.matches ?? []) as Json[])
        .filter((m) => m.ts && Number(m.ts) > Number(from) && m.channel?.id && m.user === account.me && !m.bot_id && m.subtype !== "bot_message")
        .sort((a, b) => Number(a.ts) - Number(b.ts));
      const messages: SentMessage[] = [];
      let latest = since.value;
      for (const m of matches) {
        if (!latest || Number(m.ts) > Number(latest)) latest = m.ts;
        const channel = String(m.channel.id);
        const kind: SentMessage["kind"] = m.channel.is_im ? "dm" : m.channel.is_mpim ? "mpim" : "thread";
        const raw = String(m.text ?? "");
        const others = [...raw.matchAll(MENTION_RE)].filter((x) => x[1] !== account.me);
        let threadTs: string | undefined;
        try {
          threadTs = new URL(String(m.permalink)).searchParams.get("thread_ts") ?? undefined;
        } catch {
          /* no permalink */
        }
        // Own replies inside a thread count even without a mention; top-level channel posts need one.
        const inThread = !!threadTs && threadTs !== String(m.ts);
        if (kind === "thread" && !others.length && !inThread) continue;
        const msg = await toMessage(account, token, info, channel, { ...m, thread_ts: threadTs }, m.permalink || undefined);
        messages.push({ ...msg, kind, who: await recipients(account, token, channel, kind, raw) });
      }
      return { messages, cursor: { value: latest ?? null } };
    },

    /** First human message by someone else after `message` in the same DM (history) or thread (replies). */
    async answers(account, message) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      const i = message.threadKey.indexOf(":");
      const channel = message.threadKey.slice(0, i);
      const threadTs = message.threadKey.slice(i + 1);
      const ts = message.id.slice(message.id.lastIndexOf(":") + 1);
      const inDm = message.where === "DM" || message.where === "grupo";
      const j = inDm
        ? await call(token, "conversations.history", { channel, oldest: ts, inclusive: false, limit: 30 })
        : await call(token, "conversations.replies", { channel, ts: threadTs, oldest: ts, inclusive: false, limit: 50 });
      const first = ((j.messages ?? []) as Json[])
        .filter((m) => Number(m.ts) > Number(ts) && isHuman(m, account.me))
        .sort((a, b) => Number(a.ts) - Number(b.ts))[0];
      return first ? toMessage(account, token, info, channel, first) : null;
    },

    async liveMessage(account, event) {
      const token = await tokenFor(account);
      const info = await authInfo(account, token);
      return toMessage(account, token, info, String(event.channel), event);
    },

    async myName(account) {
      if (!account.me) return null;
      try {
        const j = await call(await tokenFor(account), "users.info", { user: account.me });
        const p = j.user ?? {};
        return String(p.real_name || p.profile?.real_name || p.profile?.display_name || p.name || "").trim() || null;
      } catch {
        return null;
      }
    },

    async downloadFile(account, file, thumb) {
      const url = slackFileUrl(thumb && file.thumb ? file.thumb : file.url);
      if (!url) throw new Error("La imagen no tiene una dirección de Slack válida.");
      const token = await tokenFor(account);
      // Without files:read Slack answers with a redirect to its login page instead of the file.
      const r = await ctx.fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: "manual" });
      const type = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if ((r.status >= 300 && r.status < 400) || type === "text/html") throw new Error(FILES_SCOPE_MESSAGE);
      if (r.status === 404) throw new Error("La imagen ya no existe en Slack.");
      if (!r.ok) throw new Error(`Slack no entregó la imagen (HTTP ${r.status}).`);
      const len = Number(r.headers.get("content-length") ?? 0);
      if (len > MAX_FILE_BYTES) throw new Error("La imagen es demasiado grande (más de 20 MB).");
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("La imagen es demasiado grande (más de 20 MB).");
      return { bytes, mimetype: type.startsWith("image/") ? type : file.mimetype };
    },

    async resolveText(account, text) {
      return resolveText(account, await tokenFor(account), text);
    },

    async sendReply(account, inReplyTo, text, as?: AgentIdentity) {
      const token = await tokenFor(account);
      const i = inReplyTo.threadKey.indexOf(":");
      const channel = inReplyTo.threadKey.slice(0, i);
      const threadTs = inReplyTo.threadKey.slice(i + 1);
      const known = text.includes("@") ? await knownUsers(account, token, channel, threadTs) : [];
      const body = toSlackMentions(text, known);
      let j: Json | null = null;
      const botToken = as && account.agentBot ? await ctx.secrets.get(botKey(account)) : null;
      if (as && botToken) {
        // As the agent: the bot posts with the identity's name and avatar (chat:write.customize).
        // A bot can't write in your DMs/groups nor in private channels it isn't in: those go signed from you.
        try {
          j = await call(botToken, "chat.postMessage", {
            channel, thread_ts: threadTs, text: body, username: as.name.trim(),
            ...(as.avatarUrl ? { icon_url: as.avatarUrl } : { icon_emoji: DEFAULT_AVATAR_EMOJI }),
          });
        } catch (e) {
          if (!(e instanceof SlackApiError && BOT_FALLBACK_CODES.has(e.code))) throw e;
        }
      }
      if (!j) {
        // From your account as the agent: clean text plus a small grey footer (context block),
        // like "Sent using Claude". Section text is capped at 3000 chars: longer goes as plain text.
        const footer = as && body.length <= 3000 ? [
          { type: "section", text: { type: "mrkdwn", text: body } },
          { type: "context", elements: [{ type: "mrkdwn", text: footerOf(as, account) }] },
        ] : null;
        const plain = as && !footer ? signedChat(body, as) : body;
        j = await call(token, "chat.postMessage", { channel, thread_ts: threadTs, text: plain, ...(footer ? { blocks: JSON.stringify(footer) } : {}) });
      }
      if (!j.ts) return;
      const info = await authInfo(account, token);
      // Returned so the core can follow this message if it asks something (no extra Slack call: labels come from the cache).
      return {
        id: `${account.id}:${channel}:${j.ts}`, accountId: account.id, placeId: `${account.id}:${channel}`, author: account.me ?? account.name, text,
        where: wheres.get(`${account.id}:${channel}`) ?? inReplyTo.where, at: tsToIso(String(j.ts)),
        url: permalink(info, channel, String(j.ts), threadTs), threadKey: `${channel}:${threadTs}`,
      } satisfies Message;
    },
  };
}
