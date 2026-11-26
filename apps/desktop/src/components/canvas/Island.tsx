import { Pin } from "lucide-react";
import type { SessionCard, TopicView } from "@/api";
import { ISLAND_W } from "@/lib/canvas";
import { cn } from "@/lib/utils";
import { CardView } from "./CardView";

export const STATUS_ORDER = ["waiting", "working", "done", "failed"] as const;
const STATUS_LABEL = { waiting: "te espera", working: "trabajando", done: "terminó", failed: "falló" } as const;
// Same colors as StatusIcon.
const STATUS_DOT = { waiting: "bg-urgent", working: "bg-info", done: "bg-success", failed: "bg-muted-foreground" } as const;

export function Island({ id, name, x, y, sessions, counts, pinned, summary, unsorted, over, draggingId, onHeaderDown, onCardDown }: {
  id: string;
  name: string;
  x: number;
  y: number;
  sessions: SessionCard[];
  counts: TopicView["counts"];
  pinned?: boolean;
  summary?: string;
  /** The "Sin tema" island: dashed, not renamable. */
  unsorted?: boolean;
  /** A card is being dragged over it. */
  over?: boolean;
  draggingId: string | null;
  onHeaderDown: (e: React.PointerEvent) => void;
  onCardDown: (e: React.PointerEvent, card: SessionCard) => void;
}) {
  return (
    <div
      data-island={id}
      className={cn(
        "absolute rounded-[10px] border bg-card/90 shadow-lg shadow-black/10",
        unsorted && "border-dashed bg-card/60",
        over && "border-primary ring-2 ring-primary/35",
      )}
      style={{ left: x, top: y, width: ISLAND_W }}
    >
      <div
        onPointerDown={onHeaderDown}
        className={cn("px-[11px] pt-[9px] pb-1.5", unsorted ? "cursor-grab" : "cursor-move")}
        title={unsorted ? undefined : "Arrastra para mover · clic para editar"}
      >
        <div className="flex items-center gap-1.5 text-[13px] font-semibold">
          <span className="truncate">{name}</span>
          <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{sessions.length}</span>
          {pinned && (
            <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] font-normal text-muted-foreground">
              <Pin className="size-2.5" />fijado
            </span>
          )}
        </div>
        {summary && <div className="mt-[3px] text-[11.5px] text-muted-foreground">{summary}</div>}
        <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
          {STATUS_ORDER.filter((s) => counts[s]).map((s) => (
            <span key={s} className="flex items-center">
              <i className={cn("mr-[3px] inline-block size-1.5 rounded-full", STATUS_DOT[s])} />
              {counts[s]} {STATUS_LABEL[s]}
            </span>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1 px-1.5 pt-1 pb-[7px]">
        {sessions.length === 0 && (
          <p className="px-2 py-2 text-center text-[11px] text-muted-foreground">
            {unsorted ? "Nada por ordenar" : "Suelta una sesión aquí"}
          </p>
        )}
        {sessions.map((s) => (
          <CardView key={s.id} card={s} ghost={draggingId === s.id} onPointerDown={(e) => onCardDown(e, s)} />
        ))}
      </div>
    </div>
  );
}
