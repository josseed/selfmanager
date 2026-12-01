import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { AgentMap, AppState, DuplicateMergeReq, SessionSearchRes, TopicView } from "../api";
import { mapApi } from "../api";
import { SessionSearchResults, type AiState } from "@/components/agents/SessionSearchResults";
import { statusParam, type StatusFilter } from "@/lib/sessionSearch";
import { openExternal } from "@/lib/open";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { WorkList } from "@/components/agents/WorkList";
import { AreaPanel } from "@/components/agents/AreaPanel";
import { AreaDetail } from "@/components/agents/AreaDetail";
import { AreaDialog } from "@/components/agents/AreaDialog";
import { TopicDetail, UNSORTED_ID } from "@/components/agents/TopicDetail";
import { countsOf, plural, recentOnly } from "@/lib/topics";
import { groupByArea } from "@/lib/areas";
import { buildWorkList, reviewCount } from "@/lib/workList";

const POLL_BUSY_MS = 3000;
const POLL_IDLE_MS = 30000;

function progressLabel(p: AgentMap["progress"], analyzing: number): string | null {
  switch (p.phase) {
    case "briefing": return "Leyendo proyectos…";
    case "reading": return p.total > 0 ? `Leyendo ${p.done} de ${p.total} sesiones…` : "Leyendo sesiones…";
    case "grouping": return "Agrupando…";
    default: return analyzing > 0 ? `Analizando ${plural(analyzing, "tema", "temas")}…` : null;
  }
}

type View = "areas" | "list";
const VIEW_KEY = "selfmanager.agentes.view";
// A saved "bubbles" (removed view) falls back to "areas".
function loadView(): View {
  try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "areas"; } catch { return "areas"; }
}

