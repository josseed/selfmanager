// Slack in real time through Socket Mode. One SlackSocket per Slack account:
//   apps.connections.open (app-level token xapp-…) → wss url → envelopes, each one acked.
// Message events (user events: message.im / mpim / channels / groups) that matter to the user
// (DM, mention, group mention, @here/@channel, reply in a thread they wrote in) are handed to
// `deliver` right away; the user's own messages go to the `onOwnMessage` listeners.
// Polling in slack.ts stays as fallback. Tokens and message text are never logged.
import type { Account, Message } from "../model";

const API = "https://slack.com/api/";
const BACKOFF_MIN = 1_000;
const BACKOFF_MAX = 60_000;
const GROUPS_TTL = 3_600_000; // user groups of the user: cached 1 h
const GROUPS_RETRY = 600_000; // after a failed lookup, retry in 10 min
const THREADS_MAX = 500;
// Errors that retrying cannot fix: the user has to change the token or the app.
const PERMANENT = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "not_allowed_token_type", "missing_scope", "invalid_arguments", "app_not_socket_mode"]);

const ERRORS: Record<string, string> = {
  invalid_auth: "El token de app no es válido.",
  not_authed: "Falta el token de app.",
  token_revoked: "El token de app fue revocado.",
  token_expired: "El token de app venció.",
  account_inactive: "La cuenta de Slack está desactivada.",
  not_allowed_token_type: "Ese no es un token de app (xapp-…) con permiso connections:write.",
  missing_scope: "El token de app necesita el permiso connections:write.",
  app_not_socket_mode: "Activa Socket Mode en la app de Slack (usa el manifiesto nuevo).",
  ratelimited: "Slack limitó las peticiones. Reintentando.",
};

export type LiveStatus = "off" | "connecting" | "on" | "error";
export type LiveView = { live: LiveStatus; liveError?: string };

/** The part of WebSocket we use (Bun's built-in one satisfies it). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export type OwnMessageListener = (account: Account, message: Message) => void;

export interface SlackSocketOptions {
  account: Account;
  appToken: string;
  fetch: typeof fetch;
  createSocket: (url: string) => SocketLike;
  /** The user token (xoxp-…), for usergroups.*. */
  userToken: (account: Account) => Promise<string | null>;
  /** Builds a Message from a raw event (resolved labels, permalink). */
  build: (account: Account, event: Record<string, any>) => Promise<Message>;
  /** Hands messages that matter to the message engine. */
  deliver: (account: Account, messages: Message[]) => Promise<void>;
  /** Extra source of "I wrote in this thread" (threadKey = `${channel}:${thread_ts}`), e.g. items already replied. */
  participated?: (account: Account, threadKey: string) => boolean;
  onOwnMessage?: OwnMessageListener;
  onStatus?: (view: LiveView) => void;
  /** Persistence of the threads the user wrote in (so it survives restarts). */
  threads?: { load(): string[]; save(keys: string[]): void };
  timers?: Timers;
  random?: () => number;
  now?: () => number;
}

const defaultTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

const cleanCode = (s: unknown) =>
  String(s ?? "")
    .replace(/[^A-Za-z0-9_:,.-]/g, "")
    .slice(0, 60);

class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

