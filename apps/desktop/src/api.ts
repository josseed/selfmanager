// Contract between the UI and the core (types live in packages/core/src/contract.ts). The Tauri
// shell starts the core sidecar and exposes its address through the `core_endpoint` command. In a
// plain browser (vite dev without Tauri) set VITE_SM_URL and VITE_SM_TOKEN to a core started
// with `pnpm core`.
import type { MessageFile, Place } from "@selfmanager/core/src/model";
import type { ConnectField, ConnectorInfo } from "@selfmanager/core/src/connectors/types";
import type { Item, Account, AgentIdentity, AgentProject, AgentSession, AgentRun, AgentStatus, Correction } from "@selfmanager/core/src/model";
import type { QueueEntry } from "@selfmanager/core/src/queue";
import type { Detection } from "@selfmanager/core/src/agents/types";
import type {
  AppState, MonitorView, SpaceView, CreateSpaceReq, UpdateSpaceReq, ItemActionReq, SendToAgentReq, AgentReplyReq,
  MonitorReq, RetryFailuresReq, MonitorFailure, MonitorHealth, AiChoice, AiChoiceReq, ConnectAccountReq, AckNoticesReq, SettingsReq, ThreadRes,
  LiveAccountReq, SessionSearchRes, SessionAiSearchReq, UsageView, FlowPreviewReq, FlowPreviewRes, ReplyReq, AgentBotReq, GenerateDraftReq,
} from "@selfmanager/core/src/contract";

export type {
  Item, Correction, QueueEntry, Account, AgentIdentity, AgentProject, AgentSession, AgentRun, AgentStatus, Detection,
  AppState, MonitorView, SpaceView, CreateSpaceReq, UpdateSpaceReq, ItemActionReq, SendToAgentReq, AgentReplyReq,
  MonitorReq, RetryFailuresReq, MonitorFailure, MonitorHealth, AiChoice, AiChoiceReq, ConnectAccountReq, Place, ConnectField, ConnectorInfo, ThreadRes,
  MessageFile,
};

type Endpoint = { url: string; token: string };
let endpoint: Promise<Endpoint> | null = null;

async function resolveEndpoint(): Promise<Endpoint> {
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_SM_URL && env.VITE_SM_TOKEN) return { url: env.VITE_SM_URL, token: env.VITE_SM_TOKEN };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<Endpoint>("core_endpoint");
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  // A failed lookup (core still starting, e.g. waiting on a Keychain prompt) is not cached: the next call retries.
  endpoint ??= resolveEndpoint().catch((e) => { endpoint = null; throw e; });
  const { url, token } = await endpoint;
  const res = await fetch(url + path, {
    method: init?.method ?? "GET",
    cache: "no-store",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) {
    let reason = "";
    try { reason = String(((await res.json()) as { error?: unknown }).error ?? ""); } catch { /* not JSON */ }
    throw new Error(reason || `${path}: ${res.status}`);
  }
  return (await res.json()) as T;
}

/**
 * An image of an item's conversation as an object URL (the core needs the token, so <img src> cannot point at it).
 * Cached for the session; a failure carries the core's reason (e.g. the missing Slack permission).
 */
const fileUrls = new Map<string, Promise<string>>();
export function fileUrl(itemId: string, fileId: string, thumb: boolean): Promise<string> {
  const key = `${itemId}|${fileId}|${thumb ? 1 : 0}`;
  let p = fileUrls.get(key);
  if (!p) {
    p = (async () => {
      endpoint ??= resolveEndpoint().catch((e) => { endpoint = null; throw e; });
      const { url, token } = await endpoint;
      const res = await fetch(`${url}/items/${encodeURIComponent(itemId)}/files/${encodeURIComponent(fileId)}${thumb ? "?thumb=1" : ""}`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) {
        let reason = "";
        try { reason = String(((await res.json()) as { error?: unknown }).error ?? ""); } catch { /* not JSON */ }
        throw new Error(reason || `HTTP ${res.status}`);
      }
      return URL.createObjectURL(await res.blob());
    })();
    p.catch(() => fileUrls.delete(key)); // a failure is retried next time
    fileUrls.set(key, p);
  }
  return p;
}

const post = <T>(path: string, body: unknown = {}) => call<T>(path, { method: "POST", body });
const enc = encodeURIComponent;

export type { UsageView };

