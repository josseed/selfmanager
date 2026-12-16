// HTTP routes of the core (see contract.ts). main.ts only wires this to Bun.serve.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnalysisEngine, AnalysisError, analysisProjectIds, loadSettings as loadAnalysisSettings } from "./agents/analysis";
import { DuplicateEngine, LIMITS as MERGE_LIMITS } from "./agents/duplicates";
import { SEARCH_DEFAULT_LIMIT, SessionSearch } from "./agents/search";
import { TopicEngine } from "./agents/topics";
import type { AgentAdapter } from "./agents/types";
import type { CliCall } from "./ai/shared";
import type { AgentContext, AI, AiHost } from "./ai/types";
import { backfillUsage, recordUsage, usageFor } from "./usage";
import { ConnectorRegistry } from "./connectors/registry";
import { adoptOrphans, restoreTombstone, reuseId, saveTombstone } from "./accounts";
import { SlackLive, openConnection, type SocketLike, type Timers } from "./connectors/slack-socket";
import { FileCache, type FileRef } from "./files";
import { isGone, type ConnectorContext, type MessageConnector } from "./connectors/types";
import type { AiChoice, AppState, MonitorView, SpaceView, ThreadRes, TopicMergeReq, TopicUpdateReq, SessionTopicReq, AnalysisSettingsReq, DismissReq, AreaUpdateReq, TopicAreaReq, SessionAiSearchReq } from "./contract";
import { DEFAULT_PROFILE } from "./conversations";
import { seedDemo } from "./demo";
import { accountCursorKeys, MessageEngine, monitorCursorPrefix } from "./messages";
import { canActivateFollowUp } from "./model";
import { Callbacks } from "./callbacks";
import { DEFAULT_FLOW_TEMPLATE, FLOW_DAILY_CAP, FLOW_LIMITS, FLOW_MAX_RUNNING, FLOW_VARIABLES, FlowEngine, renderFlowPrompt } from "./flows";
import { dropHealth, healthOf, startOfDay } from "./monitor-health";
import type { Account, AgentIdentity, AgentSession, Item, Message, Monitor, MonitorFlow, Place } from "./model";
import { handleOpen, spawnOpen, type OpenRunner } from "./open";
import { Notices, badgeCount } from "./notices";
import { addBusinessHours } from "./business-hours";
import { buildQueue, buildResolved, buildSnoozed, buildWaiting } from "./queue";
import type { Store } from "./store";
import { Sync } from "./sync";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
const bad = (m: string) => new HttpError(400, m);
const notFound = () => new HttpError(404, "not found");
/** Messages shown (and given to drafts and T3) around a conversation item. */
const CONTEXT_LIMIT = 50;

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });

type Body = Record<string, unknown>;

/** A string field of 1..max chars (or empty when `optional`). */
function str(b: Body, key: string, max: number, optional = false): string | undefined {
  const v = b[key];
  if (v === undefined && optional) return undefined;
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max) throw bad(`invalid ${key}`);
  return v;
}

const spaceFields = (b: Body, partial: boolean) => {
  const o = partial ? true : false;
  const name = str(b, "name", 60, o)?.trim();
  const letter = str(b, "letter", 8, o);
  if (letter !== undefined && [...letter].length !== 1) throw bad("invalid letter");
  const color = str(b, "color", 32, o);
  return { name, letter, color };
};

/** Validates the agent identity of PUT-like space updates: null clears it. */
function agentField(b: Body): AgentIdentity | null | undefined {
  const v = (b as Record<string, unknown>).agent;
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw bad("invalid agent");
  const o = v as Body;
  const name = str(o, "name", 60)!.trim();
  const avatar = o.avatarUrl;
  if (avatar !== undefined && avatar !== null && (typeof avatar !== "string" || avatar.length > 500)) throw bad("invalid avatarUrl");
  const avatarUrl = typeof avatar === "string" && avatar.trim() ? avatar.trim() : null;
  if (avatarUrl && !/^https:\/\/\S+$/.test(avatarUrl)) throw bad("avatarUrl must be an https URL");
  const sig = o.signature;
  if (sig !== undefined && sig !== null && (typeof sig !== "string" || sig.length > 120 || /[\r\n]/.test(sig))) throw bad("invalid signature");
  const signature = typeof sig === "string" && sig.trim() ? sig.trim() : null;
  return { name, avatarUrl, signature, byDefault: o.byDefault === true };
}

export interface AppOptions {
  /** App data folder; the analysis project folders live inside it. Tests pass a temp dir. */
  dataDir?: string;
  store: Store;
  token: string;
  adapter: AgentAdapter;
  /** Poll intervals of the sync loop (ms). Tests pass small values. */
  intervals?: { fast: number; slow: number };
  /** Message connectors (already built with their context). Default: none. */
  connectors?: MessageConnector[];
  /** Detection + one AI per (provider, account) over the user's own CLIs. null = no AI at all. */
  ai?: AiHost | null;
  /** Keychain access (tests pass a fake). Default: in memory. */
  secrets?: ConnectorContext["secrets"];
  /** Minimum ms between message-engine passes of the scheduled loop. */
  messageInterval?: number;
  /** Wait (ms) after the sync sees changed sessions before the automatic topic run. Default 20 s. */
  topicDebounce?: number;
  /** Runs /usr/bin/open (tests pass a fake). */
  openRunner?: OpenRunner;
  /** Slack Socket Mode plumbing; tests pass fakes (no network). Default: global fetch and WebSocket. */
  /** Wave 8: tuning of the conversation worker (tests pass tickMs 0 and call `conversations.drain()`). */
  conversations?: { quietMs?: number; capMs?: number; tickMs?: number; retryMs?: number; now?: () => number };
  live?: { fetch?: typeof fetch; createSocket?: (url: string) => SocketLike; timers?: Timers; random?: () => number };
}

const PLACE_KINDS = new Set<string>(["channel", "inbox", "label", "filter", "dm"]);

function memorySecrets(): ConnectorContext["secrets"] {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    remove: async (k) => void m.delete(k),
  };
}

const AI_DEFAULT_KEY = "ai.default";
const aiSpaceKey = (spaceId: string) => `ai.space.${spaceId}`;
const choiceKey = (c: AiChoice) => `${c.provider}:${c.account}`;

function parseChoice(raw: string | null): AiChoice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AiChoice>;
    if ((v.provider === "claude" || v.provider === "codex") && typeof v.account === "string" && v.account) {
      return { provider: v.provider, account: v.account };
    }
  } catch {
    /* corrupt setting: same as unset */
  }
  return null;
}

