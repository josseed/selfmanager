import type { SessionCard } from "@/api";
import { StatusIcon } from "@/components/StatusIcon";
import { ago } from "@/util";
import { cn } from "@/lib/utils";

export function CardView({ card, ghost, floating, onPointerDown }: {
  card: SessionCard;
  /** The original while its floating copy is being dragged. */
  ghost?: boolean;
  /** The floating copy that follows the pointer. */
  floating?: boolean;
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      className={cn(
        "flex cursor-pointer gap-[7px] rounded-md border bg-card px-[7px] py-1.5 hover:border-foreground/20",
        ghost && "opacity-35",
        floating && "pointer-events-none shadow-xl",
      )}
    >
      <span className="mt-px"><StatusIcon status={card.status} className="size-[13px]" /></span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{card.title}</div>
        {card.summary && <div className="line-clamp-2 text-[11px] text-muted-foreground">{card.summary}</div>}
        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <span className="truncate rounded-[3px] border bg-accent px-1">{card.projectName}</span>
          <span className="shrink-0">{ago(card.updatedAt)}</span>
        </div>
      </div>
    </div>
  );
}
