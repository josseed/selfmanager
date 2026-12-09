// "Uso": local record of the AI Self Manager consumes, and its aggregation for GET /usage.
// Events never hold prompt or response text (see UsageEvent in model.ts).
import type { UsageGroup, UsageRecent, UsageView } from "./contract";
import type { ThreadUsage, UsageEvent } from "./model";

export type { ThreadUsage };
import type { Store } from "./store";

export const RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
export const BACKFILL_KEY = "usage-backfill-v1";

/** Operation of the sessions Self Manager starts for the user's own work: shown apart, not in totals. */
export const USER_SESSION_OPERATION = "mergeSession";

export const OPERATIONS: Record<string, { label: string; group: UsageGroup }> = {
  analysis: { label: "Análisis de sesiones", group: "analisis" },
  mergeContext: { label: "Contexto para unir sesiones", group: "analisis" },
  brief: { label: "Resumen de proyecto", group: "temas" },
  digest: { label: "Lectura de sesiones", group: "temas" },
  cluster: { label: "Agrupar en temas", group: "temas" },
  areas: { label: "Agrupar en áreas", group: "temas" },
  classify: { label: "Clasificar mensajes", group: "mensajes" },
  summarize: { label: "Resumir mensajes", group: "mensajes" },
  analyze: { label: "Analizar conversaciones", group: "mensajes" },
  draft: { label: "Borradores de respuesta", group: "borradores" },
  agentPrompt: { label: "Instrucción para T3", group: "borradores" },
  flowRun: { label: "Flujos de monitores (T3)", group: "borradores" },
  findSessions: { label: "Buscar sesiones con IA", group: "busqueda" },
};
export const GROUPS: { id: UsageGroup; label: string }[] = [
  { id: "analisis", label: "Análisis" },
  { id: "temas", label: "Temas" },
  { id: "mensajes", label: "Mensajes" },
  { id: "borradores", label: "Borradores" },
  { id: "busqueda", label: "Búsqueda" },
];
const opInfo = (op: string): { label: string; group: UsageGroup } => OPERATIONS[op] ?? { label: op, group: "mensajes" };

const n = (v: number | null) => v ?? 0;
const inputOf = (e: UsageEvent) => n(e.inputTokens) + n(e.cacheReadTokens) + n(e.cacheWriteTokens);
const dayOf = (iso: string) => iso.slice(0, 10);

export type NewUsageEvent = Omit<UsageEvent, "id" | "at"> & { id?: string; at?: string };

/** Stores an event and drops the ones older than the retention window. Never throws. */
export function recordUsage(store: Store, e: NewUsageEvent, now = Date.now()): UsageEvent {
  const ev: UsageEvent = { ...e, id: e.id ?? crypto.randomUUID(), at: e.at ?? new Date(now).toISOString() };
  try {
    store.put("usageEvent", ev);
    pruneUsage(store, now);
  } catch {
    /* usage is best effort: it must never break the feature that spent it */
  }
  return ev;
}

let lastPrune = 0;
/** At most once an hour per process (cheap scan otherwise). */
export function pruneUsage(store: Store, now = Date.now(), force = false) {
  if (!force && now - lastPrune < 3_600_000 && now >= lastPrune) return;
  lastPrune = now;
  const cutoff = new Date(now - RETENTION_DAYS * DAY_MS).toISOString();
  for (const e of store.list("usageEvent")) if (e.at < cutoff) store.delete("usageEvent", e.id);
}

/** Local-time calendar date (YYYY-MM-DD) of an instant. */
function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const localDay = (iso: string) => localDate(Date.parse(iso));

export function aggregateUsage(events: UsageEvent[], days: number, now = Date.now()): UsageView {
  const since = now - days * DAY_MS;
  const inWindow = events.filter((e) => Date.parse(e.at) >= since && Date.parse(e.at) <= now + DAY_MS);
  const mine = inWindow.filter((e) => e.operation !== USER_SESSION_OPERATION);
  const sessions = inWindow.filter((e) => e.operation === USER_SESSION_OPERATION);

  const totals = { costUsd: 0, calls: 0, failed: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };
  const dayMap = new Map<string, { date: string; costUsd: number; calls: number; byGroup: Record<string, number> }>();
  for (let i = days - 1; i >= 0; i--) {
    const date = localDate(now - i * DAY_MS);
    dayMap.set(date, { date, costUsd: 0, calls: 0, byGroup: {} });
  }
  const ops = new Map<string, UsageView["byOperation"][number]>();
  const models = new Map<string, UsageView["byModel"][number]>();

  for (const e of mine) {
    const cost = n(e.costUsd);
    totals.costUsd += cost;
    totals.calls += 1;
    if (!e.ok) totals.failed += 1;
    totals.inputTokens += inputOf(e);
    totals.outputTokens += n(e.outputTokens);
    totals.durationMs += n(e.durationMs);

    const info = opInfo(e.operation);
    const day = dayMap.get(localDay(e.at));
    if (day) {
      day.costUsd += cost;
      day.calls += 1;
      day.byGroup[info.group] = (day.byGroup[info.group] ?? 0) + cost;
    }
    const o = ops.get(e.operation) ?? { operation: e.operation, label: info.label, group: info.group, calls: 0, failed: 0, costUsd: 0, tokens: { input: 0, output: 0 }, durationMs: 0 };
    o.calls += 1;
    if (!e.ok) o.failed += 1;
    o.costUsd += cost;
    o.tokens.input += inputOf(e);
    o.tokens.output += n(e.outputTokens);
    o.durationMs += n(e.durationMs);
    ops.set(e.operation, o);

    const mk = [e.provider, e.account ?? "", e.model ?? "", e.effort ?? ""].join("\u0000");
    const m = models.get(mk) ?? { provider: e.provider, account: e.account, model: e.model, effort: e.effort, calls: 0, costUsd: 0, tokens: { input: 0, output: 0 } };
    m.calls += 1;
    m.costUsd += cost;
    m.tokens.input += inputOf(e);
    m.tokens.output += n(e.outputTokens);
    models.set(mk, m);
  }

  const recent: UsageRecent[] = [...mine]
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, 50)
    .map((e) => ({
      id: e.id, at: e.at, operation: e.operation, label: opInfo(e.operation).label, source: e.source, provider: e.provider, account: e.account,
      model: e.model, effort: e.effort, durationMs: e.durationMs, inputTokens: e.inputTokens === null && e.cacheReadTokens === null && e.cacheWriteTokens === null ? null : inputOf(e),
      outputTokens: e.outputTokens, costUsd: e.costUsd, ok: e.ok, error: e.error, url: e.url,
    }));

  return {
    days,
    totals,
    byDay: [...dayMap.values()],
    byOperation: [...ops.values()].sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
    byModel: [...models.values()].sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
    recent,
    userSessions: { calls: sessions.length, costUsd: sessions.reduce((s, e) => s + n(e.costUsd), 0) },
  };
}

