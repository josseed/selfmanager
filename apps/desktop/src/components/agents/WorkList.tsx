import { useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AreaView, TopicView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { OTHERS_COLOR } from "@/lib/areas";
import { openExternal } from "@/lib/open";
import { cn } from "@/lib/utils";
import { buildWorkList, type WorkItem } from "@/lib/workList";
import { SessionRow } from "./SessionRow";
import { UNSORTED_ID } from "./TopicDetail";

const optionCls = "flex w-full cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-[13px] hover:bg-accent";

/** undefined = all areas, null = "Otros" (topics without area). */
type AreaFilter = string | null | undefined;

/** "Lista" view of Agentes: what needs you, what is running, what is still open this month, and what is done. */
export function WorkList({ topics, areas, sin, onOpenTopic, onDismiss, onMove }: {
  topics: TopicView[];
  areas: AreaView[];
  sin: TopicView | null;
  onOpenTopic: (id: string) => void;
  onDismiss: (id: string, dismissed: boolean) => void;
  onMove: (id: string, topicId: string | null) => void;
}) {
  const [filter, setFilter] = useState<AreaFilter>(undefined);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [moving, setMoving] = useState<WorkItem | null>(null);

  const all = useMemo(() => buildWorkList(topics, areas, sin), [topics, areas, sin]);
  const list = useMemo(() => (filter === undefined ? all : buildWorkList(topics, areas, sin, filter)), [all, topics, areas, sin, filter]);

  // Area chips: only areas that have something in the list.
  const chips = useMemo(() => {
    const has = new Set<string | null>();
    const every = [...all.review.waiting, ...all.review.failed, ...all.review.olvidadas, ...all.working, ...all.ongoing.flatMap((g) => g.items), ...all.done];
    for (const i of every) has.add(i.area?.id ?? null);
    return { areas: areas.filter((a) => has.has(a.id)), others: has.has(null) };
  }, [all, areas]);
  useEffect(() => {
    if (filter === undefined) return;
    if (filter === null ? !chips.others : !chips.areas.some((a) => a.id === filter)) setFilter(undefined);
  }, [chips, filter]);

  const sections: { key: string; title: string; items: WorkItem[] }[] = [
    { key: "waiting", title: "Te espera", items: list.review.waiting },
    { key: "failed", title: "Falló", items: list.review.failed },
    { key: "olvidadas", title: "Olvidadas", items: list.review.olvidadas },
  ].filter((s) => s.items.length > 0);
  const reviewItems = sections.flatMap((s) => s.items);
  const ongoingItems = list.ongoing.flatMap((g) => g.items);
  const ongoingTopics = list.ongoing.length;
  // Rows in screen order, for the keyboard cursor.
  const visible = [...reviewItems, ...list.working, ...ongoingItems, ...(showDone ? list.done : [])];

  // j/k move, ↵ opens the session, e dismisses or restores it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || moving || document.querySelector("[role=dialog]")) return;
      if (visible.length === 0) return;
      const idx = visible.findIndex((i) => i.card.id === selId);
      const pick = (i: number) => {
        const id = visible[i]!.card.id;
        setSelId(id);
        document.querySelector(`[data-session-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
      };
      if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); pick(idx < 0 ? 0 : Math.min(visible.length - 1, idx + 1)); }
      else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); pick(idx < 0 ? 0 : Math.max(0, idx - 1)); }
      else if (e.key === "Enter" && idx >= 0 && el?.tagName !== "BUTTON" && el?.tagName !== "A") { e.preventDefault(); void openExternal(visible[idx]!.card.url); }
      else if (e.key === "e" && idx >= 0) {
        const a = visible[idx]!.card.analysis;
        if (a) { e.preventDefault(); onDismiss(visible[idx]!.card.id, !a.dismissed); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, selId, moving, onDismiss]);

  const row = (i: WorkItem) => (
    <SessionRow
      key={i.card.id}
      card={i.card}
      open={openId === i.card.id}
      selected={selId === i.card.id}
      onToggle={() => { setSelId(i.card.id); setOpenId(openId === i.card.id ? null : i.card.id); }}
      onDismiss={(d) => onDismiss(i.card.id, d)}
      onMove={() => setMoving(i)}
      tag={<TopicChip topic={i.topic} area={i.area} />}
      actions={<Button size="xs" variant="outline" onClick={() => onOpenTopic(i.topic.id)}>Ir al tema</Button>}
    />
  );

  const chipCls = (on: boolean) => cn(
    "flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-px text-[11px]",
    on ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
  );

  return (
    <div className="flex flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <button type="button" className={chipCls(filter === undefined)} onClick={() => setFilter(undefined)}>Todas</button>
        {chips.areas.map((a) => (
          <button key={a.id} type="button" className={chipCls(filter === a.id)} onClick={() => setFilter(a.id)}>
            <i className="size-2 rounded-[2px]" style={{ background: a.color }} />{a.name}
          </button>
        ))}
        {chips.others && (
          <button type="button" className={chipCls(filter === null)} onClick={() => setFilter(null)}>
            <i className="size-2 rounded-[2px]" style={{ background: OTHERS_COLOR }} />Otros
          </button>
        )}
        <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
          <Kbd>j</Kbd><Kbd>k</Kbd> moverse · <Kbd>↵</Kbd> abrir · <Kbd>e</Kbd> descartar
        </span>
      </div>

      <Section title="Por revisar" count={reviewItems.length} hint="lo más antiguo primero" tone="text-urgent">
        {reviewItems.length === 0 ? <Empty>Nada por revisar.</Empty> : (
          <div className="overflow-hidden rounded-lg border bg-card">
            {sections.map((s) => (
              <div key={s.key}>
                <SubHeader>{s.title} · {s.items.length}</SubHeader>
                {s.items.map(row)}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Trabajando ahora" count={list.working.length} hint="lo más reciente primero" tone="text-info">
        {list.working.length === 0 ? <Empty>Ningún agente trabajando ahora.</Empty> : (
          <div className="overflow-hidden rounded-lg border bg-card">{list.working.map(row)}</div>
        )}
      </Section>

      <Section title="En curso" count={ongoingItems.length} hint={`trabajo pendiente · ${ongoingTopics} ${ongoingTopics === 1 ? "tema" : "temas"}`}>
        {ongoingItems.length === 0 ? <Empty>Nada pendiente.</Empty> : (
          <div className="overflow-hidden rounded-lg border bg-card">
            {list.ongoing.map((g) => (
              <div key={g.topic.id}>
                <SubHeader>
                  <button type="button" onClick={() => onOpenTopic(g.topic.id)} className="cursor-pointer hover:text-foreground hover:underline">{g.topic.name}</button>
                  {" "}· {g.items.length}
                </SubHeader>
                {g.items.map(row)}
              </div>
            ))}
          </div>
        )}
      </Section>

      {list.done.length > 0 && (
        <section className="mt-4">
          <button type="button" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone} className="mb-1.5 flex cursor-pointer items-center gap-1 px-0.5 text-[11px] text-muted-foreground hover:text-foreground">
            <ChevronRight className={cn("size-3 transition-transform", showDone && "rotate-90")} />
            Terminadas · {list.done.length}
          </button>
          {showDone && <div className="overflow-hidden rounded-lg border bg-card">{list.done.map(row)}</div>}
        </section>
      )}

      <Dialog open={!!moving} onOpenChange={(o) => !o && setMoving(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Mover a…</DialogTitle>
            <DialogDescription className="truncate">{moving?.card.title ?? ""}</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {moving && (
              <>
                {topics.filter((t) => t.id !== moving.topic.id).map((t) => (
                  <button key={t.id} type="button" className={optionCls} onClick={() => { onMove(moving.card.id, t.id); setMoving(null); }}>
                    <span className="truncate">{t.name}</span>
                  </button>
                ))}
                {moving.topic.id !== UNSORTED_ID && (
                  <button type="button" className={optionCls} onClick={() => { onMove(moving.card.id, null); setMoving(null); }}>
                    <span className="text-muted-foreground">Sin tema</span>
                  </button>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Section({ title, count, hint, tone, children }: { title: string; count: number; hint: string; tone?: string; children: React.ReactNode }) {
  return (
    <section className="mt-4 first-of-type:mt-0">
      <h3 className="mb-1.5 flex items-baseline gap-2 px-0.5 text-[12px] font-semibold">
        <span className={tone}>● {title}</span>
        <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
        <span className="ml-auto text-[11px] font-normal text-muted-foreground">{hint}</span>
      </h3>
      {children}
    </section>
  );
}

function SubHeader({ children }: { children: React.ReactNode }) {
  return <div className="border-b bg-muted/40 px-2.5 py-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">{children}</div>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed px-3 py-2 text-[12px] text-muted-foreground">{children}</p>;
}

function TopicChip({ topic, area }: { topic: TopicView; area: AreaView | null }) {
  const hex = area?.color ?? OTHERS_COLOR;
  return (
    <span
      title={area ? `${area.name} · ${topic.name}` : topic.name}
      className="max-w-[160px] shrink-0 truncate rounded px-1.5 text-[10.5px]"
      style={{ background: `color-mix(in oklab, ${hex} 16%, transparent)`, color: `color-mix(in oklab, ${hex} 70%, var(--foreground))` }}
    >{topic.name}</span>
  );
}

