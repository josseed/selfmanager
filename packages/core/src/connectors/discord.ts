import type { Account, Message, Place } from "../model";
import type { ConnectorContext, Cursor, MessageConnector } from "./types";

// Discord connector. BOT ONLY (Discord forbids automating user accounts), REST v10, no gateway.
// Limitations: only guilds where the bot was added; user DMs are impossible for a bot;
// directToMe scans at most MAX_SCAN_CHANNELS channels (those with new activity) per call.

const API = "https://discord.com/api/v10";
const DISCORD_EPOCH = 1420070400000n;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SCAN_CHANNELS = 40;
const MAX_RETRY_WAIT_MS = 10_000;

export function snowflakeFromTime(ms: number): string {
  return ((BigInt(ms) - DISCORD_EPOCH) << 22n).toString();
}
const gt = (a: string, b: string) => BigInt(a) > BigInt(b);
const maxId = (a: string | undefined, b: string) => (a && !gt(b, a) ? a : b);

interface DUser { id: string; username: string; global_name?: string | null; bot?: boolean }
interface DMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  content: string;
  timestamp: string;
  author: DUser;
  mentions?: DUser[];
  message_reference?: { message_id?: string; channel_id?: string };
  referenced_message?: { author?: DUser } | null;
}
interface DChannel { id: string; type: number; name?: string; last_message_id?: string | null; guild_id?: string }
interface DGuild { id: string; name: string }

class DiscordError extends Error {}