async function slackCall(f: typeof fetch, token: string, method: string, params: Record<string, string> = {}): Promise<Record<string, any>> {
  let r: Response;
  try {
    r = await f(API + method, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
  } catch {
    throw new ApiError("No se pudo conectar con Slack. Revisa tu conexión.", "network");
  }
  let j: Record<string, any>;
  try {
    j = await r.json();
  } catch {
    throw new ApiError(`Slack respondió algo inesperado (HTTP ${r.status}).`, "bad_response");
  }
  if (!j.ok) {
    const code = cleanCode(j.error) || "unknown";
    throw new ApiError(ERRORS[code] ?? `Slack devolvió un error (${code}).`, code);
  }
  return j;
}

/** Validates an app-level token (prefix and apps.connections.open) and returns the websocket url. Throws a Spanish message. */
export async function openConnection(f: typeof fetch, appToken: string): Promise<string> {
  if (!appToken.startsWith("xapp-")) throw new ApiError("El token de app debe empezar con xapp-.", "invalid_prefix");
  const j = await slackCall(f, appToken, "apps.connections.open");
  const url = String(j.url ?? "");
  if (!url.startsWith("wss://")) throw new ApiError("Slack no devolvió una dirección de conexión válida.", "bad_response");
  return url;
}

export class SlackSocket {
  private ws: SocketLike | null = null;
  private gen = 0;
  private stopped = true;
  private attempt = 0;
  private timer: unknown = null;
  private chain: Promise<void> = Promise.resolve();
  private view: LiveView = { live: "off" };
  private groups: { ids: Set<string>; at: number; ttl: number } | null = null;
  private threads = new Set<string>();
  private readonly timers: Timers;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(private o: SlackSocketOptions) {
    this.timers = o.timers ?? defaultTimers;
    this.random = o.random ?? Math.random;
    this.now = o.now ?? Date.now;
    for (const k of o.threads?.load() ?? []) this.threads.add(k);
  }

  get status(): LiveView {
    return this.view;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.gen++;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
    this.set({ live: "off" });
  }

  private set(v: LiveView) {
    this.view = v;
    this.o.onStatus?.(v);
  }

  private log(msg: string) {
    console.error(`[slack-live] ${this.o.account.id}: ${msg}`);
  }

  private async connect() {
    if (this.stopped) return;
    const gen = ++this.gen;
    this.timer = null;
    this.set({ live: "connecting" });
    let url: string;
    try {
      url = await openConnection(this.o.fetch, this.o.appToken);
    } catch (e) {
      if (this.stopped || gen !== this.gen) return;
      const code = e instanceof ApiError ? e.code : "";
      const message = e instanceof ApiError ? e.message : "No se pudo conectar con Slack.";
      this.log(`apps.connections.open falló (${code || "error"})`);
      if (PERMANENT.has(code) || code === "invalid_prefix") {
        this.stopped = true;
        this.set({ live: "error", liveError: message });
        return;
      }
      this.set({ live: "error", liveError: message });
      this.retry();
      return;
    }
    if (this.stopped || gen !== this.gen) return;
    let ws: SocketLike;
    try {
      ws = this.o.createSocket(url);
    } catch {
      this.set({ live: "error", liveError: "No se pudo abrir la conexión en vivo." });
      this.retry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (gen === this.gen) this.onFrame(ws, ev.data);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
    ws.onclose = () => {
      if (this.stopped || gen !== this.gen) return;
      this.ws = null;
      this.set({ live: "connecting" });
      this.retry();
    };
  }

  /** Exponential backoff 1 s → 60 s with jitter (±20%). */
  private retry(immediate = false) {
    if (this.stopped) return;
    if (this.timer !== null) this.timers.clear(this.timer);
    const base = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** this.attempt);
    this.attempt++;
    const delay = immediate ? 0 : Math.min(BACKOFF_MAX, Math.round(base * (0.8 + 0.4 * this.random())));
    this.timer = this.timers.set(() => void this.connect(), delay);
  }

  private onFrame(ws: SocketLike, data: unknown) {
    let env: Record<string, any>;
    try {
      env = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer));
    } catch {
      return;
    }
    if (!env || typeof env !== "object") return;
    if (typeof env.envelope_id === "string") {
      try {
        ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
      } catch {
        /* the close handler reconnects */
      }
    }
    switch (env.type) {
      case "hello":
        this.attempt = 0;
        this.set({ live: "on" });
        break;
      case "disconnect": {
        // Slack asks us to reconnect (refresh or maintenance): drop this socket and open a new one now.
        this.gen++;
        this.ws = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        this.set({ live: "connecting" });
        this.attempt = 0;
        this.retry(true);
        break;
      }
      case "events_api": {
        const team = env.payload?.team_id;
        const mine = this.o.account.teamId;
        if (team && mine && team !== mine) return;
        const ev = env.payload?.event;
        if (ev && typeof ev === "object") this.chain = this.chain.then(() => this.handle(ev)).catch(() => this.log("evento no procesado"));
        break;
      }
    }
  }

  // ---- Event filters -------------------------------------------------------------------------

  /** Does the user's group membership include any of these `<!subteam^S…>` ids? Cached 1 h. */
  private async inMyGroups(ids: string[]): Promise<boolean> {
    const now = this.now();
    if (!this.groups || now - this.groups.at > this.groups.ttl) {
      let set = new Set<string>();
      let ttl = GROUPS_TTL;
      try {
        const token = await this.o.userToken(this.o.account);
        if (!token) throw new ApiError("sin token", "not_authed");
        const list = await slackCall(this.o.fetch, token, "usergroups.list", { include_users: "false" });
        for (const g of (list.usergroups ?? []) as Record<string, any>[]) {
          if (!g.id) continue;
          const u = await slackCall(this.o.fetch, token, "usergroups.users.list", { usergroup: String(g.id) });
          if (((u.users ?? []) as string[]).includes(this.o.account.me ?? "")) set.add(String(g.id));
        }
      } catch (e) {
        this.log(`no se pudieron leer los grupos (${e instanceof ApiError ? e.code : "error"})`);
        set = this.groups?.ids ?? new Set();
        ttl = GROUPS_RETRY;
      }
      this.groups = { ids: set, at: now, ttl };
    }
    return ids.some((id) => this.groups!.ids.has(id));
  }

  private rememberThread(key: string) {
    if (this.threads.has(key)) return;
    this.threads.add(key);
    while (this.threads.size > THREADS_MAX) this.threads.delete(this.threads.values().next().value as string);
    this.o.threads?.save([...this.threads]);
  }

  private wroteIn(key: string) {
    return this.threads.has(key) || (this.o.participated?.(this.o.account, key) ?? false);
  }

  private async handle(ev: Record<string, any>) {
    const { account } = this.o;
    if (ev.type !== "message") return;
    if (ev.subtype && ev.subtype !== "thread_broadcast" && ev.subtype !== "file_share") return;
    if (ev.bot_id || !ev.user || !ev.channel || !ev.ts) return;
    const channel = String(ev.channel);
    const ts = String(ev.ts);
    const text = String(ev.text ?? "");

    if (ev.user === account.me) {
      // A thread started or answered by the user is one they participate in.
      this.rememberThread(`${channel}:${ev.thread_ts ?? ts}`);
      if (this.o.onOwnMessage) {
        const m = await this.o.build(account, ev);
        this.o.onOwnMessage(account, m);
      }
      return;
    }

    const type = String(ev.channel_type ?? "");
    const me = account.me ?? "";
    let relevant = type === "im" || type === "mpim";
    if (!relevant && me && text.includes(`<@${me}`)) relevant = true;
    if (!relevant && (type === "channel" || type === "group" || type === "") && /<!(here|channel|everyone)(\||>)/.test(text)) relevant = true;
    if (!relevant && ev.thread_ts && this.wroteIn(`${channel}:${ev.thread_ts}`)) relevant = true;
    if (!relevant) {
      const subteams = [...text.matchAll(/<!subteam\^([A-Z0-9]+)/g)].map((x) => x[1]!);
      if (subteams.length && (await this.inMyGroups(subteams))) relevant = true;
    }
    if (!relevant) return;
    await this.o.deliver(account, [await this.o.build(account, ev)]);
  }

  /** Test helper: waits until queued events are handled. */
  idle(): Promise<void> {
    return this.chain;
  }
}