/** Events visible in a space: its own plus the global ones. */
export function usageFor(store: Store, spaceId: string, days: number, now = Date.now()): UsageView {
  const all = store.list("usageEvent").filter((e) => e.spaceId === null || e.spaceId === spaceId);
  return aggregateUsage(all, days, now);
}

/** Fields of a finished T3 thread that an event needs besides usage. */
export function t3Event(
  base: { id: string; spaceId: string | null; at: string; operation: string; provider: string; account: string | null; effort: string | null; threadId: string; url: string | null; ok: boolean; error: string | null },
  u: ThreadUsage | null,
): NewUsageEvent {
  return {
    ...base,
    source: "t3",
    model: u?.model ?? null,
    tier: null,
    durationMs: u?.durationMs ?? null,
    inputTokens: u?.inputTokens ?? null,
    outputTokens: u?.outputTokens ?? null,
    cacheReadTokens: u?.cacheReadTokens ?? null,
    cacheWriteTokens: u?.cacheWriteTokens ?? null,
    costUsd: u?.costUsd ?? null,
  };
}

type ThreadAdapter = Pick<import("./agents/types").AgentAdapter, "usage" | "listModels">;

export interface ThreadRecord {
  /** Stable id, so recording twice is a no-op (e.g. "analysis:<runId>"). */
  id: string;
  spaceId: string | null;
  at: string;
  operation: string;
  /** T3 provider instance id. */
  provider: string;
  effort: string | null;
  threadId: string;
  url: string | null;
  ok: boolean;
  error: string | null;
  /** Skip reading the T3 log (usage is not known yet). */
  noUsage?: boolean;
}

/** Records a T3 thread once: reads its usage from T3's log (best effort) and the account's display name. Never throws. */
export async function recordThread(store: Store, adapter: ThreadAdapter, r: ThreadRecord, now = Date.now()): Promise<void> {
  try {
    if (store.get("usageEvent", r.id)) return;
    const usage = r.noUsage ? null : await Promise.resolve(adapter.usage?.(r.threadId)).catch(() => null);
    // The log knows the account the thread really ran with; the caller's guess is the fallback.
    const provider = usage?.provider || r.provider;
    const models = await Promise.resolve(adapter.listModels?.()).catch(() => undefined);
    const account = models?.find((m) => m.id === provider)?.name ?? null;
    const { noUsage: _n, ...base } = r;
    recordUsage(store, t3Event({ ...base, provider, account }, usage ?? null), now);
  } catch {
    /* best effort */
  }
}

/**
 * Once (guarded by BACKFILL_KEY): events for the analysis runs that already finished, from T3's logs.
 * Idempotent: event ids come from the run ids, so it never doubles what live recording wrote.
 */
export async function backfillUsage(store: Store, adapter: ThreadAdapter, modelOf: (spaceId: string) => { provider: string; effort?: string }, now = Date.now()): Promise<void> {
  if (store.getSetting(BACKFILL_KEY)) return;
  const cutoff = new Date(now - RETENTION_DAYS * DAY_MS).toISOString();
  for (const run of store.list("analysisRun")) {
    if (!run.threadId || run.status === "working") continue;
    const at = run.finishedAt ?? run.startedAt;
    if (at < cutoff) continue;
    const m = run.model ?? modelOf(run.spaceId);
    await recordThread(store, adapter, {
      id: `analysis:${run.id}`, spaceId: run.spaceId, at, operation: "analysis", provider: m.provider, effort: m.effort ?? null,
      threadId: run.threadId, url: run.url || null, ok: run.status === "done", error: run.status === "done" ? null : run.error,
    }, now);
  }
  store.setSetting(BACKFILL_KEY, "1");
}
