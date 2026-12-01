import { Pin } from "lucide-react";
import type { AreaView, TopicView } from "@/api";
import { areaStyle, OTHERS_COLOR, panelStats } from "@/lib/areas";
import { plural } from "@/lib/topics";
import { TopicTile } from "./TopicTile";

/** Tinted panel of one area (or the neutral "Otros" when `area` is null). */
export function AreaPanel({ area, topics, extra, onOpenTopic, onOpen }: {
  area: AreaView | null;
  topics: TopicView[];
  /** "Sin tema" pseudo-topic, shown as a dashed card (only in "Otros"). */
  extra?: TopicView | null;
  onOpenTopic: (id: string) => void;
  /** Opens the whole area (title click). */
  onOpen?: () => void;
}) {
  const stats = panelStats(topics, extra?.sessions.length ?? 0);
  const name = area?.name ?? "Otros";
  const title = (
    <>
      {area?.pinned && <Pin className="mr-1 inline size-3 align-[-1px]" aria-label="Fijada" />}
      {name}
    </>
  );
  return (
    <section className="area-panel min-w-0" style={areaStyle(area?.color ?? OTHERS_COLOR)}>
      <div className="mx-0.5 mb-2 flex flex-wrap items-baseline gap-x-2">
        {onOpen ? (
          <button type="button" onClick={onOpen} title="Ver el área completa" className="cursor-pointer text-[12.5px] font-bold text-(--a-title) hover:underline">{title}</button>
        ) : (
          <b className="text-[12.5px] text-(--a-title)">{title}</b>
        )}
        <span className="text-[11px] text-muted-foreground">{plural(topics.length + (extra ? 1 : 0), "tema", "temas")} · {plural(stats.sessions, "sesión", "sesiones")}</span>
        <span className="ml-auto flex gap-2 text-[11px]">
          {stats.working > 0 && <span className="text-info">● {stats.working} trabajando</span>}
          {stats.review > 0 && <span className="text-urgent">{stats.review} por revisar</span>}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {topics.map((t) => <TopicTile key={t.id} topic={t} onOpen={() => onOpenTopic(t.id)} />)}
        {extra && <TopicTile topic={extra} unsorted onOpen={() => onOpenTopic(extra.id)} />}
      </div>
    </section>
  );
}
