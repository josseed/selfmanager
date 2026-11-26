import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMap, AppState, TopicView } from "../api";
import { mapApi } from "../api";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { BubbleMap } from "@/components/agents/BubbleMap";
import { AreaPanel } from "@/components/agents/AreaPanel";
import { AreaDialog } from "@/components/agents/AreaDialog";
import { TopicDetail, UNSORTED_ID } from "@/components/agents/TopicDetail";
import { countsOf, plural, recentOnly } from "@/lib/topics";
import { groupByArea } from "@/lib/areas";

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

type View = "areas" | "bubbles";
const VIEW_KEY = "selfmanager.agentes.view";
function loadView(): View {
  try { return localStorage.getItem(VIEW_KEY) === "bubbles" ? "bubbles" : "areas"; } catch { return "areas"; }
}

const RECENT_KEY = "selfmanager.agentes.recent";
function loadRecent(): boolean {
  try { return localStorage.getItem(RECENT_KEY) !== "0"; } catch { return true; }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Sin tema" shown as a pseudo topic so tiles and detail share one component. */
function unsortedTopic(map: AgentMap): TopicView {
  const s = map.unsorted;
  const forgotten = s.filter((c) => c.analysis?.verdict === "olvidada" && !c.analysis.dismissed).length;
  const needless = s.filter((c) => c.analysis?.verdict === "innecesaria" && !c.analysis.dismissed).length;
  return {
    id: UNSORTED_ID, name: "Sin tema", summary: "Más antiguas de 30 días o aún sin leer.", pinned: false, x: 0, y: 0,
    sessions: s, counts: countsOf(s), analysisSummary: null, analyzedAt: null,
    flags: { olvidadas: forgotten, innecesarias: needless }, areaId: null, pulse: 0,
    analyzing: map.unsortedAnalysis?.analyzing ?? null, queued: map.unsortedAnalysis?.queued ?? false,
  };
}

export function Agentes({ state }: { state: AppState }) {
  const spaceId = state.activeSpaceId;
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
    void load();
  }, [spaceId, load]);

  // Poll: fast while ordering or analysis runs, slow otherwise.
  const busy = !!map && (map.progress.phase !== "idle" || map.analysis.running > 0);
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
  const editArea = areas.find((a) => a.id === editAreaId) ?? null;
  const noProjects = state.agents.projects.length === 0;
  const label = map ? progressLabel(map.progress, map.analysis.running) : null;
  const shownError = map?.progress.error ?? map?.analysis.error ?? error;
  const sessionCount = topics.reduce((n, t) => n + t.sessions.length, 0) + (map?.unsorted.length ?? 0);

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
        onAnalyze={() => mapApi.analyzeTopic(openTopic.id, !recent).then((res) => { setMap(res); setError(null); })}
        onRename={(name) => void run(() => mapApi.updateTopic(openTopic.id, { name }))}
        onPin={(pinned) => void run(() => mapApi.updateTopic(openTopic.id, { pinned }))}
        onMerge={(into) => { setOpenTopicId(into); void run(() => mapApi.mergeTopics(openTopic.id, into)); }}
        onDismiss={(id, dismissed) => void run(() => mapApi.dismissSession(id, dismissed))}
        onMove={(id, topicId) => void run(() => mapApi.moveSession(id, topicId))}
        onMoveArea={(areaId) => void run(() => mapApi.moveTopicArea(openTopic.id, areaId))}
      />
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
            {([["areas", "Áreas"], ["bubbles", "Burbujas"]] as const).map(([v, text]) => (
              <button
                key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
                className={`cursor-pointer px-2 py-[3px] ${view === v ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >{text}</button>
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
      ) : !map ? null : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-1 px-6 py-5">
            {topics.length === 0 && !state.ai.ready && (
              <p className="mb-2 text-muted-foreground">Elige una IA en Ajustes para ordenar las sesiones por tema.</p>
            )}
            {(panels.length > 0 || others.length > 0 || hasSin) && (
              <>
                {view === "bubbles" ? (
                  <>
                    <p className="mb-3 text-[11px] text-muted-foreground">tamaño = sesiones · color = área · anillo naranja = necesita atención · anillo azul = trabajando</p>
                    <BubbleMap panels={panels} others={others} sin={hasSin ? sin : null} onOpenTopic={setOpenTopicId} onEditArea={setEditAreaId} />
                  </>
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
                      <AreaPanel key={p.area.id} area={p.area} topics={p.topics} onOpenTopic={setOpenTopicId} onEditArea={() => setEditAreaId(p.area.id)} />
                    ))}
                    {(others.length > 0 || hasSin) && (
                      <AreaPanel area={null} topics={others} extra={hasSin ? sin : null} onOpenTopic={setOpenTopicId} />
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
