import { useEffect, useMemo, useRef, useState } from "react";
import type { TopicView } from "@/api";
import { ago } from "../../util";
import { areaStyle, attentionCount, isDimmed, OTHERS_COLOR, type Panel } from "@/lib/areas";
import { fitLabel, layoutBubbles, OTHERS_ID, type BubbleGroupIn } from "@/lib/bubbles";
import { newestUpdate, plural } from "@/lib/topics";

interface Group { id: string; name: string; color: string; pinned: boolean; topics: TopicView[]; editable: boolean }

function topicTitle(t: TopicView): string {
  const n = t.sessions.length;
  const newest = newestUpdate(t.sessions);
  const chips: string[] = [];
  if (t.flags.olvidadas > 0) chips.push(`${t.flags.olvidadas} ${t.flags.olvidadas === 1 ? "olvidada" : "olvidadas"}`);
  if ((t.counts.waiting ?? 0) > 0) chips.push("te espera");
  if ((t.counts.failed ?? 0) > 0) chips.push("falló");
  if ((t.counts.working ?? 0) > 0) chips.push(`${t.counts.working} trabajando`);
  return `${t.name}\n${plural(n, "sesión", "sesiones")}${newest ? ` · ${ago(newest)}` : ""}${chips.length ? `\n${chips.join(" · ")}` : ""}`;
}

/** "Burbujas" view: one soft circle per area (sized by its topics' sessions) with one bubble per topic inside. */
export function BubbleMap({ panels, others, sin, onOpenTopic, onEditArea }: {
  panels: Panel[];
  others: TopicView[];
  sin: TopicView | null;
  onOpenTopic: (id: string) => void;
  onEditArea: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(Math.floor(el.clientWidth));
    const ro = new ResizeObserver((entries) => setWidth(Math.floor(entries[0].contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const groups = useMemo<Group[]>(() => {
    const list: Group[] = panels
      .filter((p) => p.topics.length > 0 || p.area.pinned)
      .map((p) => ({ id: p.area.id, name: p.area.name, color: p.area.color, pinned: p.area.pinned, topics: p.topics, editable: true }));
    const rest = sin && sin.sessions.length > 0 ? [...others, sin] : others;
    if (rest.length > 0) list.push({ id: OTHERS_ID, name: "Otros", color: OTHERS_COLOR, pinned: false, topics: rest, editable: false });
    return list;
  }, [panels, others, sin]);

  const layout = useMemo(() => {
    const input: BubbleGroupIn[] = groups.map((g) => ({
      id: g.id, label: g.name, topics: g.topics.map((t) => ({ id: t.id, sessions: t.sessions.length })),
    }));
    return layoutBubbles(input, width);
  }, [groups, width]);

  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const topicById = useMemo(() => new Map(groups.flatMap((g) => g.topics).map((t) => [t.id, t])), [groups]);

  return (
    <div ref={ref} className="w-full">
      {width > 0 && (
        <svg width={width} height={Math.ceil(layout.height) + 2} role="group" aria-label="Mapa de burbujas por área" className="block">
          {layout.groups.map((lg) => {
            const g = byId.get(lg.id)!;
            const sessionsLabel = plural(lg.sessions, "sesión", "sesiones");
            const name = fitLabel(g.name, 12.5, lg.labelW) ?? g.name.slice(0, 3);
            const labelBody = (
              <>
                <text x={lg.labelX} y={lg.labelY + 13} textAnchor="middle" className="bub-title" fontSize={12.5} fontWeight={700}>{name}</text>
                <text x={lg.labelX} y={lg.labelY + 28} textAnchor="middle" className="bub-sub" fontSize={11}>{sessionsLabel}</text>
              </>
            );
            return (
              <g key={lg.id} className="bub-area" style={areaStyle(g.color)}>
                <circle cx={lg.cx} cy={lg.cy} r={lg.r} className="bub-disc" />
                {g.editable ? (
                  <g
                    role="button" tabIndex={0} className="bub-label"
                    aria-label={`Renombrar o fijar el área ${g.name}`}
                    onClick={() => onEditArea(g.id)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onEditArea(g.id); } }}
                  >
                    <title>{`${g.name}${g.pinned ? " (fijada)" : ""}\n${sessionsLabel} · clic para renombrar o fijar`}</title>
                    <rect x={lg.labelX - lg.labelW / 2} y={lg.labelY} width={lg.labelW} height={34} fill="transparent" />
                    {labelBody}
                  </g>
                ) : (
                  <g>{labelBody}</g>
                )}
                {lg.topics.map((lt) => {
                  const t = topicById.get(lt.id)!;
                  const n = t.sessions.length;
                  const attention = attentionCount(t) > 0;
                  const working = (t.counts.working ?? 0) > 0;
                  const ring = attention ? "attn" : working ? "live" : "calm";
                  const fs = lt.r >= 44 ? 12 : lt.r >= 30 ? 11 : 10;
                  const nameFit = lt.r >= 24 ? fitLabel(t.name, fs, lt.r * 1.7) : null;
                  const countFs = nameFit ? fs - 1 : lt.r >= 22 ? 12 : 11;
                  return (
                    <g
                      key={lt.id}
                      role="button" tabIndex={0} className={`bub-topic ${ring}${isDimmed(t) ? " dim" : ""}`}
                      aria-label={`${t.name}, ${plural(n, "sesión", "sesiones")}`}
                      onClick={() => onOpenTopic(t.id)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenTopic(t.id); } }}
                    >
                      <title>{topicTitle(t)}</title>
                      {working && !attention && <circle cx={lt.cx} cy={lt.cy} r={lt.r} className="bub-pulse" />}
                      <circle cx={lt.cx} cy={lt.cy} r={lt.r} className="bub-dot" />
                      {nameFit ? (
                        <>
                          <text x={lt.cx} y={lt.cy - 1} textAnchor="middle" className="bub-name" fontSize={fs} fontWeight={600}>{nameFit}</text>
                          <text x={lt.cx} y={lt.cy + countFs + 1} textAnchor="middle" className="bub-count" fontSize={countFs}>{n}</text>
                        </>
                      ) : (
                        <text x={lt.cx} y={lt.cy + countFs * 0.36} textAnchor="middle" className="bub-name" fontSize={countFs} fontWeight={600}>{n}</text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
