import { useState } from "react";
import { Check, ChevronRight, ExternalLink, LoaderCircle, MessageCircleQuestion, Pencil, Plus, TriangleAlert, Trash2 } from "lucide-react";
import { Conversation } from "@/components/Conversation";
import { SendToT3 } from "@/components/SendToT3";
import { openExternal } from "@/lib/open";
import { api, type AppState, type Item } from "../api";
import { MonitorEditor } from "@/components/MonitorEditor";
import { ago, kindMark } from "../util";
import { cn } from "@/lib/utils";
import { ReasonDialog } from "@/components/ReasonDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/PageHeader";
import { Mark, Tag } from "@/components/Tag";
import { T3Block } from "@/components/T3Block";

type Group = "te_toca" | "esperas" | "doubt" | "info" | "resuelto";

const GROUPS: { key: Group; label: string; dot: string }[] = [
  { key: "te_toca", label: "Te toca", dot: "bg-urgent" },
  { key: "esperas", label: "Esperando a otros", dot: "bg-info" },
  { key: "doubt", label: "Dudoso: revisa tú", dot: "bg-info" },
  { key: "info", label: "Solo información", dot: "bg-muted-foreground/60" },
  { key: "resuelto", label: "Ya lo resolvió otro", dot: "bg-success" },
];

/** A conversation is grouped by what the AI decided; items from before conversations use the old verdict. */
export function groupOf(m: Item): Group | null {
  const c = m.conversation;
  if (c) {
    if (c.autoClosed) return c.status === "resuelto" ? "resuelto" : "info";
    return c.status;
  }
  switch (m.verdict) {
    case "work": return "te_toca";
    case "doubt": return "doubt";
    case "info": return "info";
    case "resolved": return "resuelto";
    default: return null;
  }
}

export function Monitores({ state, onState, refresh, onOpenInAhora }: { state: AppState; onState: (s: AppState) => void; refresh: () => void; onOpenInAhora: (id: string) => void }) {
  const [selId, setSelId] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sel = state.monitors.find((m) => m.id === selId) ?? state.monitors[0];

  return (
    <>
      <PageHeader title="Monitores" meta={state.monitors.length > 0 ? state.monitors.length : undefined}>
        <Button size="sm" onClick={() => setEditing("new")}><Plus />Nuevo monitor</Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1040px] flex-col gap-5 px-6 py-5">
          <p className="max-w-[640px] text-muted-foreground">
            Cada monitor vigila un tema en una o varias fuentes. La IA lee cada mensaje nuevo y te dice si genera trabajo para ti. No responde nada.
          </p>

          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          {state.monitors.length === 0 && <p className="text-muted-foreground">Todavía no hay monitores en este espacio.</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
            {state.monitors.map((m) => {
              const kinds = [...new Set(m.sources.map((s) => s.accountKind))];
              const on = sel?.id === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => { setSelId(m.id); setConfirmDel(false); }}
                  aria-pressed={on}
                  className={cn(
                    "flex flex-col gap-2.5 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent",
                    on && "border-primary/70 bg-accent/60",
                  )}
                >
                  <span className="font-medium">{m.name}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {kinds.map((k) => <Mark key={k}>{kindMark(k)}</Mark>)}
                    <span className="ml-0.5">{m.sources.length} {m.sources.length === 1 ? "fuente" : "fuentes"}</span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <Tag tone="urgent">{m.counts.work} te toca{m.counts.work === 1 ? "" : "n"}</Tag>
                    {m.counts.waiting > 0 && <Tag tone="info">{m.counts.waiting} esperando</Tag>}
                    {m.counts.doubt > 0 && <Tag tone="info">{m.counts.doubt} dudosos</Tag>}
                  </span>
                </button>
              );
            })}
          </div>

          {sel && (
            <>
              <section>
                <div className="mb-2 flex items-baseline gap-2">
                  <h2 className="text-[13px] font-medium">Fuentes de «{sel.name}»</h2>
                  <span className="text-xs text-muted-foreground">Canales, bandejas o etiquetas de cualquier cuenta conectada</span>
                  <span className="ml-auto flex items-center gap-1">
                    {confirmDel ? (
                      <>
                        <span className="text-xs text-muted-foreground">¿Eliminar este monitor?</span>
                        <Button variant="outline" size="xs" onClick={async () => {
                          setConfirmDel(false);
                          try { onState(await api.removeMonitor(sel.id)); setSelId(null); } catch { setError("No se pudo eliminar el monitor."); }
                        }}>Sí, eliminar</Button>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmDel(false)}>No</Button>
                      </>
                    ) : (
                      <>
                        <Button variant="ghost" size="xs" onClick={() => setEditing("edit")}><Pencil />Editar</Button>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmDel(true)}><Trash2 />Eliminar</Button>
                      </>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sel.sources.map((s) => (
                    <span key={s.placeId} className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-card pr-2.5 pl-1.5">
                      <Mark>{kindMark(s.accountKind)}</Mark>
                      <span className="font-medium">{s.name}</span>
                      <span className="text-xs text-muted-foreground">{s.accountName}</span>
                    </span>
                  ))}
                  <Button variant="ghost" size="sm" onClick={() => setEditing("edit")} className="border border-dashed text-muted-foreground"><Plus />Agregar fuente</Button>
                </div>
              </section>

              <div className="grid items-start gap-5 lg:grid-cols-[1fr_300px]">
                <section className="flex min-w-0 flex-col gap-6">
                  {sel.messages.length === 0 && <p className="text-muted-foreground">Sin mensajes por ahora.</p>}
                  {GROUPS.map((v) => {
                    const msgs = sel.messages.filter((m) => groupOf(m) === v.key);
                    if (msgs.length === 0) return null;
                    return (
                      <div key={v.key}>
                        <div className="mb-2 flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                          <span className={cn("size-1.5 rounded-full", v.dot)} />
                          {v.label}
                          <span className="tabular-nums">{msgs.length}</span>
                        </div>
                        <div className="overflow-hidden rounded-lg border bg-card">
                          {msgs.map((m) => <MonitorRow key={m.id} m={m} state={state} refresh={refresh} onOpenInAhora={onOpenInAhora} />)}
                        </div>
                      </div>
                    );
                  })}
                </section>
                <aside className="flex flex-col gap-2 rounded-lg border bg-card p-3">
                  <label htmlFor="rule" className="text-xs font-medium">Qué es trabajo para ti</label>
                  <Textarea id="rule" readOnly value={sel.rule} rows={12} className="resize-none bg-background/60" />
                  <Button variant="outline" size="xs" className="self-start" onClick={() => setEditing("edit")}>Editar regla</Button>
                </aside>
              </div>
            </>
          )}
        </div>
      </div>
      {editing && (
        <MonitorEditor
          key={editing === "edit" && sel ? sel.id : "new"}
          monitor={editing === "edit" ? (sel ?? null) : null}
          state={state}
          onClose={() => setEditing(null)}
          onState={onState}
        />
      )}
    </>
  );
}

