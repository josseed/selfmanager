// Contract between the UI and the core. The Tauri shell starts the core sidecar and
// exposes its address through the `core_endpoint` command. In a plain browser (vite dev
// without Tauri) set VITE_SM_URL and VITE_SM_TOKEN to a core started with `pnpm core`.
import type { Item, Monitor, Account, AgentProject, AgentSession } from "@selfmanager/core/src/model";
import type { QueueEntry } from "@selfmanager/core/src/queue";
import type { Detection } from "@selfmanager/core/src/agents/types";

export type { Item, QueueEntry, Account, AgentProject, AgentSession, Detection };

export interface MonitorView extends Monitor {
  sources: { placeId: string; name: string; accountKind: string; accountName: string }[];
  counts: { work: number; doubt: number };
  messages: Item[];
}

export interface AppState {
  demo: boolean;
  spaces: { id: string; name: string; letter: string; color: string }[];
  activeSpaceId: string;
  queue: QueueEntry[];
  monitors: MonitorView[];
  accounts: Account[];
  agents: { projects: AgentProject[]; sessions: AgentSession[] };
  tools: { t3: Detection };
}

type Endpoint = { url: string; token: string };
let endpoint: Promise<Endpoint> | null = null;

async function resolveEndpoint(): Promise<Endpoint> {
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_SM_URL && env.VITE_SM_TOKEN) return { url: env.VITE_SM_URL, token: env.VITE_SM_TOKEN };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<Endpoint>("core_endpoint");
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  endpoint ??= resolveEndpoint();
  const { url, token } = await endpoint;
  const res = await fetch(url + path, {
    method: init?.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

export const api = {
  state: () => call<AppState>("/state"),
  switchSpace: (id: string) => call<AppState>("/space", { method: "POST", body: { id } }),
  itemAction: (id: string, body: { action: "done" | "snooze" | "reopen" | "draft"; until?: string; draft?: string }) =>
    call<Item>(`/items/${encodeURIComponent(id)}`, { method: "POST", body }),
};