export function createApp({ store, token, adapter, intervals, connectors, ai: host = null, secrets = memorySecrets(), messageInterval, topicDebounce, openRunner = spawnOpen, conversations: convOpts, dataDir = join(tmpdir(), "selfmanager-data"), live: liveOpts }: AppOptions) {
  const registry = new ConnectorRegistry(connectors);
  const files = new FileCache({ store, registry, dataDir });
  /** Last AI failure per provider/account; cleared by the next success. */
  const aiErrors = new Map<string, string>();
  const isDemo = () => store.getSetting("demo") === "1";

  const appDefault = () => parseChoice(store.getSetting(AI_DEFAULT_KEY));
  const spaceChoice = (spaceId: string) => (spaceId ? parseChoice(store.getSetting(aiSpaceKey(spaceId))) : null);

  /** Why a choice cannot be used right now, or null when installed and logged in. */
  async function unusableReason(c: AiChoice): Promise<string | null> {
    const p = (await host!.providers()).find((x) => x.provider === c.provider);
    if (!p?.installed) return `${c.provider === "claude" ? "Claude Code" : "Codex"} no está instalado`;
    const a = p.accounts.find((x) => x.account === c.account);
    if (!a) return `No existe la carpeta ${c.account}`;
    if (!a.loggedIn) return `Sesión no iniciada en ${c.account}`;
    return null;
  }

  /** Records failures/successes of the choice so AppState.ai.error can show them. */
  function tracked(c: AiChoice, inner: AI): AI {
    const k = choiceKey(c);
    const wrap = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
      try {
        const r = await fn(...a);
        aiErrors.delete(k);
        return r;
      } catch (e) {
        aiErrors.set(k, e instanceof Error ? e.message : "Error de IA");
        throw e;
      }
    };
    return {
      ready: inner.ready.bind(inner),
      classify: wrap(inner.classify.bind(inner)),
      summarize: wrap(inner.summarize.bind(inner)),
      draft: wrap(inner.draft.bind(inner)),
      agentPrompt: wrap(inner.agentPrompt.bind(inner)),
      brief: wrap(inner.brief.bind(inner)),
      digest: wrap(inner.digest.bind(inner)),
      cluster: wrap(inner.cluster.bind(inner)),
      areas: wrap(inner.areas.bind(inner)),
      analyze: wrap(inner.analyze.bind(inner)),
      findSessions: wrap(inner.findSessions.bind(inner)),
    };
  }

  /** One line in the usage log per AI call (never the text). */
  function recordCliUsage(spaceId: string, c: AiChoice, call: CliCall) {
    const u = call.usage;
    recordUsage(store, {
      spaceId: spaceId || null, source: "cli", operation: call.operation, provider: c.provider, account: c.account,
      model: u?.model ?? null, effort: null, tier: call.tier, durationMs: u?.durationMs ?? call.wallMs,
      inputTokens: u?.inputTokens ?? null, outputTokens: u?.outputTokens ?? null, cacheReadTokens: u?.cacheReadTokens ?? null,
      cacheWriteTokens: u?.cacheWriteTokens ?? null, costUsd: u?.costUsd ?? null, ok: call.ok, error: call.error, threadId: null, url: null,
    });
  }

  /** The usable AI of a space: its override, else the app default; null when none/not ready/demo. Never throws. */
  async function aiFor(spaceId: string): Promise<AI | null> {
    if (!host || isDemo()) return null;
    const chosen = spaceChoice(spaceId) ?? appDefault();
    if (!chosen) return null;
    try {
      if (await unusableReason(chosen)) return null;
      const inner = host.forChoice(chosen, (call) => recordCliUsage(spaceId, chosen, call));
      return (await inner.ready()) ? tracked(chosen, inner) : null;
    } catch {
      return null;
    }
  }

  const notices = new Notices(store);
  const engine = new MessageEngine({ store, registry, ai: aiFor, interval: messageInterval, notices, conversations: convOpts });
  const conversations = engine.conversations;
  const analysis = new AnalysisEngine({ store, adapter, dataDir });
  const duplicates = new DuplicateEngine({ store, adapter, analysis });
  const topics = new TopicEngine({ store, adapter, ai: aiFor, debounceMs: topicDebounce, analysis });
  const search = new SessionSearch({ store, adapter, topics, activeSpace: () => activeSpaceId(), autoContinue: true });
  const callbacks = new Callbacks(dataDir, token, store, notices);
  const flows = new FlowEngine({ callbacks, send: sendAutomatic, store, adapter, notices, isDemo, thread: (item) => threadAny(item), draft: (item) => flowDraft(item) });
  const sync = new Sync(store, adapter, intervals, engine, notices, (spaceId) => topics.notifyChanged(spaceId), async () => {
    await flows.step();
    if (!isDemo()) await backfillUsage(store, adapter, (spaceId) => loadAnalysisSettings(store, spaceId).model).catch(() => undefined);
    await analysis.step();
    await duplicates.poll().catch(() => undefined);
    await search.step();
  });
  const sending = new Set<string>(); // items with a reply in flight

  // Slack in real time (Socket Mode). The xapp token lives in the Keychain as `account:<id>:app`.
  const liveFetch = liveOpts?.fetch ?? globalThis.fetch; // not `fetch`: createApp has its own handler with that name
  const appKey = (accountId: string) => `account:${accountId}:app`;
  const threadsKey = (accountId: string) => `live.threads.${accountId}`;
  const live = new SlackLive({
    fetch: liveFetch,
    createSocket: liveOpts?.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike),
    timers: liveOpts?.timers,
    random: liveOpts?.random,
    userToken: (account) => secrets.get(`account:${account.id}`),
    build: async (account, event) => {
      const c = registry.get(account.kind);
      if (!c?.liveMessage) throw new Error("connector without live support");
      return c.liveMessage(account, event);
    },
    deliver: (account, messages) => engine.ingest(account, messages, "direct"),
    participated: (account, key) =>
      store.list("item", account.spaceId).some((i) => i.repliedAt !== null && i.message?.accountId === account.id && i.message.threadKey === key),
    threadStore: (account) => ({
      load: () => {
        try {
          const v = JSON.parse(store.getSetting(threadsKey(account.id)) ?? "[]");
          return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
        } catch {
          return [];
        }
      },
      save: (keys) => store.setSetting(threadsKey(account.id), JSON.stringify(keys)),
    }),
  });
  // Your own messages (live) re-open the analysis of their conversation (you may have answered or now wait on someone).
  live.onOwnMessage((account, m) => engine.touchOwn(account, m));

  const hasSecret = (key: string) => secrets.get(key).then((v) => v !== null && v !== "", () => false);

  function activeSpaceId(): string {
    const saved = store.getSetting("activeSpace");
    return saved && store.get("space", saved) ? saved : (store.list("space").sort((a, b) => a.order - b.order)[0]?.id ?? "");
  }

  const followUpHours = (spaceId: string) => engine.followUpHours(spaceId);

  /** Everything the UI needs, scoped to the active space only. */
  /** First name from the space's accounts; asks the connectors once (in the background) for those not known yet. */
  const askedName = new Set<string>();
  function ownerNameOf(spaceId: string): string | null {
    const accounts = store.list("account").filter((a) => a.spaceId === spaceId);
    const known = accounts.find((a) => a.meName)?.meName;
    if (known) return known.split(/\s+/)[0] ?? null;
    if (store.getSetting("demo") === "1") return null;
    for (const a of accounts) {
      const c = registry.get(a.kind);
      if (!c?.myName || askedName.has(a.id) || a.meName === null) continue;
      askedName.add(a.id);
      c.myName(a).then((n) => { if (store.get("account", a.id)) store.update("account", a.id, { meName: n }); }).catch(() => {});
    }
    return null;
  }

  async function state(): Promise<AppState> {
    const spaceId = activeSpaceId();
    const spaces = store.list("space").sort((a, b) => a.order - b.order);
    const items = spaceId ? store.list("item", spaceId) : [];
    const accounts = spaceId ? store.list("account", spaceId) : [];
    const places = store.list("place").filter((p) => accounts.some((a) => a.id === p.accountId));
    const monitors: MonitorView[] = (spaceId ? store.list("monitor", spaceId) : []).map((m) => {
      // Wave 8: what the AI closed by itself stays listed in its monitor.
      const mine = items.filter((i) => i.monitorId === m.id && !i.supersededBy && (i.state !== "done" || i.conversation?.autoClosed));
      const open = mine.filter((i) => i.state !== "done");
      const h = healthOf(store, m.id, Date.now());
      const today = startOfDay(Date.now());
      return {
        ...m,
        sources: m.placeIds.flatMap((id) => {
          const p = places.find((x) => x.id === id);
          const a = p && accounts.find((x) => x.id === p.accountId);
          return p && a ? [{ placeId: p.id, name: p.name, placeKind: p.kind, accountId: a.id, accountKind: a.kind, accountName: a.name }] : [];
        }),
        counts: {
          // A conversation counts by what the AI decided; "esperas" is work you wait on, not yours.
          work: open.filter((i) => (i.conversation ? i.conversation.status === "te_toca" : i.verdict === "work")).length,
          waiting: open.filter((i) => i.conversation?.status === "esperas").length,
          doubt: open.filter((i) => !i.conversation && i.verdict === "doubt").length,
        },
        messages: mine,
        health: {
          checkedAt: h.checkedAt, readToday: h.readToday,
          // Today = local day of this process.
          forYouToday: mine.filter((i) => i.conversation?.status === "te_toca" && Date.parse(i.conversation.analyzedAt) >= today).length,
          discardedToday: mine.filter((i) => i.conversation?.autoClosed && Date.parse(i.conversation.autoClosed.at) >= today).length,
        },
        failures: engine.failures(m),
        botsSeen: h.botsSeen,
        flowIssue: flows.issue(m),
        flowToday: m.flow ? flows.openedToday(m.id) : 0,
      };
    });
    const hidden = analysisProjectIds(store); // analysis projects are not shown as normal projects
    const all = store.list("agentProject").filter((p) => !hidden.has(p.id));
    const projects = spaceId ? all.filter((p) => p.spaceId === spaceId) : [];
    const sessions = store
      .list("agentSession")
      .filter((s) => projects.some((p) => p.id === s.projectId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      demo: store.getSetting("demo") === "1",
      needsSetup: spaces.length === 0,
      spaces: spaces.map(({ id, name, letter, color, agent }): SpaceView => ({ id, name, letter, color, agent: agent ?? null, ownerName: ownerNameOf(id) })),
      activeSpaceId: spaceId,
      queue: buildQueue(items),
      waiting: buildWaiting(items),
      followUpHours: followUpHours(spaceId),
      triage: {
        profile: spaceId ? conversations.profileOf(spaceId) : DEFAULT_PROFILE,
        corrections: spaceId ? conversations.corrections(spaceId) : [],
        autoClosedToday: spaceId ? conversations.autoClosedToday(spaceId) : [],
        pending: spaceId ? conversations.pendingCount(spaceId) : 0,
        error: spaceId ? conversations.error(spaceId) : null,
      },
      snoozed: buildSnoozed(items),
      resolved: buildResolved(items),
      monitors,
      accounts: accounts.map((a) => (registry.get(a.kind)?.liveMessage ? { ...a, ...live.view(a.id) } : a)),
      agents: { projects, sessions, unassigned: all.filter((p) => p.spaceId === null), error: sync.error },
      tools: { t3: sync.detection },
      notices: notices.visible(spaceId).map(({ id, itemId, title, body }) => ({ id, itemId, title, body })),
      badge: badgeCount(items),
      settings: { notifications: notices.enabled() },
      connectors: await Promise.all(
        registry.list().map(async (c) => ({
          ...c.info,
          // Whether POST /items/:id/reply works for this connector (the UI shows the reply box only then).
          canReply: !!c.sendReply,
          // Only connectors with app-scope fields need an installation-wide secret.
          appConfigured: c.info.fields.some((f) => f.scope === "app") ? await hasSecret(`connector:${c.info.kind}`) : true,
        })),
      ),
      ai: await aiView(spaceId),
      flow: { defaultTemplate: DEFAULT_FLOW_TEMPLATE, variables: FLOW_VARIABLES, maxRunning: FLOW_MAX_RUNNING, dailyCap: FLOW_DAILY_CAP },
    };
  }

  async function aiView(spaceId: string): Promise<AppState["ai"]> {
    const def = appDefault();
    const own = spaceChoice(spaceId);
    const chosen = own ?? def;
    // Demo mode never touches the CLIs, not even to detect them.
    if (!host || isDemo()) return { providers: [], appDefault: def, spaceChoice: own, effective: null, ready: false, error: null };
    const providers = await host.providers().catch(() => []);
    const reason = chosen ? await unusableReason(chosen).catch(() => null) : null;
    const effective = chosen && !reason ? chosen : null;
    const error = chosen ? (aiErrors.get(choiceKey(chosen)) ?? reason) : null;
    return { providers, appDefault: def, spaceChoice: own, effective, ready: effective !== null, error };
  }

  /** An item of the active space, or 404 (also when it belongs to another space). */
  function activeItem(id: string): Item {
    const item = store.get("item", id);
    if (!item || item.spaceId !== activeSpaceId()) throw notFound();
    return item;
  }

  async function sendReply(item: Item, text: string, asAgent: boolean, target: ReturnType<typeof itemMessage>) {
    const { message, account, connector } = target;
    if (!connector.sendReply) throw bad("connector cannot send replies");
    const identity = asAgent ? store.get("space", item.spaceId)?.agent ?? null : undefined;
    if (identity === null) throw bad("this space has no agent identity");
    // Conversation items take any number of replies (the AI re-analyses after each); the rest only one.
    if ((!item.conversation && item.repliedAt) || sending.has(item.id)) throw new HttpError(409, "already replied");
    sending.add(item.id);
    let sent: Message | void;
    try {
      // Never retried automatically: if this fails the user decides whether to click again.
      sent = await connectorCall(() => connector.sendReply!(account, message, text, identity ?? undefined));
    } finally {
      sending.delete(item.id);
    }
    if (item.conversation) {
      // Conversation item: stays where it is; the AI re-analyses it now (with the sent message) and moves it.
      const at = new Date().toISOString();
      const current = store.get("item", item.id);
      if (!current) return item;
      const updated = current.message?.id !== message.id ? current : store.update("item", item.id, {
        repliedAt: at, ...(current.draft === item.draft ? { draft: null } : {}),
      })!;
      engine.reanalyzeAfterReply(account, updated, sent || undefined);
      return updated;
    }
    // If what you sent asks something, follow it (reads only; never blocks or fails the reply).
    if (sent) engine.trackReply(account, item, sent);
    return store.update("item", item.id, { repliedAt: new Date().toISOString(), closedAt: new Date().toISOString(), state: "done" })!;
  }

  async function sendAutomatic(item: Item, text: string) {
    notDemo();
    const message = item.message;
    const account = message && store.get("account", message.accountId);
    const connector = account && registry.get(account.kind);
    if (!message || !account || account.spaceId !== item.spaceId || !connector || !item.conversation)
      throw bad("invalid conversation");
    const asAgent = connector.info.sendsAs !== "bot" && !!store.get("space", item.spaceId)?.agent?.byDefault;
    await sendReply(item, text, asAgent, { account, connector, message });
  }

  /** An account of the active space with its connector, or 404. */
  function activeAccount(id: string): { account: Account; connector: MessageConnector } {
    const account = store.get("account", id);
    if (!account || account.spaceId !== activeSpaceId()) throw notFound();
    const connector = registry.get(account.kind);
    if (!connector) throw new HttpError(409, "connector not available");
    return { account, connector };
  }

  function notDemo() {
    if (store.getSetting("demo") === "1") throw new HttpError(409, "not available in demo mode");
  }

  async function connectorCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw new HttpError(502, e instanceof Error ? e.message : "connector error");
    }
  }

  /** The message of an item plus its account and connector (both in the active space), or an error. */
  function itemMessage(item: Item): { message: Message; account: Account; connector: MessageConnector } {
    if (!item.message) throw bad("item has no message");
    const { account, connector } = activeAccount(item.message.accountId);
    return { message: item.message, account, connector };
  }

  /** The AI of the item's space when usable; otherwise a 409. */
  async function needAI(spaceId: string): Promise<AI> {
    const u = await aiFor(spaceId);
    if (!u) throw new HttpError(409, "AI is not configured");
    return u;
  }

  /**
   * The messages around an item. A conversation item shows exactly the conversation the AI analysed
   * (its DM, group or thread), never the unrelated channel messages around a top-level post.
   */
  async function contextOf(item: Item, account: Account, connector: MessageConnector, message: Message): Promise<Message[]> {
    const ref = item.conversation?.ref;
    if (ref && connector.conversation) return connector.conversation(account, ref, CONTEXT_LIMIT);
    return connector.thread(account, message);
  }

  async function threadOf(item: Item): Promise<Message[]> {
    if (!item.message) return [];
    const { account, connector } = itemMessage(item);
    try {
      const t = await contextOf(item, account, connector, item.message);
      return t.length ? t : [item.message];
    } catch {
      return [item.message]; // context is best effort
    }
  }

  /**
   * Wave 12: the conversation of an item of ANY space (flows run in the background for every space).
   * Best effort: the stored message alone when the account or connector is gone or the read fails.
   */
  async function threadAny(item: Item): Promise<Message[]> {
    if (!item.message) return [];
    const account = store.get("account", item.message.accountId);
    const connector = account ? registry.get(account.kind) : undefined;
    if (!account || !connector) return [item.message];
    try {
      const t = await contextOf(item, account, connector, item.message);
      return t.length ? t : [item.message];
    } catch (e) {
      if (isGone(e)) conversations.gone(item); // deleted at the source: it closes (a flow then skips it)
      return [item.message];
    }
  }

  /**
   * The chosen images of the conversation, downloaded to the app's folder, as a prompt section with their paths
   * (T3's CLI takes no attachments; the agent opens them from disk). 502 with the reason when one cannot be read.
   */
  async function imagesSection(item: Item, ids: string[]): Promise<string> {
    const lines: string[] = [];
    for (const id of [...new Set(ids)]) {
      const ref = await fileOf(item, id);
      try {
        const { path } = await files.path(ref);
        lines.push(`- ${path} (${ref.file.name})`);
      } catch (e) {
        throw new HttpError(502, e instanceof Error ? e.message : "No se pudo descargar una imagen.");
      }
    }
    return `\n\nImágenes de la conversación (ábrelas desde estas rutas para verlas):\n${lines.join("\n")}`;
  }

  /** An image of the item's conversation (read again when the UI never loaded it), or 404. */
  async function fileOf(item: Item, fileId: string): Promise<FileRef> {
    const accountId = item.message?.accountId;
    if (!accountId) throw notFound();
    let ref = files.get(accountId, fileId);
    if (!ref && item.message) {
      files.remember([item.message, ...(await threadAny(item))]);
      ref = files.get(accountId, fileId);
    }
    if (!ref) throw notFound();
    return ref;
  }

  /** Wave 12: the draft a flow writes when its T3 session ends (same as "Borrador con IA"). null = no usable AI. */
  async function flowDraft(item: Item): Promise<string | null> {
    if (!item.message) return null;
    const model = await aiFor(item.spaceId);
    if (!model) return null;
    const account = store.get("account", item.message.accountId);
    return model.draft(item, await threadAny(item), account?.me ?? account?.name ?? "", await agentContextOf(item));
  }

  /** Wave 12: the `flow` of a monitor body. undefined = not given (keep), null = remove. */
  function flowOf(b: Body, space: string, prev: MonitorFlow | null | undefined): MonitorFlow | null | undefined {
    const raw = b.flow;
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw bad("invalid flow");
    const o = raw as Body;
    if (typeof o.enabled !== "boolean") throw bad("invalid flow.enabled");
    const projectId = str(o, "projectId", 200)!;
    const template = str(o, "template", FLOW_LIMITS.template)!;
    const project = store.get("agentProject", projectId);
    if (!project || project.spaceId !== space || analysisProjectIds(store).has(project.id)) throw bad("invalid flow.projectId");
    if (o.enabled && !adapter.start) throw bad("adapter cannot start sessions");
    const now = new Date().toISOString();
    // Switching it on starts from now: conversations that already waited on you are left alone.
    const enabledAt = o.enabled && !prev?.enabled ? now : (prev?.enabledAt ?? now);
    return { enabled: o.enabled, enabledAt, projectId, template, autoSend: o.autoSend === true, callbacks: o.callbacks === true };
  }

  /** The item's T3 session as draft context: all its messages, else the stored last reply. Best effort, null when none. */
  async function agentContextOf(item: Item): Promise<AgentContext | null> {
    const run = item.agentRun;
    if (!run) return null;
    if (adapter.readThread) {
      try {
        const messages = await adapter.readThread(run.sessionId, 200); // the whole session: the brief and everything done since
        if (messages.some((m) => m.text.trim())) return { status: run.status, messages };
      } catch {
        /* fall back to the stored reply */
      }
    }
    return run.reply ? { status: run.status, messages: [{ role: "assistant", text: run.reply }] } : null;
  }

  /** Wave 11: bot names to skip: <= 30, each <= 80 chars, trimmed, deduped (case-insensitive). Undefined = not given. */
  function ignoredBotsOf(b: Body): string[] | undefined {
    const raw = b.ignoredBots;
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length > 30) throw bad("invalid ignoredBots");
    const out = new Map<string, string>();
    for (const n of raw) {
      if (typeof n !== "string" || n.trim().length > 80) throw bad("invalid ignoredBots");
      const t = n.trim();
      if (t && !out.has(t.toLowerCase())) out.set(t.toLowerCase(), t);
    }
    return [...out.values()];
  }

  /** Validates the places of a monitor body: they must belong to accounts of the active space. */
  function monitorPlaces(b: Body, space: string): Place[] {
    const raw = b.places;
    if (!Array.isArray(raw) || raw.length > 200) throw bad("invalid places");
    return raw.map((p): Place => {
      if (!p || typeof p !== "object") throw bad("invalid places");
      const o = p as Body;
      const id = str(o, "id", 300)!;
      const accountId = str(o, "accountId", 200)!;
      const name = str(o, "name", 200)!;
      const kind = o.kind;
      if (typeof kind !== "string" || !PLACE_KINDS.has(kind)) throw bad("invalid place kind");
      const acc = store.get("account", accountId);
      if (!acc || acc.spaceId !== space) throw notFound();
      const known = store.get("place", id);
      if (known && known.accountId !== accountId) throw bad("invalid place id");
      return { id, accountId, name, kind: kind as Place["kind"] };
    });
  }

  async function analysisCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AnalysisError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  async function agentCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw new HttpError(502, e instanceof Error ? e.message : "agent error");
    }
  }

  async function route(req: Request, url: URL): Promise<Response> {
    const { pathname } = url;
    const post = req.method === "POST";
    if (req.method === "GET" && pathname === "/state") return json(await state());
    if (req.method === "GET" && pathname === "/usage") {
      const d = Number(url.searchParams.get("days") ?? 30);
      return json(usageFor(store, activeSpaceId(), [7, 30, 90].includes(d) ? d : 30));
    }
    const seg = pathname.split("/").filter(Boolean).map(decodeURIComponent);

    if (req.method === "GET" && seg[0] === "accounts" && seg[2] === "places" && seg.length === 3) {
      const { account, connector } = activeAccount(seg[1]);
      return json(await connectorCall(() => connector.listPlaces(account)));
    }
    if (req.method === "GET" && seg[0] === "items" && seg.length === 3 && seg[2] === "thread") {
      const item = activeItem(seg[1]);
      const { message, account, connector } = itemMessage(item);
      let got: Message[];
      try {
        got = await contextOf(item, account, connector, message);
      } catch (e) {
        if (!isGone(e)) throw new HttpError(502, e instanceof Error ? e.message : "connector error");
        // Deleted at the source: the conversation closes by itself and the stored message is all there is.
        const closed = conversations.gone(item);
        files.remember([message]);
        return json({ messages: [message], focusId: message.id, gone: closed.conversation?.why || "El mensaje fue borrado." } satisfies ThreadRes);
      }
      const messages = got.some((m) => m.id === message.id)
        ? got
        : [...got, message].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      files.remember(messages);
      return json({ messages, focusId: message.id } satisfies ThreadRes);
    }
    if (req.method === "GET" && seg[0] === "items" && seg.length === 4 && seg[2] === "files") {
      const item = activeItem(seg[1]);
      const ref = await fileOf(item, seg[3]);
      try {
        const { bytes, mimetype } = await files.read(ref, url.searchParams.get("thumb") === "1");
        return new Response(bytes, {
          headers: { "content-type": mimetype, "cache-control": "private, max-age=86400", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" },
        });
      } catch (e) {
        throw new HttpError(502, e instanceof Error ? e.message : "No se pudo leer la imagen.");
      }
    }
    if (req.method === "GET" && pathname === "/agents/map") {
      await analysis.ensureProviders(); // Ajustes reads the account list once: never answer with the fallback
      return json(topics.map(activeSpaceId()));
    }
    if (req.method === "GET" && pathname === "/agents/search") {
      const status = url.searchParams.get("status");
      if (status && !["working", "waiting", "done", "failed"].includes(status)) throw bad("invalid status");
      const limit = Number(url.searchParams.get("limit") ?? SEARCH_DEFAULT_LIMIT);
      const space = activeSpaceId();
      return json(space ? search.search(space, url.searchParams.get("q") ?? "", (status as AgentSession["status"] | null) ?? undefined, limit) : { hits: [], index: { indexed: 0, total: 0, running: false } });
    }
    if (!post) throw notFound();

    const readBody = async (): Promise<Body> => {
      const b = await req.json().catch(() => null);
      if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("invalid body");
      return b as Body;
    };

    if (pathname === "/follow-ups/activate") {
      notDemo();
      if (!adapter.send) throw bad("T3 no permite continuar sesiones");
      const { targets, autoSend } = await readBody();
      if (!Array.isArray(targets) || !targets.length || targets.length > 100 || typeof autoSend !== "boolean")
        throw bad("Selección de seguimiento inválida");
      const selected = targets.map(target => {
        if (!target || typeof target.id !== "string") throw bad("Solicitud inválida");
        const item = activeItem(target.id);
        const run = item.agentRun;
        if (!run || run.adapter !== adapter.kind || !canActivateFollowUp(item) ||
            run.sessionId !== target.sessionId || item.message?.id !== target.messageId || run.startedAt !== target.startedAt)
          throw new HttpError(409, "La selección cambió. Cierra el cuadro y vuelve a seleccionar las solicitudes.");
        return { item, run };
      });
      if (new Set(selected.map(x => x.run.sessionId)).size !== selected.length) throw bad("Sesión repetida");
      const resumeAt = Date.now();
      store.db.transaction(() => {
        for (const { item, run } of selected) {
          // This is a manual opt-in, independent of the monitor's settings for new conversations.
          store.update("item", item.id, { agentRun: { ...run, flow: {
            monitorId: null, messageId: item.message!.id, draft: "skipped", activating: true, resumeAt, autoSend,
          } } });
        }
      })();
      void flows.step();
      sync.poke();
      return json({ queued: selected.length });
    }

    if (pathname === "/space") {
      const id = str(await readBody(), "id", 200)!;
      if (!store.get("space", id)) throw notFound();
      if (id !== activeSpaceId()) notices.dropSpace(id);
      store.setSetting("activeSpace", id);
      return json(await state());
    }

    if (pathname === "/notices/ack") {
      const ids = (await readBody()).ids;
      if (!Array.isArray(ids) || ids.length > 500 || ids.some((i) => typeof i !== "string")) throw bad("invalid ids");
      notices.ack(ids as string[]);
      return json(await state());
    }

    if (pathname === "/settings") {
      const b = await readBody();
      if (b.notifications !== undefined) {
        if (typeof b.notifications !== "boolean") throw bad("invalid notifications");
        notices.setEnabled(b.notifications);
      }
      if (b.followUpHours !== undefined) {
        const h = b.followUpHours;
        if (typeof h !== "number" || !Number.isInteger(h) || h < 1 || h > 240) throw bad("invalid followUpHours");
        const sp = activeSpaceId();
        if (!sp) throw bad("no active space");
        engine.setFollowUpHours(sp, h);
      }
      return json(await state());
    }

    if (pathname === "/triage/profile") {
      const b = await readBody();
      if (typeof b.profile !== "string" || b.profile.trim().length > 6000) throw bad("invalid profile");
      const sp = activeSpaceId();
      if (!sp) throw bad("no active space");
      conversations.setProfile(sp, b.profile);
      return json(await state());
    }

    if (seg[0] === "corrections" && seg.length === 3 && seg[2] === "remove") {
      if (!conversations.removeCorrection(activeSpaceId(), seg[1])) throw notFound();
      return json(await state());
    }

    if (pathname === "/spaces") {
      const { name, letter, color } = spaceFields(await readBody(), false);
      const id = `sp-${crypto.randomUUID().slice(0, 8)}`;
      const order = Math.max(-1, ...store.list("space").map((s) => s.order)) + 1;
      store.put("space", { id, name: name!, letter: letter!, color: color!, order });
      store.setSetting("activeSpace", id);
      return json(await state());
    }

    if (seg[0] === "spaces" && seg.length === 2) {
      const cur = store.get("space", seg[1]);
      if (!cur) throw notFound();
      const body = await readBody();
      const { name, letter, color } = spaceFields(body, true);
      const agent = agentField(body);
      store.update("space", cur.id, {
        ...(name !== undefined && { name }),
        ...(letter !== undefined && { letter }),
        ...(color !== undefined && { color }),
        ...(agent !== undefined && { agent }),
      });
      if (agent !== undefined) {
        // The Slack agent bots of this space recognise their posts by the identity's name.
        for (const a of store.list("account")) {
          if (a.spaceId === cur.id && a.agentBot) store.update("account", a.id, { agentBot: { ...a.agentBot, postsAs: agent?.name ?? null } });
        }
      }
      return json(await state());
    }

    if (pathname === "/demo") {
      if ((await state()).needsSetup) seedDemo(store);
      else throw new HttpError(409, "demo is only available on first run");
      return json(await state());
    }

    if (pathname === "/agents/refresh") {
      await sync.tick();
      return json(await state());
    }

    if (pathname === "/agents/search/ai") {
      const b = (await readBody()) as unknown as Partial<SessionAiSearchReq>;
      const q = str(b as Body, "q", 500)!;
      if (!q.trim()) throw bad("invalid q");
      const status = b.status;
      if (status !== undefined && !["working", "waiting", "done", "failed"].includes(status)) throw bad("invalid status");
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const model = await needAI(space);
      return json(await agentCall(() => search.aiSearch(space, model, { q, status })));
    }

    if (pathname === "/agents/map/reorder") {
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      void topics.start(space, "full");
      return json(topics.map(space));
    }

    if (pathname === "/topics/merge") {
      const b = (await readBody()) as unknown as Partial<TopicMergeReq>;
      const space = activeSpaceId();
      const from = str(b as Body, "from", 200)!;
      const into = str(b as Body, "into", 200)!;
      if (from === into) throw bad("invalid merge");
      if (!topics.mergeTopics(space, from, into)) throw notFound();
      return json(topics.map(space));
    }

    if (pathname === "/analysis/settings") {
      notDemo();
      const b = (await readBody()) as AnalysisSettingsReq & Body;
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const req: AnalysisSettingsReq = {};
      if (b.enabled !== undefined) {
        if (typeof b.enabled !== "boolean") throw bad("invalid enabled");
        req.enabled = b.enabled;
      }
      if (b.model !== undefined) {
        const m = b.model as unknown as Record<string, unknown> | null;
        if (!m || typeof m !== "object" || typeof m.provider !== "string" || typeof m.model !== "string") throw bad("invalid model");
        if (m.effort !== undefined && typeof m.effort !== "string") throw bad("invalid effort");
        req.model = { provider: m.provider, model: m.model, ...(m.effort ? { effort: m.effort as string } : {}) }; // the engine validates it against T3's list
      }
      if (b.contextPath !== undefined) {
        if (b.contextPath !== null && (typeof b.contextPath !== "string" || b.contextPath.length > 1000)) throw bad("invalid contextPath");
        req.contextPath = b.contextPath as string | null;
      }
      await analysisCall(() => analysis.setSettings(space, req));
      return json(topics.map(space));
    }

    if (seg[0] === "topics" && seg.length === 3 && seg[2] === "analyze") {
      notDemo();
      const space = activeSpaceId();
      const unsorted = seg[1] === "unsorted";
      if (!unsorted && !topics.topicOf(space, seg[1])) throw notFound();
      const b = (await readBody()) as { includeOld?: unknown };
      if (b.includeOld !== undefined && typeof b.includeOld !== "boolean") throw bad("invalid includeOld");
      await analysisCall(() => analysis.analyzeTopic(space, unsorted ? null : seg[1], b.includeOld === true));
      return json(topics.map(space));
    }

    if (seg[0] === "duplicates" && seg.length === 3) {
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const id = seg[1];
      const b = (await readBody()) as Body;
      let ok: boolean;
      if (seg[2] === "context") {
        if (b.mode !== "ai" && b.mode !== "raw") throw bad("invalid mode");
        if (b.mode === "ai") notDemo();
        ok = await analysisCall(() => duplicates.context(space, id, b.mode as "ai" | "raw"));
      } else if (seg[2] === "merge") {
        if (b.keep !== undefined) {
          ok = await analysisCall(async () => duplicates.keep(space, id, str(b, "keep", 200)!));
        } else {
          notDemo();
          const title = str(b, "title", MERGE_LIMITS.title)!.trim();
          const context = str(b, "context", MERGE_LIMITS.context)!;
          if (b.start !== "wait" && b.start !== "go") throw bad("invalid start");
          ok = await analysisCall(() => duplicates.mergeNew(space, id, { title, context, start: b.start as "wait" | "go" }));
        }
      } else if (seg[2] === "reject") {
        if (typeof b.rejected !== "boolean") throw bad("invalid rejected");
        ok = await analysisCall(async () => duplicates.reject(space, id, b.rejected as boolean));
      } else if (seg[2] === "undo") {
        ok = await analysisCall(async () => duplicates.undo(space, id));
      } else throw notFound();
      if (!ok) throw notFound();
      return json(topics.map(space));
    }

    if (seg[0] === "sessions" && seg.length === 3 && seg[2] === "dismiss") {
      const b = (await readBody()) as unknown as Partial<DismissReq>;
      if (typeof b.dismissed !== "boolean") throw bad("invalid dismissed");
      const space = activeSpaceId();
      if (!analysis.dismiss(space, seg[1], b.dismissed)) throw notFound();
      return json(topics.map(space));
    }

    if (seg[0] === "areas" && seg.length === 2) {
      const b = (await readBody()) as AreaUpdateReq & Body;
      const space = activeSpaceId();
      if (!topics.areaOf(space, seg[1])) throw notFound();
      const req: AreaUpdateReq = {};
      if (b.name !== undefined) req.name = str(b, "name", 60)!.trim();
      if (b.pinned !== undefined) {
        if (typeof b.pinned !== "boolean") throw bad("invalid pinned");
        req.pinned = b.pinned;
      }
      if (req.name === "") throw bad("invalid name");
      topics.updateArea(space, seg[1], req);
      return json(topics.map(space));
    }

    if (seg[0] === "topics" && seg.length === 3 && seg[2] === "area") {
      const b = (await readBody()) as unknown as Partial<TopicAreaReq>;
      const space = activeSpaceId();
      const aid = (b as Body).areaId;
      if (aid !== null && (typeof aid !== "string" || aid.length === 0 || aid.length > 200)) throw bad("invalid areaId");
      if (!topics.setTopicArea(space, seg[1], aid as string | null)) throw notFound();
      return json(topics.map(space));
    }

    if (seg[0] === "topics" && seg.length === 2) {
      const b = (await readBody()) as TopicUpdateReq & Body;
      const space = activeSpaceId();
      if (!topics.topicOf(space, seg[1])) throw notFound();
      const req: TopicUpdateReq = {};
      if (b.name !== undefined) req.name = str(b, "name", 80)!.trim();
      if (b.pinned !== undefined) {
        if (typeof b.pinned !== "boolean") throw bad("invalid pinned");
        req.pinned = b.pinned;
      }
      for (const k of ["x", "y"] as const) {
        if (b[k] === undefined) continue;
        if (typeof b[k] !== "number" || !Number.isFinite(b[k]) || Math.abs(b[k] as number) > 1e6) throw bad(`invalid ${k}`);
        req[k] = b[k] as number;
      }
      if (req.name === "") throw bad("invalid name");
      topics.updateTopic(space, seg[1], req);
      return json(topics.map(space));
    }

    if (seg[0] === "sessions" && seg.length === 3 && seg[2] === "topic") {
      const b = (await readBody()) as unknown as Partial<SessionTopicReq>;
      const space = activeSpaceId();
      const tid = (b as Body).topicId;
      if (tid !== null && (typeof tid !== "string" || tid.length === 0 || tid.length > 200)) throw bad("invalid topicId");
      if (!topics.moveSession(space, seg[1], tid as string | null)) throw notFound();
      return json(topics.map(space));
    }

    if (seg[0] === "agents" && seg[1] === "projects" && seg.length === 3) {
      const b = await readBody();
      if (typeof b.assign !== "boolean") throw bad("invalid assign");
      const space = activeSpaceId();
      const p = store.get("agentProject", seg[2]);
      // Projects of another space are invisible here, exactly like missing ones.
      if (!space || !p || (p.spaceId !== null && p.spaceId !== space) || analysisProjectIds(store).has(p.id)) throw notFound();
      if (b.assign) store.update("agentProject", p.id, { spaceId: space });
      else if (p.spaceId === space) store.update("agentProject", p.id, { spaceId: null });
      else throw notFound();
      return json(await state());
    }

    if (pathname === "/open") {
      const b = await readBody();
      const ok = await handleOpen(typeof b.url === "string" ? b.url : "", {
        accounts: () => store.list("account"),
        save: (a) => store.put("account", a),
        workspace: async (a) => (await registry.get(a.kind)?.workspace?.(a)) ?? null,
        run: openRunner,
      });
      if (!ok) throw bad("only https links can be opened");
      return json({ ok: true });
    }

    if (pathname === "/accounts") {
      notDemo();
      const b = await readBody();
      const kind = str(b, "kind", 60)!;
      const connector = registry.get(kind);
      if (!connector) throw notFound();
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const rawFields = b.fields ?? {};
      if (typeof rawFields !== "object" || rawFields === null || Array.isArray(rawFields)) throw bad("invalid fields");
      const fields: Record<string, string> = {};
      const known = new Map(connector.info.fields.map((f) => [f.key, f]));
      for (const [k, v] of Object.entries(rawFields)) {
        if (!known.has(k) || typeof v !== "string" || v.length > 20_000) throw bad(`invalid field ${k}`);
        fields[k] = v;
      }
      for (const f of connector.info.fields) if (f.scope === "account" && !fields[f.key]?.trim()) throw bad(`missing ${f.key}`);
      const fresh = `acc-${crypto.randomUUID().slice(0, 8)}`;
      const made = await connectorCall(() => connector.connect(fresh, space, fields));
      // Same workspace and user as a live or removed account: take its id so its history keeps working.
      const { id, restored, existing } = await reuseId(store, secrets, { ...made, kind }, fresh, space);
      const prev = existing ? store.get("account", id) : null;
      // The core owns identity and scope; the connector only fills the rest.
      store.put("account", { ...made, id, spaceId: space, kind, error: null, ...(prev?.agentBot ? { agentBot: prev.agentBot } : {}), ...(prev?.meName ? { meName: prev.meName } : {}) });
      if (restored) restoreTombstone(store, restored);
      const account = store.get("account", id)!;
      await adoptOrphans(store, account, connector).catch(() => 0);
      sync.tick().catch(() => {}); // pull its first messages without blocking the response
      return json(await state());
    }

    if (seg[0] === "accounts" && seg[2] === "live" && (seg.length === 3 || (seg.length === 4 && seg[3] === "remove"))) {
      notDemo();
      const { account, connector } = activeAccount(seg[1]);
      if (!connector.liveMessage) throw bad("live is not available for this account");
      if (seg.length === 4) {
        live.stop(account.id);
        store.deleteSettings(threadsKey(account.id));
        await secrets.remove(appKey(account.id)).catch(() => {});
        return json(await state());
      }
      const appToken = str(await readBody(), "appToken", 500)!.trim();
      try {
        await openConnection(liveFetch, appToken); // checks xapp- prefix and apps.connections.open
      } catch (e) {
        throw bad(e instanceof Error ? e.message : "invalid app token");
      }
      await secrets.set(appKey(account.id), appToken);
      live.start(account, appToken);
      return json(await state());
    }

    // Slack agent bot: the xoxb- token goes to the Keychain; the account keeps only the bot's ids.
    if (seg[0] === "accounts" && seg[2] === "agent-bot" && (seg.length === 3 || (seg.length === 4 && seg[3] === "remove"))) {
      notDemo();
      const { account, connector } = activeAccount(seg[1]);
      if (!connector.setAgentBot) throw bad("this account cannot have an agent bot");
      const token = seg.length === 4 ? null : str(await readBody(), "botToken", 500)!.trim();
      let patch: Pick<Account, "agentBot">;
      try {
        patch = await connector.setAgentBot(account, token);
      } catch (e) {
        throw bad(e instanceof Error ? e.message : "invalid bot token");
      }
      const postsAs = store.get("space", account.spaceId)?.agent?.name ?? null;
      store.update("account", account.id, { agentBot: patch.agentBot ? { ...patch.agentBot, postsAs } : null });
      return json(await state());
    }

    if (seg[0] === "accounts" && seg[2] === "remove" && seg.length === 3) {
      const account = store.get("account", seg[1]);
      if (!account || account.spaceId !== activeSpaceId()) throw notFound();
      live.stop(account.id);
      store.deleteSettings(threadsKey(account.id));
      await secrets.remove(appKey(account.id)).catch(() => {});
      const connector = registry.get(account.kind);
      if (connector && store.getSetting("demo") !== "1") {
        try {
          await connector.disconnect(account);
        } catch (e) {
          // Don't trap the user with a broken account: forget it locally anyway.
          console.error(`[accounts] disconnect failed: ${e instanceof Error ? e.message : e}`);
        }
      }
      saveTombstone(store, account); // reconnecting the same account brings its places and monitor sources back
      const placeIds = new Set(store.list("place").filter((p) => p.accountId === account.id).map((p) => p.id));
      placeIds.forEach((id) => store.delete("place", id));
      for (const m of store.list("monitor", account.spaceId)) {
        if (m.placeIds.some((id) => placeIds.has(id))) {
          store.update("monitor", m.id, { placeIds: m.placeIds.filter((id) => !placeIds.has(id)) });
        }
        store.deleteSettings(`cursor.monitor.${m.id}.${account.id}`);
      }
      accountCursorKeys(account.id).forEach((k) => store.deleteSettings(k));
      conversations.dropAccount(account.id);
      store.delete("account", account.id);
      return json(await state());
    }

    // Wave 12: the prompt a flow would send, filled with the monitor's latest conversation (or an example). Sends nothing.
    if (pathname === "/monitors/flow/preview") {
      const b = await readBody();
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const template = str(b, "template", FLOW_LIMITS.template)!;
      const monitorId = str(b, "monitorId", 200, true);
      const mon = monitorId ? store.get("monitor", monitorId) : null;
      if (monitorId && (!mon || mon.spaceId !== space)) throw notFound();
      const name = (typeof b.name === "string" && b.name.trim().slice(0, 100)) || mon?.name || "Monitor";
      const rule = (typeof b.rule === "string" && b.rule.slice(0, 20_000)) || mon?.rule || "";
      const sample = mon
        ? store.list("item", space)
            .filter((i) => i.monitorId === mon.id && !i.supersededBy && i.message)
            .sort((x, y) => Number(y.conversation?.status === "te_toca") - Number(x.conversation?.status === "te_toca") || y.waitingSince.localeCompare(x.waitingSince))[0]
        : undefined;
      if (sample) {
        const messages = await threadAny(sample);
        return json({ prompt: renderFlowPrompt(template, { monitor: { name, rule }, item: sample, messages }) + (b.callbacks === true ? callbacks.prompt() : ""), sample: sample.title });
      }
      const at = new Date().toISOString();
      const example: Message = { id: "ejemplo", accountId: "", placeId: null, author: "Ana", text: "¿Alguien puede revisar por qué falla el despliegue de hoy?", at, url: "https://ejemplo", threadKey: "" };
      const item = { title: "Ana pide revisar el despliegue que falla", source: "Slack · #infra", url: example.url, conversation: { who: "Ana" }, message: example };
      return json({ prompt: renderFlowPrompt(template, { monitor: { name, rule }, item, messages: [example] }) + (b.callbacks === true ? callbacks.prompt() : ""), sample: null });
    }

    if (pathname === "/monitors") {
      const b = await readBody();
      const space = activeSpaceId();
      if (!space) throw new HttpError(409, "create a space first");
      const name = str(b, "name", 100)!.trim();
      const rule = str(b, "rule", 20_000)!;
      if (typeof b.notify !== "boolean") throw bad("invalid notify");
      const places = monitorPlaces(b, space);
      places.forEach((p) => store.put("place", p));
      const ignoredBots = ignoredBotsOf(b);
      const flow = flowOf(b, space, null);
      const mon: Monitor = { id: `mon-${crypto.randomUUID().slice(0, 8)}`, spaceId: space, name, rule, placeIds: places.map((p) => p.id), notify: b.notify, ...(ignoredBots ? { ignoredBots } : {}), ...(flow ? { flow } : {}) };
      store.put("monitor", mon);
      return json(await state());
    }

    if (seg[0] === "monitors" && (seg.length === 2 || (seg.length === 3 && (seg[2] === "remove" || seg[2] === "retry")))) {
      const mon = store.get("monitor", seg[1]);
      if (!mon || mon.spaceId !== activeSpaceId()) throw notFound();
      if (seg[2] === "retry") {
        notDemo();
        const b = await readBody().catch(() => ({}) as Body);
        const failureId = b.failureId === undefined || b.failureId === null ? undefined : str(b, "failureId", 400);
        if (failureId && !engine.failures(mon).some((f) => f.id === failureId)) throw notFound();
        await host?.providers(true).catch(() => undefined); // just switched account? don't trust the 60 s detection cache
        await engine.retryFailures(mon, failureId);
        return json(await state());
      }
      if (seg.length === 3) {
        store.deleteSettings(monitorCursorPrefix(mon.id));
        store.deleteSettings(`flow.count.${mon.id}`);
        dropHealth(store, mon.id);
        // Its messages stay readable but leave Ahora.
        for (const i of store.list("item", mon.spaceId)) {
          if (i.monitorId === mon.id && i.state !== "done") store.update("item", i.id, { state: "done", closedAt: new Date().toISOString() });
        }
        store.delete("monitor", mon.id);
        return json(await state());
      }
      const b = await readBody();
      const patch: Partial<Monitor> = {};
      if (b.name !== undefined) patch.name = str(b, "name", 100)!.trim();
      if (b.rule !== undefined) patch.rule = str(b, "rule", 20_000)!;
      if (b.notify !== undefined) {
        if (typeof b.notify !== "boolean") throw bad("invalid notify");
        patch.notify = b.notify;
      }
      const ignoredBots = ignoredBotsOf(b);
      if (ignoredBots) patch.ignoredBots = ignoredBots;
      const flow = flowOf(b, mon.spaceId, mon.flow);
      if (flow !== undefined) patch.flow = flow;
      if (b.places !== undefined) {
        const places = monitorPlaces(b, mon.spaceId);
        places.forEach((p) => store.put("place", p));
        patch.placeIds = places.map((p) => p.id);
        // New sources: start over (dedupe by message id protects against repeats).
        if (patch.placeIds.join("\n") !== mon.placeIds.join("\n")) store.deleteSettings(monitorCursorPrefix(mon.id));
      }
      store.update("monitor", mon.id, patch);
      return json(await state());
    }

    if (pathname === "/ai/choice") {
      notDemo();
      if (!host) throw new HttpError(409, "AI is not available");
      const b = await readBody();
      if (b.scope !== "app" && b.scope !== "space") throw bad("invalid scope");
      let choice: AiChoice | null = null;
      if (b.choice !== null) {
        const c = b.choice;
        if (!c || typeof c !== "object" || Array.isArray(c)) throw bad("invalid choice");
        const { provider, account } = c as Record<string, unknown>;
        if (provider !== "claude" && provider !== "codex") throw bad("invalid provider");
        if (typeof account !== "string" || account.length > 1000) throw bad("invalid account");
        // The account must be one of the config folders detected in $HOME (never an arbitrary path).
        const known = async (force: boolean) =>
          (await host.providers(force)).find((p) => p.provider === provider)?.accounts.some((a) => a.account === account) ?? false;
        if (!(await known(false)) && !(await known(true))) throw bad("unknown account");
        choice = { provider, account };
      }
      let key = AI_DEFAULT_KEY;
      if (b.scope === "space") {
        const space = activeSpaceId();
        if (!space) throw new HttpError(409, "create a space first");
        key = aiSpaceKey(space);
      }
      if (choice) store.setSetting(key, JSON.stringify(choice));
      else store.setSetting(key, ""); // empty = unset (deleteSettings matches by prefix)
      return json(await state());
    }

    if (seg[0] === "items" && seg.length === 4 && seg[2] === "draft" && seg[3] === "generate") {
      const item = activeItem(seg[1]);
      notDemo();
      const as = (await readBody()).as;
      if (as !== undefined && as !== "me" && as !== "agent") throw bad("invalid as");
      const voice = as === "agent" ? store.get("space", item.spaceId)?.agent?.name ?? null : null;
      if (as === "agent" && !voice) throw bad("this space has no agent identity");
      const { account } = itemMessage(item);
      const model = await needAI(item.spaceId);
      const agent = await agentContextOf(item);
      const text = await connectorCall(async () => model.draft(item, await threadOf(item), account.me ?? account.name, agent, voice));
      return json(store.update("item", item.id, { draft: text }));
    }

    if (seg[0] === "items" && seg.length === 4 && seg[2] === "agent" && seg[3] === "prompt") {
      const item = activeItem(seg[1]);
      notDemo();
      const model = await needAI(item.spaceId);
      const prompt = await connectorCall(async () => model.agentPrompt(item, await threadOf(item)));
      return json({ prompt });
    }

    // THE ONLY place that calls connector.sendReply. Reached only from the user's "Enviar" click.
    if (seg[0] === "items" && seg.length === 3 && seg[2] === "reply") {
      const item = activeItem(seg[1]);
      notDemo();
      const body = await readBody();
      const text = str(body, "text", 20_000)!;
      const asRaw = (body as Record<string, unknown>).as;
      if (asRaw !== undefined && asRaw !== "me" && asRaw !== "agent") throw bad("invalid as");
      const { message, account, connector } = itemMessage(item);
      return json(await sendReply(item, text, asRaw === "agent", { message, account, connector }));
    }

    if (seg[0] === "items" && seg.length === 2) {
      const item = activeItem(seg[1]);
      const b = await readBody();
      const action = b.action;
      const reasonOf = (): string => {
        const r = b.reason;
        if (r === undefined || r === null) return "";
        if (typeof r !== "string" || r.length > 300) throw bad("invalid reason");
        return r.trim();
      };
      const conv = !!item.conversation;
      switch (action) {
        case "notMine": {
          if (!conv) throw bad("item is not a conversation");
          return json(conversations.notMine(item, reasonOf()));
        }
        case "seen":
          // Idempotent: only the first open sets it; nothing else changes and nothing is re-analysed.
          return json(item.seenAt ? item : store.update("item", item.id, { seenAt: new Date().toISOString() }));
        case "undoAuto": {
          if (!conv) throw bad("item is not a conversation");
          return json(conversations.undoAuto(item, reasonOf()));
        }
        case "done":
        case "stopWaiting": {
          const patch = { state: "done" as const, closedAt: new Date().toISOString() };
          return json(conv ? conversations.decide(item, "done", patch) : store.update("item", item.id, patch));
        }
        case "keepWaiting": {
          if (!item.followUp) throw bad("item is not a follow-up");
          const dueAt = addBusinessHours(new Date(), engine.followUpHours(item.spaceId)).toISOString();
          return json(store.update("item", item.id, { state: "waiting", snoozedUntil: null, closedAt: null, followUp: { ...item.followUp, status: "esperando", dueAt } }));
        }
        case "reopen": {
          const patch = { state: "open" as const, snoozedUntil: null, closedAt: null };
          return json(conv ? conversations.decide(item, "reopen", patch) : store.update("item", item.id, patch));
        }
        case "snooze": {
          const until = str(b, "until", 40, true) ?? null;
          if (until !== null && Number.isNaN(Date.parse(until))) throw bad("invalid until");
          return json(store.update("item", item.id, { state: "snoozed", snoozedUntil: until }));
        }
        case "draft": {
          const d = b.draft;
          if (d !== undefined && d !== null && (typeof d !== "string" || d.length > 20_000)) throw bad("invalid draft");
          return json(store.update("item", item.id, { draft: (d as string | null | undefined) ?? null }));
        }
        default: throw bad("invalid action");
      }
    }

    if (seg[0] === "items" && seg.length === 4 && seg[2] === "flow" && seg[3] === "launch") {
      const item = activeItem(seg[1]);
      notDemo();
      const issue = flows.launchIssue(item);
      if (issue) throw new HttpError(409, issue);
      flows.launch(item.id);
      await flows.step();
      return json(store.get("item", item.id));
    }
    if (seg[0] === "items" && seg.length === 4 && seg[2] === "flow" && seg[3] === "retry") {
      const item = activeItem(seg[1]);
      notDemo();
      if (!item.flowError) throw new HttpError(409, "nothing to retry");
      flows.retry(item.id);
      await flows.step();
      return json(store.get("item", item.id));
    }

    if (seg[0] === "items" && seg.length === 4 && seg[2] === "agent" && seg[3] === "clear") {
      const item = activeItem(seg[1]);
      notices.dropItem(item.id);
      callbacks.close(item.agentRun?.flow?.callbackId);
      return json(store.update("item", item.id, { agentRun: null }));
    }

    if (seg[0] === "items" && seg[2] === "agent" && (seg.length === 3 || (seg.length === 4 && seg[3] === "reply"))) {
      const item = activeItem(seg[1]);
      const b = await readBody();
      if (item.agentRun?.status === "working") throw new HttpError(409, "agent is already working");

      if (seg.length === 3) {
        const projectId = str(b, "projectId", 200)!;
        let prompt = str(b, "prompt", 50_000)!;
        const title = str(b, "title", 200, true) ?? item.title;
        const fileIds = b.files === undefined ? [] : b.files;
        if (!Array.isArray(fileIds) || fileIds.length > 10 || fileIds.some((f) => typeof f !== "string")) throw bad("invalid files");
        const project = store.get("agentProject", projectId);
        if (!project || project.spaceId !== item.spaceId) throw notFound();
        if (!adapter.start) throw bad("adapter cannot start sessions");
        if (item.agentRun?.flow?.resumeAt) throw new HttpError(409, "Quita el seguimiento anterior para reemplazarlo");
        if (fileIds.length) prompt += await imagesSection(item, fileIds as string[]);
        const draft = !!item.conversation && !!item.message && (b.draft === true || b.autoSend === true || b.callbacks === true);
        const callbackId = draft && b.callbacks === true ? crypto.randomUUID() : undefined;
        if (callbackId) prompt += callbacks.prompt(callbackId);
        const session = await agentCall(() => adapter.start!(project.id, prompt, title)).catch(error => {
          callbacks.close(callbackId);
          throw error;
        });
        callbacks.close(item.agentRun?.flow?.callbackId);
        const now = new Date().toISOString();
        const updated = store.update("item", item.id, {
          agentRun: { adapter: adapter.kind, sessionId: session.id, projectName: project.name, status: "working", reply: null, url: session.url, startedAt: now,
            ...(draft ? { flow: { monitorId: null, draft: "pending" as const, messageId: item.message!.id,
              autoSend: b.autoSend === true, callbackId } } : {}) },
        });
        notices.dropItem(item.id);
        sync.poke();
        return json(updated);
      }

      const text = str(b, "text", 50_000)!;
      const run = item.agentRun;
      if (!run) throw bad("item has no agent session");
      if (!adapter.send) throw bad("adapter cannot send messages");
      const callbackId = run.flow?.callbackId ? crypto.randomUUID() : undefined;
      const message = callbackId ? text + callbacks.prompt(callbackId) : text;
      await agentCall(() => adapter.send!(run.sessionId, message)).catch(error => {
        callbacks.close(callbackId);
        throw error;
      });
      callbacks.close(run.flow?.callbackId);
      const flow = run.flow ? { ...run.flow, callbackId, result: undefined, progress: undefined,
        resumeAt: undefined, delivery: undefined, draft: "pending" as const, note: null } : run.flow;
      const updated = store.update("item", item.id, { agentRun: { ...run, status: "working", reply: null,
        startedAt: new Date().toISOString(), ...(flow ? { flow } : {}) } });
      sync.poke();
      return json(updated);
    }

    throw notFound();
  }

  async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-allow-methods": "GET, POST",
        },
      });
    }
    if (url.pathname === "/health") return json({ ok: true });
    const callback = /^\/t3\/result\/([a-f0-9-]{36})$/.exec(url.pathname);
    if (callback && req.method === "POST" && !isDemo()) return callbacks.receive(req, callback[1]);
    if (req.headers.get("authorization") !== `Bearer ${token}`) return json({ error: "unauthorized" }, 401);
    try {
      return await route(req, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "internal" }, 500);
    }
  }

  /** Starts the sockets of every Slack account that has an app token in the Keychain (called once at startup). */
  async function startLive() {
    if (store.getSetting("demo") === "1") return;
    // Items of an account removed and connected again (before tombstones existed) come back to it.
    for (const account of store.list("account")) {
      await adoptOrphans(store, account, registry.get(account.kind)).catch((e) => console.error(`[accounts] adopt failed: ${e instanceof Error ? e.message : e}`));
    }
    for (const account of store.list("account")) {
      if (!registry.get(account.kind)?.liveMessage) continue;
      const t = await secrets.get(appKey(account.id)).catch(() => null);
      if (t) live.start(account, t);
    }
  }

  return { fetch, callbacks, state, sync, registry, topics, search, analysis, live, startLive, conversations, flows };
}
