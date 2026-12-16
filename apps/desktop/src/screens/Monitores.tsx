import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ExternalLink, LoaderCircle, MessageCircleQuestion, Settings2, TriangleAlert, Workflow } from "lucide-react";
import { Conversation } from "@/components/Conversation";
import { REPLY_BOX_ID, ReplyBox } from "@/components/ReplyBox";
import { selectionAfterRefresh } from "@/lib/replyBox";
import { SendToT3 } from "@/components/SendToT3";
import { openExternal } from "@/lib/open";
import { api, type AppState, type Item, type MonitorFailure, type MonitorView } from "../api";
import { MonitorEditor } from "@/components/MonitorEditor";
import { ago } from "../util";
import { cn } from "@/lib/utils";
import { ReasonDialog } from "@/components/ReasonDialog";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/Tag";
import { ActivateFollowUp } from "@/components/ActivateFollowUp";
import { T3Block } from "@/components/T3Block";
import {
  STAGE_WORDS, discardedItems, flatOrder, fuenteOptions, groupItems, healthTotals, ignoreShortcut, moveSelection,
  scopeItems, selectionAfterDone, teTocaCount, type InboxItem,
} from "@/lib/monitorInbox";

export { groupOf } from "@/lib/monitorInbox";

const ALL = "all";
const TAB_KEY = "sm.monitores.tab";
const FUENTE_KEY = "sm.monitores.fuente";

function load(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key: string, v: string | null) {
  try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* storage unavailable */ }
}

function replyable(state: AppState, item: Item): boolean {
  const m = item.message;
  if (!m) return false;
  const account = state.accounts.find((a) => a.id === m.accountId);
  return !!account && !!state.connectors.find((c) => c.kind === account.kind)?.canReply;
}

const SOURCE_LABEL: Record<string, string> = { slack: "Abrir en Slack" };