const SOURCE_LABEL: Record<string, string> = { slack: "Abrir en Slack" };

/** One monitored conversation: click to see the thread and act on it. Nothing here sends a message. */
function RunTag({ status }: { status: NonNullable<Item["agentRun"]>["status"] }) {
  switch (status) {
    case "working": return <Tag tone="info" dot={false}><LoaderCircle className="size-3 animate-spin" />T3 trabajando</Tag>;
    case "waiting": return <Tag tone="urgent" dot={false}><MessageCircleQuestion className="size-3" />T3 te pregunta</Tag>;
    case "done": return <Tag tone="ok" dot={false}><Check className="size-3" />T3 terminó</Tag>;
    case "failed": return <Tag tone="urgent" dot={false}><TriangleAlert className="size-3" />T3 falló</Tag>;
  }
}

function MonitorRow({ m, state, refresh, onOpenInAhora }: { m: Item; state: AppState; refresh: () => void; onOpenInAhora: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [t3Open, setT3Open] = useState(false);
  const [notMineOpen, setNotMineOpen] = useState(false);
  const run = m.agentRun;
  const original = m.message?.url || m.url;
  const originalLabel = SOURCE_LABEL[m.source.toLowerCase().split(/[\s·:/]/)[0] ?? ""] ?? "Abrir original";
  // Replying lives only in Ahora, which can show just the items in the pendientes queue.
  const canReply = state.queue.some((q) => q.item.id === m.id);
  const canDismiss = !!m.conversation && m.state !== "done";
  return (
    <article className={cn("flex flex-col border-b last:border-b-0", open && "bg-accent/25")}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex flex-col gap-2 px-4 py-3.5 text-left hover:bg-accent/40">
        <div className="flex w-full items-center gap-2.5">
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <span className="font-medium">{m.title}</span>
          {run && <RunTag status={run.status} />}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{m.source} · {ago(m.waitingSince)}</span>
        </div>
        {m.conversation?.why && <div className="ml-[22px] border-l-2 pl-3 text-muted-foreground">{m.conversation.why}</div>}
        {!open && m.excerpt && <div className="ml-[22px] line-clamp-2 whitespace-pre-wrap text-foreground/80">{m.excerpt}</div>}
      </button>
      {open && (
        <div className="flex flex-col gap-3.5 pr-4 pb-4 pl-[38px]">
          {run && <T3Block item={m} run={run} state={state} refresh={refresh} />}
          {m.message ? <Conversation itemId={m.id} /> : m.excerpt && <div className="whitespace-pre-wrap text-foreground/80">{m.excerpt}</div>}
          <div className="flex flex-wrap items-center gap-2">
            {!run && <Button size="xs" onClick={() => setT3Open(true)}>Enviar a T3</Button>}
            {canReply && <Button variant="outline" size="xs" onClick={() => onOpenInAhora(m.id)}>Responder</Button>}
            {original && <Button variant="ghost" size="xs" onClick={() => void openExternal(original)}>{originalLabel}<ExternalLink /></Button>}
            {canDismiss && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setNotMineOpen(true)}>No es para mí…</Button>}
          </div>
          {t3Open && <SendToT3 item={m} state={state} open={t3Open} onOpenChange={setT3Open} onSent={refresh} />}
          {canDismiss && (
            <ReasonDialog
              open={notMineOpen}
              onOpenChange={setNotMineOpen}
              title="No es para mí"
              description="La IA lo usará como ejemplo para no repetirlo."
              confirm="No es para mí"
              placeholder="Por qué no es para ti (opcional)"
              onConfirm={async (reason) => { await api.notMine(m.id, reason); refresh(); }}
            />
          )}
        </div>
      )}
    </article>
  );
}
