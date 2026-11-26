import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMap, AppState, TopicView } from "../api";
import { mapApi } from "../api";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { TopicTile } from "@/components/agents/TopicTile";
import { TopicDetail, UNSORTED_ID } from "@/components/agents/TopicDetail";
import { countsOf, plural, splitTopics } from "@/lib/topics";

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

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Sin tema" shown as a pseudo topic so tiles and detail share one component. */
function unsortedTopic(map: AgentMap): TopicView {
  const s = map.unsorted;
  const forgotten = s.filter((c) => c.analysis?.verdict === "olvidada" && !c.analysis.dismissed).length;
  const needless = s.filter((c) => c.analysis?.verdict === "innecesaria" && !c.analysis.dismissed).length;
  return {
    id: UNSORTED_ID, name: "Sin tema", summary: "Más antiguas de 30 días o aún sin leer.", pinned: false, x: 0, y: 0,
    sessions: s, counts: countsOf(s), analysisSummary: null, analyzedAt: null,
    flags: { olvidadas: forgotten, innecesarias: needless },
    analyzing: map.unsortedAnalysis?.analyzing ?? null, queued: map.unsortedAnalysis?.queued ?? false,
  };
}

export function Agentes({ state }: { state: AppState }) {
  const spaceId = state.activeSpaceId;
  const [map, setMap] = useState<AgentMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openTopicId, setOpenTopicId] = useState<string | null>(null);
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
    void load();
  }, [spaceId, load]);

  // Poll: fast while ordering or analysis runs, slow otherwise.
  const busy = !!map && (map.progress.phase !== "idle" || map.analysis.running > 0);
  useEffect(() => {
    const t = setInterval(() => void load(), busy ? POLL_BUSY_MS : POLL_IDLE_MS);
    return () => clearInterval(t);
  }, [busy, load]);

  const topics = map?.topics ?? [];
  const { active, quiet } = useMemo(() => splitTopics(topics), [topics]);
  const sin = useMemo(() => (map ? unsortedTopic(map) : null), [map]);

  const openTopic = openTopicId === UNSORTED_ID ? sin : topics.find((t) => t.id === openTopicId) ?? null;
  // If the open topic disappears (merged, reordered), go back to the overview.
  useEffect(() => {
    if (map && openTopicId && !openTopic) setOpenTopicId(null);
  }, [map, openTopicId, openTopic]);

  const noProjects = state.agents.projects.length === 0;
  const label = map ? progressLabel(map.progress, map.analysis.running) : null;
  const shownError = map?.progress.error ?? map?.analysis.error ?? error;
  const sessionCount = topics.reduce((n, t) => n + t.sessions.length, 0) + (map?.unsorted.length ?? 0);

  if (openTopic && map) {
    return (
      <TopicDetail
        key={openTopic.id}
        topic={openTopic}
        unsorted={openTopic.id === UNSORTED_ID}
        others={topics.filter((t) => t.id !== openTopic.id)}
        onBack={() => setOpenTopicId(null)}
        onAnalyze={() => mapApi.analyzeTopic(openTopic.id).then((res) => { setMap(res); setError(null); })}
        onRename={(name) => void run(() => mapApi.updateTopic(openTopic.id, { name }))}
        onPin={(pinned) => void run(() => mapApi.updateTopic(openTopic.id, { pinned }))}
        onMerge={(into) => { setOpenTopicId(into); void run(() => mapApi.mergeTopics(openTopic.id, into)); }}
        onDismiss={(id, dismissed) => void run(() => mapApi.dismissSession(id, dismissed))}
        onMove={(id, topicId) => void run(() => mapApi.moveSession(id, topicId))}
      />
    );
  }

  return (
    <>
      <PageHeader title="Agentes" meta={map ? `${plural(topics.length, "tema", "temas")} · ${plural(sessionCount, "sesión", "sesiones")}` : undefined}>
        {label && (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />
            {label}
          </span>
        )}
        {shownError && <span className="max-w-[320px] truncate text-[11px] text-urgent" title={shownError}>{shownError}</span>}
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
            {active.length > 0 && <Grid title="Activos" topics={active} onOpen={setOpenTopicId} />}
            {(quiet.length > 0 || (sin && sin.sessions.length > 0)) && (
              <Grid title="Tranquilos" topics={quiet} onOpen={setOpenTopicId} extra={sin && sin.sessions.length > 0 ? <TopicTile topic={sin} unsorted onOpen={() => setOpenTopicId(UNSORTED_ID)} /> : null} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Grid({ title, topics, onOpen, extra }: { title: string; topics: TopicView[]; onOpen: (id: string) => void; extra?: React.ReactNode }) {
  return (
    <section className="mb-3">
      <h2 className="mb-1.5 px-0.5 text-[11px] text-muted-foreground">{title}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
        {topics.map((t) => <TopicTile key={t.id} topic={t} onOpen={() => onOpen(t.id)} />)}
        {extra}
      </div>
    </section>
  );
}