export function Monitores({ state, onState, refresh }: { state: AppState; onState: (s: AppState) => void; refresh: () => void }) {
  const [tabRaw, setTabRaw] = useState<string>(() => load(TAB_KEY) ?? ALL);
  const [fuenteRaw, setFuenteRaw] = useState<string | null>(() => load(FUENTE_KEY));
  const [selId, setSelId] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  const [panel, setPanel] = useState<"failures" | "discarded" | null>(null);
  const [t3Open, setT3Open] = useState(false);
  const [notMineOpen, setNotMineOpen] = useState(false);
  const [fuenteMenu, setFuenteMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const monitors = state.monitors;
  const tab = tabRaw !== ALL && monitors.some((m) => m.id === tabRaw) ? tabRaw : ALL;
  const mon = tab === ALL ? undefined : monitors.find((m) => m.id === tab);
  const fuentes = fuenteOptions(mon);
  const fuente = fuentes.some((f) => f.placeId === fuenteRaw) ? fuenteRaw : null;
  const monitorId = mon?.id ?? null;

  const chooseTab = (t: string) => { setTabRaw(t); save(TAB_KEY, t); setFuenteRaw(null); save(FUENTE_KEY, null); setSelId(null); setFuenteMenu(false); };
  const chooseFuente = (f: string | null) => { setFuenteRaw(f); save(FUENTE_KEY, f); setFuenteMenu(false); setSelId(null); };

  const scope = useMemo(() => scopeItems(monitors, monitorId, fuente), [monitors, monitorId, fuente]);
  const groups = useMemo(() => groupItems(scope), [scope]);
  const order = useMemo(() => flatOrder(scope), [scope]);
  const ids = useMemo(() => order.map((x) => x.item.id), [order]);
  // A reply can move the item to another group or out of the list: keep it selected while listed, else the next one.
  const prevIds = useRef<string[]>(ids);
  useEffect(() => {
    if (selId && !ids.includes(selId)) setSelId(selectionAfterRefresh(prevIds.current, ids, selId));
    prevIds.current = ids;
  }, [ids, selId]);
  const effId = selId && ids.includes(selId) ? selId : (ids[0] ?? null);
  const current = order.find((x) => x.item.id === effId) ?? null;
  const showMonitor = tab === ALL;

  const scoped = monitorId ? monitors.filter((m) => m.id === monitorId) : monitors;
  const failures = scoped.flatMap((m) => m.failures ?? []);
  const health = healthTotals(scoped);
  const discardedToday = discardedItems(scope, false).length;

  // "Reintentar" in the health strip really retries every failure of the monitors in view (one call per monitor).
  const retryAll = async () => {
    setRetrying(true);
    setError(null);
    try {
      let last: AppState | null = null;
      for (const m of scoped) if ((m.failures?.length ?? 0) > 0) last = await api.retryFailures(m.id);
      if (last) onState(last);
    } catch { setError("No se pudo reintentar. Prueba de nuevo en un momento."); } finally { setRetrying(false); }
  };

  // First time an item is opened in the detail: mark it seen (fire and forget).
  const seenId = current && !current.item.seenAt ? current.item.id : null;
  useEffect(() => {
    if (!seenId) return;
    void api.markSeen(seenId).then(() => refresh(), () => undefined);
  }, [seenId, refresh]);

  const done = useCallback(async (id: string) => {
    setError(null);
    const next = selectionAfterDone(ids, id);
    try {
      await api.itemAction(id, { action: "done" });
      setSelId(next);
      refresh();
    } catch { setError("No se pudo marcar como listo."); }
  }, [ids, refresh]);

  // The reply box shows for messages whose account's connector can send replies.
  const canReply = !!current && replyable(state, current.item);
  const canSendT3 = !!current && !current.item.agentRun;
  const canDismiss = !!current && !!current.item.conversation && current.item.state !== "done";
  const dialogOpen = t3Open || notMineOpen || editing !== null || panel !== null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreShortcut(e, dialogOpen || !!document.querySelector('[role="dialog"]'))) return;
      const k = e.key.toLowerCase();
      if (k === "arrowdown" || k === "j") { e.preventDefault(); setSelId(moveSelection(ids, effId, 1)); }
      else if (k === "arrowup" || k === "k") { e.preventDefault(); setSelId(moveSelection(ids, effId, -1)); }
      else if (!current) return;
      else if (k === "t" && canSendT3) { e.preventDefault(); setT3Open(true); }
      else if (k === "r" && canReply) { e.preventDefault(); document.getElementById(REPLY_BOX_ID)?.focus(); }
      else if (k === "e") { e.preventDefault(); void done(current.item.id); }
      else if (k === "n" && canDismiss) { e.preventDefault(); setNotMineOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialogOpen, ids, effId, current, canSendT3, canReply, canDismiss, done]);

  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-2.5">
        <h1 className="text-sm font-semibold">Monitores</h1>
        <nav className="ml-2 flex flex-wrap items-center gap-1" aria-label="Monitores">
          <TabButton on={tab === ALL} onClick={() => chooseTab(ALL)}>Todos los monitores</TabButton>
          {monitors.map((m) => {
            const n = teTocaCount(m);
            return (
              <TabButton key={m.id} on={tab === m.id} onClick={() => chooseTab(m.id)}>
                {m.name}
                {n > 0 && <span className="ml-1.5 text-urgent tabular-nums">{n}</span>}
                {(m.failures?.length ?? 0) > 0 && <span className="ml-1 text-urgent" title="Con fallos" aria-label="Con fallos">⚠</span>}
                {m.flow?.enabled && (
                  <Workflow className={cn("ml-1 inline size-3", m.flowIssue ? "text-urgent" : "text-info")}
                    aria-label={m.flowIssue ? `Flujo con problema: ${m.flowIssue}` : "Flujo con T3 activo"}>
                    <title>{m.flowIssue ?? `Flujo con T3 activo · ${m.flowToday} hoy`}</title>
                  </Workflow>
                )}
              </TabButton>
            );
          })}
          <TabButton on={false} onClick={() => setEditing("new")}>+ Nuevo</TabButton>
        </nav>
        {fuentes.length > 0 && (
          <div className="relative">
            <button type="button" onClick={() => setFuenteMenu((v) => !v)} aria-haspopup="listbox" aria-expanded={fuenteMenu}
              className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs text-muted-foreground hover:bg-accent">
              Fuente: {fuentes.find((f) => f.placeId === fuente)?.name ?? "todas"}<ChevronDown className="size-3" />
            </button>
            {fuenteMenu && (
              <div role="listbox" className="absolute top-8 left-0 z-20 min-w-44 rounded-md border bg-popover p-1 text-xs shadow-md">
                {[{ placeId: null as string | null, name: "Todas" }, ...fuentes].map((f) => (
                  <button key={f.placeId ?? "all"} role="option" aria-selected={f.placeId === fuente} onClick={() => chooseFuente(f.placeId)}
                    className={cn("flex w-full items-center rounded px-2 py-1.5 text-left hover:bg-accent", f.placeId === fuente && "font-medium")}>
                    {f.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <ActivateFollowUp items={order.map(x => x.item)} refresh={refresh} batch />
        {mon && (
          <Button variant="outline" size="xs" className="ml-auto" onClick={() => setEditing("edit")}><Settings2 />Fuentes y regla</Button>
        )}
      </header>

      <HealthStrip health={health} failures={failures.length} retrying={retrying} onSee={() => setPanel("failures")} onRetry={() => void retryAll()} />
      {error && <p role="alert" className="shrink-0 border-b px-4 py-1.5 text-xs text-urgent">{error}</p>}

      {monitors.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground">
          <p>Todavía no hay monitores en este espacio.</p>
          <Button size="sm" onClick={() => setEditing("new")}>Crear un monitor</Button>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] min-[760px]:grid-cols-[300px_minmax(0,1fr)] min-[760px]:grid-rows-1">
          <div className="flex min-h-0 flex-col border-b min-[760px]:border-r min-[760px]:border-b-0">
            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {order.length === 0 && <p className="px-4 py-6 text-center text-muted-foreground">Nada pendiente.</p>}
              {groups.map((g) => g.items.length > 0 && (
                <section key={g.key}>
                  <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-1 text-[11px] text-muted-foreground">
                    <span className={cn("size-1.5 rounded-full", g.key === "te_toca" ? "bg-urgent" : "bg-info")} />
                    {g.label} · <span className="tabular-nums">{g.items.length}</span>
                  </div>
                  {g.items.map((x) => (
                    <Row key={x.item.id} x={x} on={x.item.id === effId} showMonitor={showMonitor} muted={g.key === "esperas"} onClick={() => setSelId(x.item.id)} />
                  ))}
                </section>
              ))}
            </div>
            <div className="shrink-0 border-t px-3 py-2 text-[11.5px] text-muted-foreground">
              <span className="font-medium text-foreground">{discardedToday} descartados hoy</span> por la IA ·{" "}
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setPanel("discarded")}>revisar</button>
            </div>
          </div>

          <div className="min-h-0 min-w-0 overflow-y-auto">
            {current ? (
              <Detail
                key={current.item.id}
                x={current}
                state={state}
                refresh={refresh}
                canReply={canReply}
                canDismiss={canDismiss}
                onT3={() => setT3Open(true)}
                onDone={() => void done(current.item.id)}
                onNotMine={() => setNotMineOpen(true)}
                showMonitor={showMonitor}
              />
            ) : (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-1 p-8 text-center">
                <Check className="size-5 text-success" />
                <p className="font-medium">Nada pendiente</p>
                <p className="text-muted-foreground">Cuando algo te toque, aparece aquí.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {current && t3Open && <SendToT3 item={current.item} state={state} open={t3Open} onOpenChange={setT3Open} onSent={refresh} />}
      {current && canDismiss && (
        <ReasonDialog
          open={notMineOpen}
          onOpenChange={setNotMineOpen}
          title="No es para mí"
          description="La IA lo usará como ejemplo para no repetirlo."
          confirm="No es para mí"
          placeholder="Por qué no es para ti (opcional)"
          onConfirm={async (reason) => {
            const next = selectionAfterDone(ids, current.item.id);
            await api.notMine(current.item.id, reason);
            setSelId(next);
            refresh();
          }}
        />
      )}
      {panel === "failures" && <FailuresDialog monitors={scoped} failures={failures} onClose={() => setPanel(null)} onState={onState} />}
      {panel === "discarded" && <DiscardedDialog scope={scope} showMonitor={showMonitor} onClose={() => setPanel(null)} refresh={refresh} />}
      {editing && (
        <MonitorEditor
          key={editing === "edit" && mon ? mon.id : "new"}
          monitor={editing === "edit" ? (mon ?? null) : null}
          state={state}
          onClose={() => setEditing(null)}
          onState={onState}
        />
      )}
    </>
  );
}

function TabButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cn("inline-flex h-7 items-center rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent/60", on && "bg-accent font-medium text-foreground")}>
      {children}
    </button>
  );
}

function HealthStrip({ health, failures, retrying, onSee, onRetry }: { health: ReturnType<typeof healthTotals>; failures: number; retrying: boolean; onSee: () => void; onRetry: () => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1 border-b bg-foreground/[0.02] px-4 py-1.5 text-[11.5px] text-muted-foreground">
      <span>
        {health.checkedAt ? <>Revisado <b className="font-medium text-foreground">{ago(health.checkedAt)}</b></> : "Aún sin revisar"}
        {" · "}hoy <b className="font-medium text-foreground tabular-nums">{health.readToday}</b> leídos
        {" · "}<b className="font-medium text-foreground tabular-nums">{health.forYouToday}</b> para ti
        {" · "}<b className="font-medium text-foreground tabular-nums">{health.discardedToday}</b> descartados
      </span>
      {failures > 0 && (
        <span className="ml-auto inline-flex items-center gap-2 text-urgent">
          <TriangleAlert className="size-3.5" />
          <b className="font-medium">{failures} {failures === 1 ? "fallido" : "fallidos"}</b>
          <button type="button" className="underline underline-offset-2" onClick={onSee}>ver</button>
          <Button variant="outline" size="xs" className="h-5 px-2 text-[11px]" disabled={retrying} onClick={onRetry}>
            {retrying && <LoaderCircle className="animate-spin" />}Reintentar
          </Button>
        </span>
      )}
    </div>
  );
}

function Row({ x, on, showMonitor, muted, onClick }: { x: InboxItem; on: boolean; showMonitor: boolean; muted: boolean; onClick: () => void }) {
  const m = x.item;
  const who = m.message?.author ?? m.conversation?.who ?? "";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={on}
      ref={(el) => { if (on) el?.scrollIntoView({ block: "nearest" }); }}
      className={cn("flex w-full flex-col gap-0.5 border-l-2 border-transparent px-3 py-1.5 text-left hover:bg-accent/40", on && "border-primary bg-primary/10 hover:bg-primary/10")}
    >
      <span className={cn("flex items-center gap-1.5", muted ? "font-normal" : "font-medium")}>
        <span className="min-w-0 truncate">{m.title}</span>
        {!m.seenAt && <span className="shrink-0 rounded-full bg-urgent/20 px-1.5 text-[9.5px] font-medium text-urgent">nuevo</span>}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        {m.fromBot && <span className="shrink-0 rounded-full border px-1.5 text-[9.5px]">bot</span>}
        <span className="truncate">{[who, m.source, ago(m.waitingSince)].filter(Boolean).join(" · ")}</span>
      </span>
      {showMonitor && <span className="truncate text-[10.5px] text-muted-foreground/80">{x.monitorName}</span>}
    </button>
  );
}

const FLOW_DRAFT = {
  pending: "cuando T3 termine, deja un borrador aquí abajo",
  done: "borrador listo abajo; revísalo antes de enviar",
  skipped: "sin borrador",
  failed: "sin borrador",
} as const;

/** Wave 12: what the monitor flow did with this item (opened T3 by itself, its draft, or why it could not). */
function FlowNote({ item, monitor, maxRunning, refresh }: { item: Item; monitor?: MonitorView; maxRunning: number; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flow = item.agentRun?.flow;
  if (item.flowQueued && !item.flowFor) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Workflow className="size-3.5 shrink-0" />
        <span>En cola para el flujo: T3 se abre en cuanto haya espacio (máximo {maxRunning} a la vez).</span>
      </div>
    );
  }
  // A "te toca" from before the flow was turned on: the flow does not take it by itself, you choose.
  const backlog = !!monitor?.flow?.enabled && !monitor.flowIssue && !item.flowFor && !item.flowError && !flow &&
    item.state === "open" && item.conversation?.status === "te_toca" &&
    item.agentRun?.status !== "working" && item.agentRun?.status !== "waiting" &&
    Date.parse(item.waitingSince) < Date.parse(monitor.flow.enabledAt);
  if (backlog) {
    const launch = async () => {
      setBusy(true);
      setError(null);
      try { await api.flowLaunch(item.id); refresh(); } catch (e) { setError(e instanceof Error ? e.message : "No se pudo lanzar."); } finally { setBusy(false); }
    };
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Workflow className="size-3.5 shrink-0" />
        <span>Llegó antes de activar el flujo, así que no se lanzó solo.</span>
        <Button variant="outline" size="xs" disabled={busy} onClick={() => void launch()}>{busy ? "Abriendo…" : "Lanzar flujo"}</Button>
        {error && <span className="text-urgent">{error}</span>}
      </div>
    );
  }
  if (item.flowError) {
    const retry = async () => {
      setBusy(true);
      setError(null);
      try { await api.flowRetry(item.id); refresh(); } catch { setError("No se pudo reintentar."); } finally { setBusy(false); }
    };
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-urgent">
        <Workflow className="size-3.5" />
        <span>Flujo: {item.flowError.error}</span>
        <Button variant="outline" size="xs" disabled={busy} onClick={() => void retry()}>{busy ? "Abriendo…" : "Reintentar"}</Button>
        {error && <span>{error}</span>}
      </div>
    );
  }
  if (!flow) return null;
  const note = flow.note && (flow.draft === "skipped" || flow.draft === "failed") ? ` (${flow.note.toLowerCase()})` : "";
  return (
    <div className={cn("flex items-center gap-2 text-xs", flow.draft === "failed" ? "text-urgent" : "text-muted-foreground")}>
      <Workflow className="size-3.5 shrink-0" />
      <span>{flow.monitorId ? "Flujo del monitor" : "T3"} · {flow.delivery === "sent" ? "Respuesta enviada" : FLOW_DRAFT[flow.draft]}{note}</span>
    </div>
  );
}

