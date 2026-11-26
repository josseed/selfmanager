import { Pin } from "lucide-react";
import type { TopicView } from "@/api";
import { ago } from "../../util";
import { cn } from "@/lib/utils";
import { liveState, needsAttention, newestUpdate } from "@/lib/topics";

const TONE = { urgent: "text-urgent", info: "text-info", muted: "" } as const;

/** Equal-size topic tile for the Agentes overview. */
export function TopicTile({ topic, unsorted, onOpen }: { topic: TopicView; unsorted?: boolean; onOpen: () => void }) {
  const c = topic.counts;
  const n = topic.sessions.length;
  const live = liveState(c);
  const newest = newestUpdate(topic.sessions);
  const bar: [string, number, string][] = [
    ["waiting", c.waiting ?? 0, "bg-urgent"],
    ["working", c.working ?? 0, "bg-info"],
    ["failed", c.failed ?? 0, "bg-destructive"],
    ["done", c.done ?? 0, "bg-success"],
  ];
  const text = topic.analysisSummary || topic.summary;
  const { olvidadas, innecesarias } = topic.flags;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex h-[116px] min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-accent",
        unsorted && "border-dashed bg-transparent",
        needsAttention(topic) && "shadow-[inset_2px_0_0_var(--urgent)]",
      )}
    >
      <span className="flex items-baseline gap-1.5">
        {topic.pinned && <Pin className="size-3 shrink-0 self-center text-muted-foreground" aria-label="Fijado" />}
        <span className="truncate font-semibold">{topic.name}</span>
        <span className="ml-auto shrink-0 text-[11px] font-normal text-muted-foreground tabular-nums">{n}</span>
      </span>
      <span className="line-clamp-2 flex-1 text-[11.5px] text-muted-foreground">{text}</span>
      <span className="flex h-1 overflow-hidden rounded-full bg-muted">
        {bar.filter(([, k]) => k > 0).map(([key, k, cls]) => <span key={key} className={cls} style={{ width: `${(k / Math.max(n, 1)) * 100}%` }} />)}
      </span>
      <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        <span className={TONE[live.tone]}>{live.label}</span>
        {olvidadas > 0 && <span className="rounded-full bg-urgent/12 px-1.5 text-urgent">{olvidadas} {olvidadas === 1 ? "olvidada" : "olvidadas"}</span>}
        {innecesarias > 0 && <span className="rounded-full bg-muted px-1.5">{innecesarias} {innecesarias === 1 ? "innecesaria" : "innecesarias"}</span>}
        {topic.analyzing && (
          <span className="flex items-center gap-1 text-info" title="Analizando sesiones de este tema">
            <span className="size-2 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />analizando
          </span>
        )}
        {!topic.analyzing && topic.queued && <span className="text-info" title="Empieza cuando termine uno de los análisis en curso">en cola</span>}
        {newest && <span className="ml-auto shrink-0">{ago(newest)}</span>}
      </span>
    </button>
  );
}
