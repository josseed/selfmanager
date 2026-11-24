import { useState } from "react";
import { Plus } from "lucide-react";
import type { AppState, Item } from "../api";
import { ago, kindMark } from "../util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/PageHeader";
import { Mark, Tag } from "@/components/Tag";

const VERDICTS: { key: NonNullable<Item["verdict"]>; label: string; dot: string }[] = [
  { key: "work", label: "Genera trabajo", dot: "bg-urgent" },
  { key: "doubt", label: "Dudoso: revisa tú", dot: "bg-info" },
  { key: "info", label: "Solo información", dot: "bg-muted-foreground/60" },
  { key: "resolved", label: "Ya lo resolvió otro", dot: "bg-success" },
];

export function Monitores({ state }: { state: AppState }) {
  const [selId, setSelId] = useState<string | null>(null);
  const sel = state.monitors.find((m) => m.id === selId) ?? state.monitors[0];

  return (
    <>
      <PageHeader title="Monitores" meta={state.monitors.length > 0 ? state.monitors.length : undefined}>
        <Button size="sm" disabled title="Llega en la fase 2"><Plus />Nuevo monitor</Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1040px] flex-col gap-5 px-6 py-5">
          <p className="max-w-[640px] text-muted-foreground">
            Cada monitor vigila un tema en una o varias fuentes. Claude lee cada mensaje nuevo y te dice si genera trabajo para ti. No responde nada.
          </p>

          {state.monitors.length === 0 && <p className="text-muted-foreground">Todavía no hay monitores en este espacio.</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
            {state.monitors.map((m) => {
              const kinds = [...new Set(m.sources.map((s) => s.accountKind))];
              const on = sel?.id === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => setSelId(m.id)}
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
                    <Tag tone="urgent">{m.counts.work} generan trabajo</Tag>
                    <Tag tone="info">{m.counts.doubt} dudosos</Tag>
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
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sel.sources.map((s) => (
                    <span key={s.placeId} className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-card pr-2.5 pl-1.5">
                      <Mark>{kindMark(s.accountKind)}</Mark>
                      <span className="font-medium">{s.name}</span>
                      <span className="text-xs text-muted-foreground">{s.accountName}</span>
                    </span>
                  ))}
                  <Button variant="ghost" size="sm" disabled title="Llega en la fase 2" className="border border-dashed text-muted-foreground"><Plus />Agregar fuente</Button>
                </div>
              </section>

              <div className="grid items-start gap-5 lg:grid-cols-[1fr_300px]">
                <section className="flex min-w-0 flex-col gap-5">
                  {sel.messages.length === 0 && <p className="text-muted-foreground">Sin mensajes por ahora.</p>}
                  {VERDICTS.map((v) => {
                    const msgs = sel.messages.filter((m) => m.verdict === v.key);
                    if (msgs.length === 0) return null;
                    return (
                      <div key={v.key}>
                        <div className="mb-1.5 flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                          <span className={cn("size-1.5 rounded-full", v.dot)} />
                          {v.label}
                          <span className="tabular-nums">{msgs.length}</span>
                        </div>
                        <div className="overflow-hidden rounded-lg border bg-card">
                          {msgs.map((m) => (
                            <article key={m.id} className="flex flex-col gap-1 border-b px-3 py-2.5 last:border-b-0">
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{m.title}</span>
                                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{m.source} · {ago(m.waitingSince)}</span>
                              </div>
                              {m.excerpt && <div className="whitespace-pre-wrap text-foreground/80">{m.excerpt}</div>}
                            </article>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </section>
                <aside className="flex flex-col gap-2 rounded-lg border bg-card p-3">
                  <label htmlFor="rule" className="text-xs font-medium">Qué es trabajo para ti</label>
                  <Textarea id="rule" readOnly value={sel.rule} rows={12} className="resize-none bg-background/60" />
                  <span className="text-[11px] text-muted-foreground">Edición de reglas llega en la fase 2.</span>
                </aside>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
