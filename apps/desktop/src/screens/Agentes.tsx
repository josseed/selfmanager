import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentMap, AppState, SessionCard, TopicView } from "../api";
import { mapApi } from "../api";
import { openExternal } from "@/lib/open";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Canvas } from "@/components/canvas/Canvas";
import { CardView } from "@/components/canvas/CardView";
import { Island } from "@/components/canvas/Island";
import { TopicDialog, type TopicEdit } from "@/components/canvas/TopicDialog";
import { ISLAND_W, UNSORTED_ID, countsOf, isDrag, islandAt, moveCard, patchTopic, unsortedPos } from "@/lib/canvas";

const POLL_BUSY_MS = 3000;
const POLL_IDLE_MS = 30000;

function progressLabel(p: AgentMap["progress"]): string | null {
  switch (p.phase) {
    case "briefing": return "Leyendo proyectos…";
    case "reading": return p.total > 0 ? `Leyendo ${p.done} de ${p.total} sesiones…` : "Leyendo sesiones…";
    case "grouping": return "Agrupando…";
    default: return null;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Island under a screen point (ids of the data-island ancestors of everything stacked there). */
function islandUnder(x: number, y: number): string | null {
  return islandAt(document.elementsFromPoint(x, y).map((el) => el.closest<HTMLElement>("[data-island]")?.dataset.island));
}

export function Agentes({ state }: { state: AppState }) {
  const spaceId = state.activeSpaceId;
  const [map, setMap] = useState<AgentMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<TopicView | null>(null);
  const [islandDrag, setIslandDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [cardDrag, setCardDrag] = useState<{ card: SessionCard; from: string; x: number; y: number; over: string | null } | null>(null);
  const kRef = useRef(1);
  const gen = useRef(0);
  const spaceRef = useRef(spaceId);
  spaceRef.current = spaceId;

  // Each fetch or mutation takes a ticket; only the latest one applies, so a slow poll never
  // overwrites an optimistic update or a newer response.
  const run = useCallback(async (fn: () => Promise<AgentMap>, optimistic?: (m: AgentMap) => AgentMap) => {
    const my = ++gen.current;
    const sp = spaceRef.current;
    if (optimistic) setMap((m) => (m ? optimistic(m) : m));
    try {
      const res = await fn();
      if (gen.current === my && spaceRef.current === sp) { setMap(res); setError(null); }
    } catch (e) {
      if (gen.current === my && spaceRef.current === sp) {
        setError(message(e));
        if (optimistic) void mapApi.agentMap().then((m) => gen.current === my && setMap(m)).catch(() => {});
      }
    }
  }, []);

  const load = useCallback(() => run(() => mapApi.agentMap()), [run]);

  // Fetch on mount and when the space changes.
  useEffect(() => {
    setMap(null);
    setError(null);
    void load();
  }, [spaceId, load]);

  // Poll: fast while the ordering runs, slow otherwise.
  const phase = map?.progress.phase ?? "idle";
  useEffect(() => {
    const t = setInterval(() => void load(), phase === "idle" ? POLL_IDLE_MS : POLL_BUSY_MS);
    return () => clearInterval(t);
  }, [phase, load]);

  const topics = map?.topics ?? [];
  const unsorted = map?.unsorted ?? [];
  const sin = unsortedPos(topics);

  // ---- island drag (by its header) / click to edit
  const startIslandDrag = (e: React.PointerEvent, t: TopicView) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    let pos = { x: t.x, y: t.y };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && !isDrag(dx, dy)) return;
      moved = true;
      pos = { x: Math.round(t.x + dx / kRef.current), y: Math.round(t.y + dy / kRef.current) };
      setIslandDrag({ id: t.id, ...pos });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!moved) { setEditing(t); return; }
      setIslandDrag(null);
      void run(() => mapApi.updateTopic(t.id, pos), (m) => patchTopic(m, t.id, pos));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // ---- card drag between islands / click to open
  const startCardDrag = (e: React.PointerEvent, card: SessionCard, from: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && !isDrag(ev.clientX - sx, ev.clientY - sy)) return;
      moved = true;
      const over = islandUnder(ev.clientX, ev.clientY);
      setCardDrag({ card, from, x: ev.clientX, y: ev.clientY, over: over && over !== from ? over : null });
    };
    const end = (ev: PointerEvent | null) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setCardDrag(null);
      if (!ev) return;
      if (!moved) { void openExternal(card.url); return; }
      const target = islandUnder(ev.clientX, ev.clientY);
      if (!target || target === from) return;
      const topicId = target === UNSORTED_ID ? null : target;
      void run(() => mapApi.moveSession(card.id, topicId), (m) => moveCard(m, card.id, topicId));
    };
    const up = (ev: PointerEvent) => end(ev);
    const cancel = () => end(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  const saveTopic = async (t: TopicView, edit: TopicEdit) => {
    setEditing(null);
    const body = { name: edit.name, pinned: edit.pinned };
    const hasPatch = body.name !== undefined || body.pinned !== undefined;
    if (hasPatch) {
      await run(
        () => mapApi.updateTopic(t.id, body),
        (m) => patchTopic(m, t.id, { ...(body.name !== undefined && { name: body.name }), ...(body.pinned !== undefined && { pinned: body.pinned }) }),
      );
    }
    if (edit.mergeInto) await run(() => mapApi.mergeTopics(t.id, edit.mergeInto!));
  };

  const label = map ? progressLabel(map.progress) : null;
  const noProjects = state.agents.projects.length === 0;
  const dragging = cardDrag?.card.id ?? null;
  const shownError = map?.progress.error ?? null;

  return (
    <>
      <PageHeader title="Agentes" meta={state.agents.sessions.length > 0 ? state.agents.sessions.length : undefined}>
        {label && (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />
            {label}
          </span>
        )}
        {shownError && <span className="max-w-[320px] truncate text-[11px] text-urgent" title={shownError}>{shownError}</span>}
        {error && !shownError && <span className="max-w-[320px] truncate text-[11px] text-urgent" title={error}>{error}</span>}
        {!noProjects && (
          <Button variant="outline" size="xs" disabled={!map || map.progress.phase !== "idle"} onClick={() => void run(() => mapApi.reorderMap())}>
            Reordenar
          </Button>
        )}
      </PageHeader>
      {state.agents.error && <p className="px-6 pt-3 text-xs text-urgent">{state.agents.error}</p>}
      {noProjects ? (
        <p className="px-6 py-5 text-muted-foreground">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
      ) : (
        <Canvas
          spaceId={spaceId}
          kRef={kRef}
          hint="Arrastra el fondo para moverte · rueda para zoom · arrastra tarjetas entre temas"
          overlay={map && !state.ai.ready && topics.length === 0 && (
            <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[13px] text-muted-foreground">
              Elige una IA en Ajustes para ordenar las sesiones por tema
            </div>
          )}
        >
          {topics.map((t) => {
            const pos = islandDrag?.id === t.id ? islandDrag : t;
            return (
              <Island
                key={t.id}
                id={t.id}
                name={t.name}
                x={pos.x}
                y={pos.y}
                sessions={t.sessions}
                counts={t.counts}
                pinned={t.pinned}
                summary={t.summary}
                over={cardDrag?.over === t.id}
                draggingId={dragging}
                onHeaderDown={(e) => startIslandDrag(e, t)}
                onCardDown={(e, c) => startCardDrag(e, c, t.id)}
              />
            );
          })}
          {map && (
            <Island
              id={UNSORTED_ID}
              name="Sin tema"
              x={sin.x}
              y={sin.y}
              sessions={unsorted}
              counts={countsOf(unsorted)}
              summary="Más antiguas de 30 días o aún sin leer."
              unsorted
              over={cardDrag?.over === UNSORTED_ID}
              draggingId={dragging}
              onHeaderDown={() => {}}
              onCardDown={(e, c) => startCardDrag(e, c, UNSORTED_ID)}
            />
          )}
        </Canvas>
      )}
      {cardDrag && (
        <div className="pointer-events-none fixed z-[60]" style={{ left: cardDrag.x - 110, top: cardDrag.y - 18, width: ISLAND_W - 20 }}>
          <CardView card={cardDrag.card} floating />
        </div>
      )}
      <TopicDialog
        topic={editing}
        others={topics.filter((t) => t.id !== editing?.id)}
        onSave={(t, edit) => void saveTopic(t, edit)}
        onClose={() => setEditing(null)}
      />
    </>
  );
}