// ---- All accounts -------------------------------------------------------------------------------

export interface SlackLiveOptions extends Omit<SlackSocketOptions, "account" | "appToken" | "onStatus" | "threads" | "onOwnMessage"> {
  threadStore?: (account: Account) => SlackSocketOptions["threads"];
}

/** Keeps one socket per account, exposes their state and the own-message hook. */
export class SlackLive {
  private sockets = new Map<string, SlackSocket>();
  private views = new Map<string, LiveView>();
  private listeners = new Set<OwnMessageListener>();

  constructor(private o: SlackLiveOptions) {}

  /** Optional hook for the follow-up feature: called with every message the user writes (seen live). */
  onOwnMessage(fn: OwnMessageListener): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  view(accountId: string): LiveView {
    return this.views.get(accountId) ?? { live: "off" };
  }

  start(account: Account, appToken: string) {
    this.stop(account.id);
    const s = new SlackSocket({
      ...this.o,
      account,
      appToken,
      threads: this.o.threadStore?.(account),
      onOwnMessage: (a, m) => {
        for (const fn of this.listeners) {
          try {
            fn(a, m);
          } catch {
            /* a listener must not break the socket */
          }
        }
      },
      onStatus: (v) => this.views.set(account.id, v),
    });
    this.sockets.set(account.id, s);
    s.start();
  }

  socket(accountId: string) {
    return this.sockets.get(accountId);
  }

  stop(accountId: string) {
    this.sockets.get(accountId)?.stop();
    this.sockets.delete(accountId);
    this.views.delete(accountId);
  }

  stopAll() {
    for (const id of [...this.sockets.keys()]) this.stop(id);
  }
}