export const api = {
  activateFollowUp: (items: Item[], autoSend: boolean) => post<{ queued: number }>("/follow-ups/activate", {
    targets: items.map(i => ({ id: i.id, sessionId: i.agentRun?.sessionId, startedAt: i.agentRun?.startedAt, messageId: i.message?.id })), autoSend,
  }),
  usage: (days: number) => call<UsageView>(`/usage?days=${days}`),
  state: () => call<AppState>("/state"),
  switchSpace: (id: string) => post<AppState>("/space", { id }),
  createSpace: (body: CreateSpaceReq) => post<AppState>("/spaces", body),
  updateSpace: (id: string, body: UpdateSpaceReq) => post<AppState>(`/spaces/${enc(id)}`, body),
  loadDemo: () => post<AppState>("/demo", {}),
  assignProject: (id: string, assign: boolean) => post<AppState>(`/agents/projects/${enc(id)}`, { assign }),
  refreshAgents: () => post<AppState>("/agents/refresh", {}),
  itemAction: (id: string, body: ItemActionReq) => post<Item>(`/items/${enc(id)}`, body),
  sendToAgent: (id: string, body: SendToAgentReq) => post<Item>(`/items/${enc(id)}/agent`, body),
  clearAgent: (id: string) => post<Item>(`/items/${enc(id)}/agent/clear`, {}),
  agentReply: (id: string, text: string) => post<Item>(`/items/${enc(id)}/agent/reply`, { text } satisfies AgentReplyReq),
  ackNotices: (ids: string[]) => post<AppState>("/notices/ack", { ids } satisfies AckNoticesReq),
  setSettings: (body: SettingsReq) => post<AppState>("/settings", body),
  // Wave 2
  /** Token kinds return when validated; oauth kinds stay open until the user approves in the browser (minutes). */
  connectAccount: (body: ConnectAccountReq) => post<AppState>("/accounts", body),
  removeAccount: (id: string) => post<AppState>(`/accounts/${enc(id)}/remove`, {}),
  /** Slack real time: validates the xapp-… token, stores it in the Keychain and starts the socket. */
  enableLive: (id: string, appToken: string) => post<AppState>(`/accounts/${enc(id)}/live`, { appToken } satisfies LiveAccountReq),
  disableLive: (id: string) => post<AppState>(`/accounts/${enc(id)}/live/remove`, {}),
  /** Slack agent bot: validates the xoxb-… token and stores it in the Keychain (replies "como agente"). */
  setAgentBot: (id: string, botToken: string) => post<AppState>(`/accounts/${enc(id)}/agent-bot`, { botToken } satisfies AgentBotReq),
  removeAgentBot: (id: string) => post<AppState>(`/accounts/${enc(id)}/agent-bot/remove`, {}),
  listPlaces: (accountId: string) => call<Place[]>(`/accounts/${enc(accountId)}/places`),
  createMonitor: (body: MonitorReq) => post<AppState>("/monitors", body),
  updateMonitor: (id: string, body: MonitorReq) => post<AppState>(`/monitors/${enc(id)}`, body),
  removeMonitor: (id: string) => post<AppState>(`/monitors/${enc(id)}/remove`, {}),
  /** Wave 12: the prompt a monitor flow would send to T3 (sends nothing). */
  flowPreview: (body: FlowPreviewReq) => post<FlowPreviewRes>("/monitors/flow/preview", body),
  flowRetry: (id: string) => post<Item>(`/items/${enc(id)}/flow/retry`, {}),
  flowLaunch: (id: string) => post<Item>(`/items/${enc(id)}/flow/launch`, {}),
  setAiChoice: (scope: AiChoiceReq["scope"], choice: AiChoice | null) => post<AppState>("/ai/choice", { scope, choice } satisfies AiChoiceReq),
  /** `as: "agent"`: written as the space's agent identity (its assistant), not as you. */
  generateDraft: (id: string, as: GenerateDraftReq["as"] = "me") => post<Item>(`/items/${enc(id)}/draft/generate`, { as } satisfies GenerateDraftReq),
  /** The only call that sends a message. Only from an explicit "Enviar" click. */
  reply: (id: string, text: string, as: ReplyReq["as"] = "me") => post<Item>(`/items/${enc(id)}/reply`, { text, as } satisfies ReplyReq),
  thread: (id: string) => call<ThreadRes>(`/items/${enc(id)}/thread`),
  agentPrompt: (id: string) => post<{ prompt: string }>(`/items/${enc(id)}/agent/prompt`, {}),
  // Wave 4
  /** Opens an https link in its native app (T3 Code, Slack) or the default browser. */
  open: (url: string) => post<{ ok: true }>("/open", { url }),
  // Wave 8
  notMine: (id: string, reason?: string) => post<Item>(`/items/${enc(id)}`, { action: "notMine", reason } satisfies ItemActionReq),
  undoAuto: (id: string, reason?: string) => post<Item>(`/items/${enc(id)}`, { action: "undoAuto", reason } satisfies ItemActionReq),
  // Wave 11
  /** Marks the item as seen (drops its "nuevo" tag). Idempotent. */
  markSeen: (id: string) => post<Item>(`/items/${enc(id)}`, { action: "seen" } satisfies ItemActionReq),
  /** Retries one failure of the monitor, or all of them when failureId is omitted. */
  retryFailures: (monitorId: string, failureId?: string) => post<AppState>(`/monitors/${enc(monitorId)}/retry`, { failureId } satisfies RetryFailuresReq),
  saveProfile: (profile: string) => post<AppState>("/triage/profile", { profile }),
  removeCorrection: (id: string) => post<AppState>(`/corrections/${enc(id)}/remove`, {}),
};