function RunTag({ status }: { status: NonNullable<Item["agentRun"]>["status"] }) {
  switch (status) {
    case "working": return <Tag tone="info" dot={false}><LoaderCircle className="size-3 animate-spin" />T3 trabajando</Tag>;
    case "waiting": return <Tag tone="urgent" dot={false}><MessageCircleQuestion className="size-3" />T3 te pregunta</Tag>;
    case "done": return <Tag tone="ok" dot={false}><Check className="size-3" />T3 terminó</Tag>;
    case "failed": return <Tag tone="urgent" dot={false}><TriangleAlert className="size-3" />T3 falló</Tag>;
  }
}

function Detail({ x, state, refresh, canReply, canDismiss, onT3, onDone, onNotMine, showMonitor }: {
  x: InboxItem; state: AppState; refresh: () => void; canReply: boolean; canDismiss: boolean;
  onT3: () => void; onDone: () => void; onNotMine: () => void; showMonitor: boolean;
}) {
  const m = x.item;
  const [rev, setRev] = useState(0);
  const run = m.agentRun;
  const original = m.message?.url || m.url;
  const originalLabel = SOURCE_LABEL[m.source.toLowerCase().split(/[\s·:/]/)[0] ?? ""] ?? "Abrir original";
  const author = m.message?.author ?? m.conversation?.who;
  const meta = [showMonitor ? x.monitorName : null, m.source, author ? (m.fromBot ? `${author} (bot)` : author) : null, ago(m.waitingSince)].filter(Boolean).join(" · ");
  return (
    <article className="flex flex-col gap-3 px-4 py-3.5">
      <span className="text-[11.5px] text-muted-foreground">{meta}</span>
      <div className="flex items-start gap-2">
        <h2 className="text-sm font-semibold">{m.title}</h2>
        {run && <RunTag status={run.status} />}
      </div>
      {m.conversation?.why && <div className="border-l-2 border-urgent pl-2.5 text-foreground/80">{m.conversation.why}</div>}
      <FlowNote item={m} monitor={state.monitors.find((mon) => mon.id === m.monitorId)} maxRunning={state.flow.maxRunning} refresh={refresh} />
      {run && <T3Block item={m} run={run} state={state} refresh={refresh} />}
      <div className="flex flex-wrap items-center gap-1.5">
        {!run && <Button size="xs" onClick={onT3}>Enviar a T3<Kbd className="ml-1">T</Kbd></Button>}
        <Button variant="outline" size="xs" onClick={onDone}>Listo<Kbd className="ml-1">E</Kbd></Button>
        {original && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => void openExternal(original)}>{originalLabel}<ExternalLink /></Button>}
        {canDismiss && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={onNotMine}>No es para mí…<Kbd className="ml-1">N</Kbd></Button>}
      </div>
      {m.message ? (
        <Conversation itemId={m.id} version={rev} lastMessageId={m.conversation?.lastMessageId} thread={m.conversation?.ref.kind === "thread"}>
          {canReply && <ReplyBox item={m} state={state} onSent={() => { setRev((n) => n + 1); refresh(); }} onSentDone={onDone} />}
        </Conversation>
      ) : (
        <>
          {m.excerpt && <div className="whitespace-pre-wrap text-foreground/80">{m.excerpt}</div>}
          {canReply && <ReplyBox item={m} state={state} onSent={() => { setRev((n) => n + 1); refresh(); }} onSentDone={onDone} />}
        </>
      )}
      <span className="text-[11.5px] text-muted-foreground">↑↓ para moverte · R responde · ⌘⇧↵ responde y marca Listo</span>
    </article>
  );
}

