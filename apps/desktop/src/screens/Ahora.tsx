import { Check, Clock, ExternalLink } from "lucide-react";
import { api, type AppState, type QueueEntry } from "../api";
import { ago } from "../util";
import { tomorrowAt9, type QueueCtl } from "@/lib/queue";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PageHeader } from "@/components/PageHeader";
import { Tag, type Tone } from "@/components/Tag";

export function Ahora({ state, ctl }: { state: AppState; ctl: QueueCtl }) {
  const { queue } = state;
  const { hero, rest } = ctl;

  if (!hero) {
    return (
      <>
        <PageHeader title="Ahora" />
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
          <div className="mb-2 flex size-9 items-center justify-center rounded-full bg-success/12 text-success"><Check className="size-4" /></div>
          <h2 className="text-[15px] font-medium">Estás al día</h2>
          <p className="text-muted-foreground">No hay nada esperándote en este espacio.</p>
        </div>
      </>
    );
  }

  const urgent = queue.filter((q) => q.reasons.some((r) => r.tone === "urgent")).length;
  const pos = queue.indexOf(hero);

  return (
    <>
      <PageHeader title="Ahora" meta={<>{pos + 1} de {queue.length} · {urgent} {urgent === 1 ? "urgente" : "urgentes"}</>}>
        <span className="hidden items-center gap-3 text-[11px] text-muted-foreground lg:flex">
          <span className="flex items-center gap-1"><Kbd>J</Kbd><Kbd>K</Kbd> mover</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> abrir</span>
        </span>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6 px-6 py-5">
          <Hero entry={hero} ctl={ctl} />
          {rest.length > 0 && (
            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">Después <span className="ml-1 tabular-nums">{rest.length}</span></h3>
              <div role="listbox" aria-label="Después" className="overflow-hidden rounded-lg border bg-card">
                {rest.map(({ q, n }) => {
                  const r = q.reasons[0];
                  const cur = ctl.cursorId === q.item.id;
                  return (
                    <button
                      key={q.item.id}
                      role="option"
                      aria-selected={cur}
                      onClick={() => ctl.select(q.item.id)}
                      ref={(el) => { if (cur) el?.scrollIntoView({ block: "nearest" }); }}
                      className={cn(
                        "flex h-9 w-full items-center gap-3 border-b px-3 text-left transition-colors last:border-b-0 hover:bg-accent",
                        cur && "bg-accent shadow-[inset_2px_0_0_var(--primary)]",
                      )}
                    >
                      <span className="w-3 text-[11px] text-muted-foreground tabular-nums">{n}</span>
                      <span className="w-[132px] shrink-0 truncate text-xs text-muted-foreground">{q.item.source}</span>
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{q.item.title}</span>
                        {q.item.excerpt && <span className="ml-2 text-muted-foreground">{q.item.excerpt}</span>}
                      </span>
                      {r && <Tag tone={r.tone === "ok" ? "ok" : r.tone === "urgent" ? "urgent" : "muted"}>{r.label}</Tag>}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

const toneOf = (t: QueueEntry["reasons"][number]["tone"]): Tone => (t === "urgent" ? "urgent" : t === "ok" ? "ok" : "info");

function T3Block({ run }: { run: NonNullable<QueueEntry["item"]["agentRun"]> }) {
  const cfg = {
    done: { label: "Respuesta de T3", dot: "bg-success", meta: `${run.projectName} · terminó ${ago(run.startedAt)}`, link: "Ver la sesión" },
    working: { label: "En T3…", dot: "bg-info", meta: `${run.projectName} · empezó ${ago(run.startedAt)}`, link: "Ver la sesión" },
    waiting: { label: "T3 te pregunta", dot: "bg-urgent", meta: run.projectName, link: "Responder en T3" },
    failed: { label: "T3 falló", dot: "bg-muted-foreground", meta: run.projectName, link: "Ver la sesión" },
  }[run.status];
  if (!cfg) return null;
  const body = run.status === "done" || run.status === "waiting" ? run.reply : null;
  return (
    <div className="rounded-md border bg-background/60 p-3">
      <div className="flex items-center gap-2 text-xs">
        <span className={cn("size-1.5 rounded-full", cfg.dot)} />
        <span className="font-medium">{cfg.label}</span>
        <span className="text-muted-foreground">{cfg.meta}</span>
        <a href={run.url} className="ml-auto inline-flex items-center gap-1 text-info hover:underline">{cfg.link}<ExternalLink className="size-3" /></a>
      </div>
      {body && <div className="mt-2 whitespace-pre-wrap text-foreground/90">{body}</div>}
    </div>
  );
}

function Hero({ entry, ctl }: { entry: QueueEntry; ctl: QueueCtl }) {
  const { item, reasons } = entry;
  const run = item.agentRun;
  const saveDraft = (value: string) => {
    if (value !== (item.draft ?? "")) void api.itemAction(item.id, { action: "draft", draft: value });
  };
  return (
    <article className="overflow-hidden rounded-lg border bg-card">
      <div className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{item.source}</span>
          <span>· {ago(item.waitingSince)}</span>
        </div>
        <h2 className="text-lg leading-snug font-semibold tracking-[-0.01em]">{item.title}</h2>
        <div className="flex flex-wrap gap-1.5">
          {reasons.map((r) => <Tag key={r.label} tone={toneOf(r.tone)}>{r.label}</Tag>)}
        </div>
        {item.excerpt && <p className="whitespace-pre-wrap text-foreground/85">{item.excerpt}</p>}
        {run && <T3Block run={run} />}

        {item.draft !== null && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reply" className="text-xs font-medium text-muted-foreground">Respuesta sugerida</label>
            <Textarea id="reply" key={item.id} defaultValue={item.draft} onBlur={(e) => saveDraft(e.target.value)} />
            <span className="text-[11px] text-muted-foreground">Borrador: nunca se envía solo</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-t bg-background/40 px-5 py-2.5">
        <Button disabled title="Llega en la fase 2">Enviar</Button>
        <Button variant="outline" disabled title="Llega en la fase 1">Enviar a T3</Button>
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu open={ctl.snoozeOpen} onOpenChange={ctl.setSnoozeOpen}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline"><Clock />Posponer <Kbd className="ml-1">P</Kbd></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={() => ctl.snooze(new Date(Date.now() + 3600_000).toISOString())}>1 hora</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => ctl.snooze(tomorrowAt9())}>Mañana 9:00</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" onClick={ctl.done}><Check className="text-success" />Hecho <Kbd className="ml-1">D</Kbd></Button>
        </div>
      </div>
    </article>
  );
}