// Wave 4: Agentes canvas (kept apart from `api` so it merges cleanly with the `open` call)
import type { AgentMap, AnalysisSettingsReq, DismissReq, TopicUpdateReq, TopicMergeReq, SessionTopicReq, AreaUpdateReq, TopicAreaReq, DuplicateContextReq, DuplicateMergeReq, DuplicateRejectReq } from "@selfmanager/core/src/contract";
export type { DuplicateView, DuplicateMergeReq } from "@selfmanager/core/src/contract";
export type { AgentMap, AnalysisView, SessionAnalysisView, AnalysisSettingsReq, TopicView, SessionCard, MapProgress, TopicUpdateReq, TopicMergeReq, SessionTopicReq, AreaView, AreaUpdateReq, TopicAreaReq } from "@selfmanager/core/src/contract";

export type { SessionHit, SessionSearchRes } from "@selfmanager/core/src/contract";

export const mapApi = {
  // Wave 10
  searchSessions: (q: string, status?: AgentSession["status"], limit?: number) => {
    const p = new URLSearchParams({ q });
    if (status) p.set("status", status);
    if (limit) p.set("limit", String(limit));
    return call<SessionSearchRes>(`/agents/search?${p}`);
  },
  searchSessionsAI: (q: string, status?: AgentSession["status"]) =>
    post<SessionSearchRes>("/agents/search/ai", { q, status } satisfies SessionAiSearchReq),
  agentMap: () => call<AgentMap>("/agents/map"),
  reorderMap: () => post<AgentMap>("/agents/map/reorder", {}),
  updateTopic: (id: string, body: TopicUpdateReq) => post<AgentMap>(`/topics/${enc(id)}`, body),
  mergeTopics: (from: string, into: string) => post<AgentMap>("/topics/merge", { from, into } satisfies TopicMergeReq),
  moveSession: (id: string, topicId: string | null) => post<AgentMap>(`/sessions/${enc(id)}/topic`, { topicId } satisfies SessionTopicReq),
  // Wave 5
  analysisSettings: (body: AnalysisSettingsReq) => post<AgentMap>("/analysis/settings", body),
  analyzeTopic: (id: string, includeOld = false) => post<AgentMap>(`/topics/${enc(id)}/analyze`, { includeOld }),
  dismissSession: (id: string, dismissed: boolean) => post<AgentMap>(`/sessions/${enc(id)}/dismiss`, { dismissed } satisfies DismissReq),
  // Wave 6
  updateArea: (id: string, body: AreaUpdateReq) => post<AgentMap>(`/areas/${enc(id)}`, body),
  moveTopicArea: (id: string, areaId: string | null) => post<AgentMap>(`/topics/${enc(id)}/area`, { areaId } satisfies TopicAreaReq),
  // Duplicate sessions
  duplicateContext: (id: string, mode: "ai" | "raw") => post<AgentMap>(`/duplicates/${enc(id)}/context`, { mode } satisfies DuplicateContextReq),
  mergeDuplicate: (id: string, body: DuplicateMergeReq) => post<AgentMap>(`/duplicates/${enc(id)}/merge`, body),
  rejectDuplicate: (id: string, rejected: boolean) => post<AgentMap>(`/duplicates/${enc(id)}/reject`, { rejected } satisfies DuplicateRejectReq),
  undoDuplicate: (id: string) => post<AgentMap>(`/duplicates/${enc(id)}/undo`, {}),
};
