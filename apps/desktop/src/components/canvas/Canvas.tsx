import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { DEFAULT_VIEW, boundsOf, clampK, fitView, isDrag, wheelFactor, zoomAround, type View } from "@/lib/canvas";
import { cn } from "@/lib/utils";

const key = (spaceId: string) => `sm.agentes.view.${spaceId}`;

function loadView(spaceId: string): View {
  try {
    const v = JSON.parse(localStorage.getItem(key(spaceId)) ?? "null") as Partial<View> | null;
    if (v && [v.x, v.y, v.k].every((n) => typeof n === "number" && Number.isFinite(n))) {
      return { x: v.x!, y: v.y!, k: clampK(v.k!) };
    }
  } catch { /* no storage */ }
  return { ...DEFAULT_VIEW };
}

/** Pan (drag the background), wheel zoom around the cursor and zoom buttons. The view is remembered per space. */
export function Canvas({ spaceId, kRef, hint, overlay, children }: {
  spaceId: string;
  /** Fixed over the canvas (empty-state messages). */
  overlay?: React.ReactNode;
  /** Kept in sync with the current zoom so children can convert pointer deltas to world units. */
  kRef: { current: number };
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [view, setView] = useState<View>(() => loadView(spaceId));
  const [panning, setPanning] = useState(false);
  const viewRef = useRef(view);
  const vpRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const loadedFor = useRef(spaceId);

  viewRef.current = view;
  kRef.current = view.k;

  useEffect(() => {
    if (loadedFor.current === spaceId) return;
    loadedFor.current = spaceId;
    setView(loadView(spaceId));
  }, [spaceId]);

  useEffect(() => {
    if (loadedFor.current !== spaceId) return;
    try { localStorage.setItem(key(spaceId), JSON.stringify(view)); } catch { /* no storage */ }
  }, [spaceId, view]);

  // Non-passive wheel listener (React's onWheel is passive and cannot preventDefault).
  useEffect(() => {
    const el = vpRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = viewRef.current;
      setView(zoomAround(v, e.clientX - r.left, e.clientY - r.top, v.k * wheelFactor(e.deltaY)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY, view: viewRef.current };
    setPanning(true);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!isDrag(dx, dy) && viewRef.current === start.view) return;
      setView({ ...start.view, x: start.view.x + dx, y: start.view.y + dy });
    };
    const up = () => {
      setPanning(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const zoomBy = (f: number) => {
    const r = vpRef.current?.getBoundingClientRect();
    const v = viewRef.current;
    setView(zoomAround(v, (r?.width ?? 0) / 2, (r?.height ?? 0) / 2, v.k * f));
  };

  const fit = useCallback(() => {
    const vp = vpRef.current, world = worldRef.current;
    if (!vp || !world) return;
    const rects = [...world.querySelectorAll<HTMLElement>("[data-island]")].map((el) => ({
      x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight,
    }));
    setView(fitView(boundsOf(rects), vp.clientWidth, vp.clientHeight));
  }, []);

  return (
    <div
      ref={vpRef}
      onPointerDown={onPointerDown}
      className={cn("relative min-h-0 flex-1 touch-none select-none overflow-hidden", panning ? "cursor-grabbing" : "cursor-grab")}
      style={{
        backgroundImage: "radial-gradient(color-mix(in srgb, var(--foreground) 9%, transparent) 1px, transparent 1px)",
        backgroundSize: `${18 * view.k}px ${18 * view.k}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
    >
      <div
        ref={worldRef}
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
      >
        {children}
      </div>
      {overlay}
      {hint && <div className="pointer-events-none absolute bottom-2.5 left-3 text-[11px] text-muted-foreground">{hint}</div>}
      <div className="absolute right-2.5 bottom-2.5 flex gap-1" onPointerDown={(e) => e.stopPropagation()}>
        <ZoomButton title="Alejar" onClick={() => zoomBy(1 / 1.15)}><Minus className="size-3.5" /></ZoomButton>
        <ZoomButton title="Ajustar a la vista" onClick={fit}><Maximize2 className="size-3" /></ZoomButton>
        <ZoomButton title="Acercar" onClick={() => zoomBy(1.15)}><Plus className="size-3.5" /></ZoomButton>
      </div>
    </div>
  );
}

function ZoomButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="grid size-6 cursor-pointer place-items-center rounded-md border bg-card text-muted-foreground hover:text-foreground"
    >
      {children}
    </button>
  );
}