function FailuresDialog({ monitors, failures, onClose, onState }: { monitors: MonitorView[]; failures: MonitorFailure[]; onClose: () => void; onState: (s: AppState) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, calls: { monitorId: string; failureId?: string }[]) => {
    setBusy(key);
    setError(null);
    try {
      let last: AppState | null = null;
      for (const c of calls) last = await api.retryFailures(c.monitorId, c.failureId);
      if (last) onState(last);
    } catch { setError("No se pudo reintentar. Prueba de nuevo en un momento."); } finally { setBusy(null); }
  };
  const nameOf = (id: string) => monitors.find((m) => m.id === id)?.name;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>No se pudieron leer</DialogTitle>
          <DialogDescription>{failures.length} · no se reintentan solos hasta que lo pidas</DialogDescription>
        </DialogHeader>
        {failures.length === 0 ? (
          <p className="text-muted-foreground">Nada fallido.</p>
        ) : (
          <>
            <div className="flex justify-end">
              <Button variant="outline" size="xs" disabled={busy !== null}
                onClick={() => void run("all", monitors.filter((m) => (m.failures?.length ?? 0) > 0).map((m) => ({ monitorId: m.id })))}>
                {busy === "all" && <LoaderCircle className="animate-spin" />}Reintentar todos
              </Button>
            </div>
            <ul className="flex flex-col divide-y rounded-md border">
              {failures.map((f) => (
                <li key={f.id} className="flex items-start gap-2.5 px-3 py-2">
                  <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-urgent/20 text-[11px] font-semibold text-urgent">!</span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{f.label}</div>
                    <div className="text-[11.5px] text-muted-foreground">
                      Falló {STAGE_WORDS[f.stage] ?? f.stage}: {f.error} ({f.attempts} {f.attempts === 1 ? "intento" : "intentos"}, último {ago(f.lastAt)})
                      {monitors.length > 1 && nameOf(f.monitorId) && <> · {nameOf(f.monitorId)}</>}
                    </div>
                    {f.url && <button type="button" className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => void openExternal(f.url!)}>Abrir<ExternalLink className="size-3" /></button>}
                  </div>
                  <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => void run(f.id, [{ monitorId: f.monitorId, failureId: f.id }])}>
                    {busy === f.id && <LoaderCircle className="animate-spin" />}Reintentar
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}

function DiscardedDialog({ scope, showMonitor, onClose, refresh }: { scope: InboxItem[]; showMonitor: boolean; onClose: () => void; refresh: () => void }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = discardedItems(scope, all);
  const undo = async (id: string) => {
    setBusy(id);
    setError(null);
    try { await api.undoAuto(id); refresh(); } catch { setError("No se pudo deshacer."); } finally { setBusy(null); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{all ? "Descartados" : "Descartados hoy"}</DialogTitle>
          <DialogDescription>{items.length} · la IA no los vio como trabajo tuyo</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button variant="ghost" size="xs" onClick={() => setAll((v) => !v)}>{all ? "Solo hoy" : "Ver anteriores"}</Button>
        </div>
        {items.length === 0 ? (
          <p className="text-muted-foreground">Nada descartado {all ? "todavía" : "hoy"}.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-md border">
            {items.map((x) => (
              <li key={x.item.id} className="flex items-start gap-2.5 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{x.item.title}</div>
                  <div className="text-[11.5px] text-muted-foreground">{x.item.conversation?.autoClosed?.reason}</div>
                  {showMonitor && <div className="text-[10.5px] text-muted-foreground/80">{x.monitorName}</div>}
                </div>
                <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => void undo(x.item.id)}>
                  {busy === x.item.id && <LoaderCircle className="animate-spin" />}Sí era para mí
                </Button>
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
