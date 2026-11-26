import { Pin } from "lucide-react";
import type { TopicView } from "@/api";
import { ago } from "../../util";
import { cn } from "@/lib/utils";
import { dotStates, isDimmed, sizeClass } from "@/lib/areas";
import { needsAttention, newestUpdate } from "@/lib/topics";

const SIZE = { big: "flex-[1_1_46%]", mid: "flex-[1_1_30%]", small: "flex-[0_1_auto]" } as const;
const DOT = { working: "w", attention: "q", idle: "" } as const;

/** Topic card inside an area panel: size by sessions, one dot per session. Colors come from the panel's CSS vars. */
export function TopicTile({ topic, unsorted, onOpen }: { topic: TopicView; unsorted?: boolean; onOpen: () => void }) {
  const n = topic.sessions.length;
  const working = (topic.counts.working ?? 0) > 0;
  const attention = needsAttention(topic);
  const newest = newestUpdate(topic.sessions);
  const waiting = topic.counts.waiting ?? 0;
  const { olvidadas } = topic.flags;
  const dots = dotStates(topic.sessions);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={topic.analysisSummary || topic.summary || undefined}
      className={cn(
        "area-card flex min-w-0 max-w-full cursor-pointer flex-col gap-[3px] rounded-[10px] px-2.5 py-[7px] text-left",
        SIZE[sizeClass(n)],
        unsorted && "border-dashed",
        attention && "attn",
        working && "live",
        isDimmed(topic) && "opacity-55",
      )}
    >
      <span className="flex items-center gap-1.5">
        {topic.pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-label="Fijado" />}
        <span className="truncate text-xs font-semibold">{topic.name}</span>
      </span>
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
        <span className="flex gap-0.5">
          {dots.map((d, i) => <i key={i} className={cn("area-dot size-1.5 rounded-full", DOT[d])} />)}
        </span>
        <span>{n}{newest ? ` · ${ago(newest)}` : ""}</span>
        {olvidadas > 0 && <Chip>{olvidadas} {olvidadas === 1 ? "olvidada" : "olvidadas"}</Chip>}
        {waiting > 0 && <Chip>te espera</Chip>}
        {topic.analyzing && <span className="text-info" title="Analizando sesiones de este tema">analizando</span>}
        {!topic.analyzing && topic.queued && <span className="text-info" title="Empieza cuando termine uno de los análisis en curso">en cola</span>}
      </span>
    </button>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-urgent/15 px-[5px] text-[10px] text-urgent">{children}</span>;
}