function readCursor(c: Cursor): Record<string, string> {
  if (!c.value) return {};
  try {
    const o = JSON.parse(c.value);
    return o && typeof o === "object" ? (o as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function createDiscordConnector(ctx: ConnectorContext): MessageConnector {
  const secretKey = (a: Account | string) => `account:${typeof a === "string" ? a : a.id}`;

  async function call<T>(token: string, path: string, init: RequestInit = {}, retried = false): Promise<T> {
    let res: Response;
    try {
      res = await ctx.fetch(`${API}${path}`, {
        ...init,
        headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
      });
    } catch {
      throw new DiscordError("No se pudo conectar con Discord. Revisa tu conexión a internet.");
    }
    if (res.status === 429 && !retried) {
      let wait = 1;
      try { wait = Number(((await res.json()) as { retry_after?: number }).retry_after ?? 1); } catch {}
      await new Promise((r) => setTimeout(r, Math.min(Math.max(wait, 0) * 1000, MAX_RETRY_WAIT_MS)));
      return call<T>(token, path, init, true);
    }
    if (res.status === 429) throw new DiscordError("Discord limitó las peticiones (429). Se reintentará más tarde.");
    if (res.status === 401) throw new DiscordError("Token de bot inválido o revocado (401). Genera uno nuevo en el Developer Portal.");
    if (res.status === 403)
      throw new DiscordError(
        "Sin acceso (403): el bot no tiene permiso en ese canal (Ver canal, Leer historial, Enviar mensajes) o falta activar el intent «Message Content» en el Developer Portal.",
      );
    if (res.status === 404) throw new DiscordError("Discord no encontró el recurso (404): el canal o mensaje ya no existe o el bot no está en el servidor.");
    if (!res.ok) throw new DiscordError(`Discord respondió con error ${res.status}.`);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async function tokenOf(account: Account): Promise<string> {
    const raw = await ctx.secrets.get(secretKey(account));
    let token: string | undefined;
    try { token = raw ? (JSON.parse(raw) as { token?: string }).token : undefined; } catch {}
    if (!token) throw new DiscordError("Falta el token del bot de Discord. Vuelve a conectar la cuenta.");
    return token;
  }

  const channelOf = (account: Account, place: Place) => place.id.slice(account.id.length + 1);

  function toMessage(account: Account, m: DMessage, guildId: string | undefined, placeId?: string): Message {
    const gid = guildId ?? m.guild_id ?? "@me";
    const ref = m.message_reference?.message_id;
    return {
      id: `${account.id}:${m.channel_id}:${m.id}`,
      accountId: account.id,
      placeId: placeId ?? `${account.id}:${m.channel_id}`,
      author: m.author.global_name || m.author.username,
      text: m.content,
      at: m.timestamp,
      url: `https://discord.com/channels/${gid}/${m.channel_id}/${m.id}`,
      threadKey: ref ? `${m.channel_id}:${ref}` : m.channel_id,
    };
  }

  const byId = (a: DMessage, b: DMessage) => (gt(a.id, b.id) ? 1 : gt(b.id, a.id) ? -1 : 0);

  async function messagesAfter(token: string, channelId: string, after: string): Promise<DMessage[]> {
    const list = await call<DMessage[]>(token, `/channels/${channelId}/messages?after=${after}&limit=50`);
    return list.sort(byId);
  }

  async function guildChannels(token: string, guildId: string): Promise<DChannel[]> {
    const channels = await call<DChannel[]>(token, `/guilds/${guildId}/channels`);
    const active = await call<{ threads: DChannel[] }>(token, `/guilds/${guildId}/threads/active`);
    return [...channels.filter((c) => c.type === 0 || c.type === 5), ...(active.threads ?? [])].map((c) => ({ ...c, guild_id: guildId }));
  }

  function parseUrl(url: string): { guild: string; channel: string; message: string } | null {
    const m = /^https:\/\/discord\.com\/channels\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url);
    return m ? { guild: m[1]!, channel: m[2]!, message: m[3]! } : null;
  }

  return {
    info: {
      kind: "discord",
      displayName: "Discord",
      auth: "token",
      sendsAs: "bot",
      fields: [
        { key: "token", label: "Token del bot", secret: true, scope: "account", help: "Developer Portal → tu aplicación → Bot → Reset Token. Es solo de un bot, nunca de tu cuenta personal." },
        { key: "userId", label: "Tu ID de usuario de Discord", secret: false, scope: "account", help: "Activa el modo desarrollador (Ajustes → Avanzado), clic derecho en tu nombre → Copiar ID de usuario." },
      ],
    },

    async connect(id, spaceId, fields) {
      const token = (fields.token ?? "").trim();
      const userId = (fields.userId ?? "").trim();
      if (!token) throw new DiscordError("Falta el token del bot.");
      if (!/^\d{15,25}$/.test(userId)) throw new DiscordError("Tu ID de usuario debe ser numérico (copiado con el modo desarrollador).");
      const me = await call<DUser>(token, "/users/@me");
      if (!me.bot) throw new DiscordError("Ese token no es de un bot. Self Manager solo funciona con bots: Discord prohíbe automatizar cuentas de usuario.");
      const guilds = await call<DGuild[]>(token, "/users/@me/guilds?limit=200");
      await ctx.secrets.set(secretKey(id), JSON.stringify({ token }));
      return { id, spaceId, kind: "discord", name: `${me.username} · ${guilds.length} servidores`, me: userId, error: null };
    },

    async disconnect(account) {
      // Removing the bot from servers is manual (the user kicks it from each server).
      await ctx.secrets.remove(secretKey(account));
    },

    async listPlaces(account) {
      const token = await tokenOf(account);
      const guilds = await call<DGuild[]>(token, "/users/@me/guilds?limit=200");
      const places: Place[] = [];
      for (const g of guilds) {
        for (const c of await guildChannels(token, g.id)) {
          places.push({ id: `${account.id}:${c.id}`, accountId: account.id, name: `${g.name} · #${c.name ?? c.id}`, kind: "channel" });
        }
      }
      return places;
    },

    async fetchNew(account, places, since) {
      const token = await tokenOf(account);
      const cur = readCursor(since);
      const next = { ...cur };
      const out: Message[] = [];
      const start = snowflakeFromTime(Date.now() - DAY_MS);
      for (const p of places) {
        const ch = channelOf(account, p);
        const msgs = await messagesAfter(token, ch, cur[ch] ?? start);
        for (const m of msgs) {
          next[ch] = maxId(next[ch], m.id);
          if (m.author.bot) continue;
          out.push(toMessage(account, m, undefined, p.id));
        }
      }
      return { messages: out, cursor: { value: JSON.stringify(next) } };
    },

    async directToMe(account, since) {
      const token = await tokenOf(account);
      const me = account.me;
      if (!me) return { messages: [], cursor: since };
      const cur = readCursor(since);
      const next = { ...cur };
      const start = snowflakeFromTime(Date.now() - DAY_MS);
      const guilds = await call<DGuild[]>(token, "/users/@me/guilds?limit=200");
      const candidates: DChannel[] = [];
      for (const g of guilds) {
        for (const c of await guildChannels(token, g.id)) {
          if (c.last_message_id && gt(c.last_message_id, cur[c.id] ?? start)) candidates.push(c);
        }
      }
      // Most recently active first; the cap keeps the scan cheap (limitation: busy bots may defer channels).
      candidates.sort((a, b) => (gt(a.last_message_id!, b.last_message_id!) ? -1 : 1));
      const out: Message[] = [];
      for (const c of candidates.slice(0, MAX_SCAN_CHANNELS)) {
        let msgs: DMessage[];
        try {
          msgs = await messagesAfter(token, c.id, cur[c.id] ?? start);
        } catch (e) {
          if (e instanceof DiscordError && e.message.startsWith("Sin acceso")) continue; // channel the bot cannot read
          throw e;
        }
        for (const m of msgs) {
          next[c.id] = maxId(next[c.id], m.id);
          if (m.author.bot) continue;
          const mentioned = m.mentions?.some((u) => u.id === me) || m.referenced_message?.author?.id === me;
          if (mentioned && m.author.id !== me) out.push(toMessage(account, m, c.guild_id));
        }
      }
      return { messages: out, cursor: { value: JSON.stringify(next) } };
    },

    async thread(account, message) {
      const token = await tokenOf(account);
      const ref = parseUrl(message.url);
      if (!ref) return [message];
      const list = await call<DMessage[]>(token, `/channels/${ref.channel}/messages?around=${ref.message}&limit=20`);
      return list.sort(byId).map((m) => toMessage(account, m, ref.guild, message.placeId ?? undefined));
    },

    async sendReply(account, inReplyTo, text) {
      const ref = parseUrl(inReplyTo.url);
      if (!ref) throw new DiscordError("No se puede responder: el mensaje original no tiene un enlace de Discord válido.");
      if (!text.trim()) throw new DiscordError("La respuesta está vacía.");
      const token = await tokenOf(account);
      await call(token, `/channels/${ref.channel}/messages`, {
        method: "POST",
        body: JSON.stringify({
          content: text,
          message_reference: { message_id: ref.message, channel_id: ref.channel, guild_id: ref.guild, fail_if_not_exists: false },
          allowed_mentions: { parse: [], replied_user: true },
        }),
      });
    },
  };
}