const RECENT_KEY = "selfmanager.agentes.recent";
const OTHERS_KEY = "__otros";
function loadRecent(): boolean {
  try { return localStorage.getItem(RECENT_KEY) !== "0"; } catch { return true; }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Sin tema" shown as a pseudo topic so tiles and detail share one component. */
function unsortedTopic(map: AgentMap): TopicView {
  const s = map.unsorted;
  const forgotten = s.filter((c) => c.analysis?.verdict === "olvidada" && !c.analysis.dismissed && !c.mergedInto).length;
  const needless = s.filter((c) => c.analysis?.verdict === "innecesaria" && !c.analysis.dismissed && !c.mergedInto).length;
  return {
    id: UNSORTED_ID, name: "Sin tema", summary: "Más antiguas de 30 días o aún sin leer.", pinned: false, x: 0, y: 0,
    sessions: s, counts: countsOf(s), analysisSummary: null, analyzedAt: null,
    flags: { olvidadas: forgotten, innecesarias: needless }, areaId: null, pulse: 0,
    analyzing: map.unsortedAnalysis?.analyzing ?? null, queued: map.unsortedAnalysis?.queued ?? false,
  };
}

export function Agentes({ state, initialQuery }: { state: AppState; initialQuery?: { q: string; n: number } }) {
  const spaceId = state.activeSpaceId;
  const [query, setQuery] = useState(initialQuery?.q ?? "");
  const [debounced, setDebounced] = useState(initialQuery?.q ?? "");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [res, setRes] = useState<SessionSearchRes | null>(null);
  const [aiRes, setAiRes] = useState<SessionSearchRes | null>(null);
  const [ai, setAi] = useState<AiState>({ phase: "idle" });
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const searching = query.trim() !== "";

  // A new query from the palette (⌘↵) fills the input.
  useEffect(() => {
    if (initialQuery) { setQuery(initialQuery.q); setDebounced(initialQuery.q); }
  }, [initialQuery]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 150);
    return () => clearTimeout(t);
  }, [query]);

  // Changing the query or filter leaves AI results and returns to normal search.
  useEffect(() => { setAiRes(null); setAi({ phase: "idle" }); }, [query, status, spaceId]);

  useEffect(() => {
    if (!debounced.trim()) { setRes(null); return; }
    let live = true;
    const poll = () => mapApi.searchSessions(debounced, statusParam(status), 30)
      .then((r) => { if (live) { setRes(r); setSel(0); } }).catch(() => { if (live) setRes(null); });
    void poll();
    return () => { live = false; };
  }, [debounced, status, spaceId]);

  // ⌘F or "/" focuses the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = ai.phase === "done" && aiRes ? aiRes : res;
  const runAi = () => {
    const q = query;
    setAi({ phase: "loading" });
    mapApi.searchSessionsAI(q, statusParam(status))
      .then((r) => { setAiRes(r); setSel(0); setAi({ phase: "done" }); })
      .catch((e) => setAi({ phase: "error", message: message(e) }));
  };
  const onSearchKey = (e: React.KeyboardEvent) => {
    const n = shown?.hits.length ?? 0;
    if (e.key === "Escape") { e.preventDefault(); setQuery(""); setDebounced(""); inputRef.current?.blur(); }
    else if (e.key === "ArrowDown" && n) { e.preventDefault(); setSel((i) => Math.min(n - 1, i + 1)); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && n) { e.preventDefault(); const h = shown!.hits[sel]; if (h) void openExternal(h.session.url); }
  };
  const [fullMap, setMap] = useState<AgentMap | null>(null);
  // "Solo últimos 30 días": hides sessions with no movement for more than 30 days (per viewer).
  const [recent, setRecentState] = useState<boolean>(loadRecent);
  const setRecent = (v: boolean) => {
    setRecentState(v);
    try { localStorage.setItem(RECENT_KEY, v ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  const map = useMemo(() => (fullMap && recent ? recentOnly(fullMap, Date.now()) : fullMap), [fullMap, recent]);
  const [error, setError] = useState<string | null>(null);
  const [openTopicId, setOpenTopicId] = useState<string | null>(null);
  const [editAreaId, setEditAreaId] = useState<string | null>(null);
  /** Area open as a whole (OTHERS_KEY = "Otros"); a topic opened from it goes back to it. */
  const [openAreaKey, setOpenAreaKey] = useState<string | null>(null);
  const [view, setViewState] = useState<View>(loadView);
  const setView = (v: View) => {
    setViewState(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable */ }
  };
  const gen = useRef(0);
  const spaceRef = useRef(spaceId);
  spaceRef.current = spaceId;

  // Each fetch or mutation takes a ticket; only the latest one applies, so a slow poll never
  // overwrites a newer response.
  const run = useCallback(async (fn: () => Promise<AgentMap>) => {
    const my = ++gen.current;
    const sp = spaceRef.current;
    try {
      const res = await fn();
      if (gen.current === my && spaceRef.current === sp) { setMap(res); setError(null); }
    } catch (e) {
      if (gen.current === my && spaceRef.current === sp) setError(message(e));
    }
  }, []);

  const load = useCallback(() => run(() => mapApi.agentMap()), [run]);

  // Fetch on mount and when the space changes.
  useEffect(() => {
    setMap(null);
    setError(null);
    setOpenTopicId(null);
    setEditAreaId(null);
    setOpenAreaKey(null);
    void load();
  }, [spaceId, load]);

  // Poll: fast while ordering or analysis runs, slow otherwise.
  const busy = !!map && (map.progress.phase !== "idle" || map.analysis.running > 0 || map.duplicates.some((d) => d.context?.status === "working"));
  useEffect(() => {
    const t = setInterval(() => void load(), busy ? POLL_BUSY_MS : POLL_IDLE_MS);
    return () => clearInterval(t);
  }, [busy, load]);

  const topics = map?.topics ?? [];
  const areas = map?.areas ?? [];
  const { panels, others } = useMemo(() => groupByArea(areas, topics), [areas, topics]);
  const sin = useMemo(() => (map ? unsortedTopic(map) : null), [map]);

  const openTopic = openTopicId === UNSORTED_ID ? sin : topics.find((t) => t.id === openTopicId) ?? null;
  // If the open topic disappears (merged, reordered), go back to the overview.
  useEffect(() => {
    if (map && openTopicId && !openTopic) setOpenTopicId(null);
  }, [map, openTopicId, openTopic]);

  const hasSin = !!sin && sin.sessions.length > 0;
  const duplicates = map?.duplicates ?? [];
  const toReview = useMemo(() => reviewCount(buildWorkList(topics, areas, hasSin ? sin : null, duplicates)), [topics, areas, sin, hasSin, duplicates]);
  // Duplicate actions throw so the dialog can show the error; the fresh map applies right away.
  const apply = async (fn: () => Promise<AgentMap>) => { const res = await fn(); setMap(res); setError(null); return res; };
  const dupActions = {
    context: async (id: string, mode: "ai" | "raw") => { await apply(() => mapApi.duplicateContext(id, mode)); },
    merge: async (id: string, body: DuplicateMergeReq) => {
      const pair = fullMap?.duplicates.find((d) => d.id === id);
      const res = await apply(() => mapApi.mergeDuplicate(id, body));
      if ("keep" in body || !pair) return;
      // "Unir y abrir": open the new session both were joined into.
      const cards = [...res.topics.flatMap((t) => t.sessions), ...res.unsorted];
      const into = cards.find((c) => c.id === pair.a)?.mergedInto?.id;
      const url = cards.find((c) => c.id === into)?.url;
      if (url) void openExternal(url);
    },
    reject: async (id: string, rejected: boolean) => { await apply(() => mapApi.rejectDuplicate(id, rejected)); },
    undo: async (id: string) => { await apply(() => mapApi.undoDuplicate(id)); },
  };
  const editArea = areas.find((a) => a.id === editAreaId) ?? null;
  const noProjects = state.agents.projects.length === 0;
  const label = map ? progressLabel(map.progress, map.analysis.running) : null;
  const shownError = map?.progress.error ?? map?.analysis.error ?? error;
  const sessionCount = topics.reduce((n, t) => n + t.sessions.length, 0) + (map?.unsorted.length ?? 0);

  const aiReady = !!map?.analysis.enabled && !!map?.analysis.projectName;
  const analyzeTopic = (id: string) => mapApi.analyzeTopic(id, !recent).then((res) => { setMap(res); setError(null); });
  const openPanel = openAreaKey === OTHERS_KEY ? { area: null, topics: others } : panels.find((p) => p.area.id === openAreaKey) ?? null;

  if (openTopic && map) {
    return (
      <TopicDetail
        key={openTopic.id}
        topic={openTopic}
        area={areas.find((a) => a.id === openTopic.areaId) ?? null}
        areas={areas}
        unsorted={openTopic.id === UNSORTED_ID}
        others={topics.filter((t) => t.id !== openTopic.id)}
        onBack={() => setOpenTopicId(null)}
        includeOld={!recent}
        onAnalyze={() => analyzeTopic(openTopic.id)}
        onRename={(name) => void run(() => mapApi.updateTopic(openTopic.id, { name }))}
        onPin={(pinned) => void run(() => mapApi.updateTopic(openTopic.id, { pinned }))}
        onMerge={(into) => { setOpenTopicId(into); void run(() => mapApi.mergeTopics(openTopic.id, into)); }}
        onDismiss={(id, dismissed) => void run(() => mapApi.dismissSession(id, dismissed))}
        onMove={(id, topicId) => void run(() => mapApi.moveSession(id, topicId))}
        onMoveArea={(areaId) => void run(() => mapApi.moveTopicArea(openTopic.id, areaId))}
      />
    );
  }

  if (openPanel && map) {
    const isOthers = openPanel.area === null;
    return (
      <>
        <AreaDetail
          key={openAreaKey!}
          area={openPanel.area} topics={openPanel.topics} sin={isOthers && hasSin ? sin : null}
          areas={areas} allTopics={topics} duplicates={duplicates} aiReady={aiReady} dupActions={dupActions} includeOld={!recent}
          onBack={() => setOpenAreaKey(null)} onOpenTopic={setOpenTopicId}
          onEditArea={openPanel.area ? () => setEditAreaId(openPanel.area!.id) : undefined}
          onAnalyzeTopic={analyzeTopic}
          onDismiss={(id, dismissed) => void run(() => mapApi.dismissSession(id, dismissed))}
          onMove={(id, topicId) => void run(() => mapApi.moveSession(id, topicId))}
        />
        <AreaDialog key={editArea?.id ?? "none"} area={editArea} onClose={() => setEditAreaId(null)} onSave={(id, body) => void run(() => mapApi.updateArea(id, body))} />
      </>
    );
  }

  return (
    <>
      <PageHeader title="Agentes" meta={map ? `${plural(areas.length, "área", "áreas")} · ${plural(topics.length, "tema", "temas")} · ${plural(sessionCount, "sesión", "sesiones")}` : undefined}>
        {label && (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />
            {label}
          </span>
        )}
        {shownError && <span className="max-w-[320px] truncate text-[11px] text-urgent" title={shownError}>{shownError}</span>}
        {!noProjects && (
          <label className="flex h-7 w-[240px] items-center gap-1.5 rounded-md border px-2 text-muted-foreground focus-within:border-ring">
            <Search className="size-3.5 shrink-0" />
            <input
              ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey}
              placeholder="Buscar sesiones…" aria-label="Buscar sesiones"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <kbd className="rounded border px-1 text-[10px]">esc</kbd>
          </label>
        )}
        {!noProjects && (
          <button
            type="button" role="switch" aria-checked={recent} onClick={() => setRecent(!recent)}
            title={recent ? "Mostrando solo sesiones con movimiento en los últimos 30 días. Clic para ver todas." : "Mostrando todas las sesiones. Clic para ocultar las de más de 30 días."}
            className={`cursor-pointer rounded-md border px-2 py-[3px] text-[11px] ${recent ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            {recent ? "Últimos 30 días" : "Todas las sesiones"}
          </button>
        )}
        {!noProjects && (
          <div role="radiogroup" aria-label="Vista" className="flex overflow-hidden rounded-md border text-[11px]">
            {([["areas", "Áreas"], ["list", "Lista"]] as const).map(([v, text]) => (
              <button
                key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
                title={v === "list" ? "Lo que hay que revisar, lo que se está trabajando y lo pendiente" : undefined}
                className={`cursor-pointer px-2 py-[3px] ${view === v ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {text}
                {v === "list" && toReview > 0 && <span className="ml-1 font-semibold text-urgent tabular-nums" aria-label={`${toReview} por revisar`}>{toReview}</span>}
              </button>
            ))}
          </div>
        )}
        {!noProjects && (
          <Button variant="outline" size="xs" disabled={!map || map.progress.phase !== "idle"} onClick={() => void run(() => mapApi.reorderMap())}>
            Reordenar
          </Button>
        )}
      </PageHeader>
      {state.agents.error && <p className="px-6 pt-3 text-xs text-urgent">{state.agents.error}</p>}
      {noProjects ? (
        <p className="px-6 py-5 text-muted-foreground">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
      ) : searching ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SessionSearchResults
            q={query} res={shown} status={status} onStatus={setStatus} selected={sel} onSelect={setSel}
            ai={ai} aiReady={state.ai.ready} onAi={runAi}
          />
        </div>
      ) : !map ? null : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-1 px-6 py-5">
            {topics.length === 0 && !state.ai.ready && (
              <p className="mb-2 text-muted-foreground">Elige una IA en Ajustes para ordenar las sesiones por tema.</p>
            )}
            {(panels.length > 0 || others.length > 0 || hasSin) && (
              <>
                {view === "list" ? (
                  <WorkList
                    topics={topics} areas={areas} sin={hasSin ? sin : null} onOpenTopic={setOpenTopicId}
                    duplicates={duplicates} aiReady={aiReady} dupActions={dupActions}
                    onDismiss={(id, dismissed) => void run(() => mapApi.dismissSession(id, dismissed))}
                    onMove={(id, topicId) => void run(() => mapApi.moveSession(id, topicId))}
                  />
                ) : (
                <>
                <p className="mb-3 flex flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground">
                  <span><i className="mr-1.5 inline-block size-2 rounded-full bg-info" />trabajando ahora</span>
                  <span><i className="mr-1.5 inline-block size-2 rounded-full bg-urgent" />olvidadas / te espera</span>
                  <span>tamaño = sesiones · color = área · apagado = sin movimiento hace +7 días</span>
                </p>
                <div className="@container">
                  <div className="grid grid-cols-1 gap-3 @min-[720px]:grid-cols-2">
                    {panels.filter((p) => p.topics.length > 0 || p.area.pinned).map((p) => (
                      <AreaPanel key={p.area.id} area={p.area} topics={p.topics} onOpenTopic={setOpenTopicId} onOpen={() => setOpenAreaKey(p.area.id)} />
                    ))}
                    {(others.length > 0 || hasSin) && (
                      <AreaPanel area={null} topics={others} extra={hasSin ? sin : null} onOpenTopic={setOpenTopicId} onOpen={() => setOpenAreaKey(OTHERS_KEY)} />
                    )}
                  </div>
                </div>
                </>
                )}
              </>
            )}
          </div>
        </div>
      )}
      <AreaDialog key={editArea?.id ?? "none"} area={editArea} onClose={() => setEditAreaId(null)} onSave={(id, body) => void run(() => mapApi.updateArea(id, body))} />
    </>
  );
}
