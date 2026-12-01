import { openExternal } from "@/lib/open";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AreaView, SessionCard, TopicView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { sectionSessions } from "@/lib/topics";
import { ago } from "../../util";
import { SessionRow } from "./SessionRow";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut } from "@/lib/submitShortcut";

export const UNSORTED_ID = "unsorted";

type Modal = null | "rename" | "merge" | "area" | { move: SessionCard };

const optionCls = "flex w-full cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-[13px] hover:bg-accent";

export function TopicDetail({ topic, area, areas, others, unsorted, onBack, onAnalyze, onRename, onPin, onMerge, onDismiss, onMove, onMoveArea, includeOld }: {
  topic: TopicView;
  /** Area of the topic (null = Otros / Sin tema). */
  area: AreaView | null;
  areas: AreaView[];
  /** Other real topics (merge / move targets). */
  others: TopicView[];
  unsorted?: boolean;
  onBack: () => void;
  /** Rejects with the core's message (e.g. nothing new to analyze). */
  onAnalyze: () => Promise<void>;
  /** "Todas las sesiones" is on: the analysis also takes sessions older than 30 days. */
  includeOld?: boolean;
  onRename: (name: string) => void;
  onPin: (pinned: boolean) => void;
  onMerge: (into: string) => void;
  onDismiss: (id: string, dismissed: boolean) => void;
  onMove: (id: string, topicId: string | null) => void;
  onMoveArea: (areaId: string | null) => void;
}) {
  const [modal, setModal] = useState<Modal>(null);
  const [name, setName] = useState(topic.name);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const sections = useMemo(() => sectionSessions(topic.sessions), [topic.sessions]);
  const analyzing = !!topic.analyzing;
  const queued = !analyzing && topic.queued;
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: "info" | "urgent" } | null>(null);
  const analyze = async () => {
    setStarting(true);
    setNote(null);
    try {
      await onAnalyze();
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), tone: "urgent" });
    } finally {
      setStarting(false);
    }
  };
  // Clear a stale note once the analysis actually starts or gets queued.
  useEffect(() => { if (analyzing || queued) setNote(null); }, [analyzing, queued]);

  // Esc goes back, unless a dialog is open (it closes itself first).
  useEffect(() => {
    if (modal) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onBack(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [modal, onBack]);

  const text = topic.analysisSummary || topic.summary;
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-6" style={area ? { borderTop: `2px solid ${area.color}` } : undefined}>
        <button type="button" onClick={onBack} className="cursor-pointer text-[13px] text-muted-foreground hover:text-foreground">Agentes</button>
        <ChevronRight className="size-3 text-muted-foreground" />
        {area && (
          <>
            <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground">
              <i className="size-2 rounded-full" style={{ background: area.color }} />{area.name}
            </span>
            <ChevronRight className="size-3 text-muted-foreground" />
          </>
        )}
        <h1 className="min-w-0 truncate text-[13px] font-medium">{topic.name}</h1>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {note && <span className={`max-w-[360px] truncate text-[11px] ${note.tone === "urgent" ? "text-urgent" : "text-info"}`} title={note.text}>{note.text}</span>}
          {analyzing && topic.analyzing && (
            <button type="button" onClick={() => void openExternal(topic.analyzing!.url)} className="text-[11px] text-info hover:underline">Ver en T3</button>
          )}
          <Button
            variant="outline" size="xs" disabled={analyzing || queued || starting} onClick={() => void analyze()}
            title={
              analyzing ? "Ya hay un análisis en curso para este tema."
                : queued ? "Ya hay 2 análisis corriendo en este espacio: este empieza cuando termine uno."
                : includeOld ? "Analiza las sesiones de más de 1 día de este tema, incluidas las de más de 30 días. Si no cambió nada, vuelve a analizar el tema completo (veredictos y duplicadas)."
                : "Analiza las sesiones de más de 1 día de este tema (últimos 30 días). Si no cambió nada, vuelve a analizar el tema completo (veredictos y duplicadas)."
            }
          >
            {(analyzing || starting) && <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />}
            {starting ? "Iniciando…" : analyzing ? "Analizando…" : queued ? "En cola" : includeOld ? "Analizar todas" : "Analizar ahora"}
          </Button>
          {!unsorted && (
            <>
              <Button variant="outline" size="xs" onClick={() => { setName(topic.name); setModal("rename"); }}>Renombrar</Button>
              <Button variant="outline" size="xs" onClick={() => onPin(!topic.pinned)}>{topic.pinned ? "Desfijar" : "Fijar"}</Button>
              <Button variant="outline" size="xs" disabled={others.length === 0} onClick={() => setModal("merge")}>Fusionar…</Button>
              <Button variant="outline" size="xs" onClick={() => setModal("area")}>Mover a área…</Button>
            </>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[860px] flex-col gap-1 px-6 py-5">
          <h2 className="text-base font-semibold">{topic.name}</h2>
          {text && <p className="text-muted-foreground">{text}</p>}
          <p className="text-[11px] text-muted-foreground">{topic.analyzedAt ? `Analizado ${ago(topic.analyzedAt)}` : "Sin analizar todavía"}</p>
          {sections.length === 0 && <p className="mt-4 text-muted-foreground">Este tema no tiene sesiones.</p>}
          {sections.map((s) => {
            const collapsed = s.key === "descartadas" && !showDismissed;
            return (
              <section key={s.key} className="mt-4">
                {s.key === "descartadas" ? (
                  <button type="button" onClick={() => setShowDismissed((v) => !v)} aria-expanded={!collapsed} className="mb-1.5 flex cursor-pointer items-center gap-1 px-0.5 text-[11px] text-muted-foreground hover:text-foreground">
                    <ChevronRight className={`size-3 transition-transform ${collapsed ? "" : "rotate-90"}`} />
                    {s.title} · {s.cards.length}
                  </button>
                ) : (
                  <h3 className="mb-1.5 px-0.5 text-[11px] text-muted-foreground">{s.title} · {s.cards.length}</h3>
                )}
                {!collapsed && (
                  <div className="overflow-hidden rounded-lg border bg-card">
                    {s.cards.map((c) => (
                      <SessionRow
                        key={c.id}
                        card={c}
                        open={openId === c.id}
                        onToggle={() => setOpenId(openId === c.id ? null : c.id)}
                        onDismiss={(d) => onDismiss(c.id, d)}
                        onMove={() => setModal({ move: c })}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>

      <Dialog open={modal === "rename"} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="sm:max-w-md">
          <form onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onRename(name.trim()); setModal(null); } }} className="grid gap-4">
            <DialogHeader>
              <DialogTitle className="text-sm">Renombrar tema</DialogTitle>
              <DialogDescription>El nombre que pongas no lo cambia la IA.</DialogDescription>
            </DialogHeader>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Nombre del tema" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModal(null)}>Cancelar</Button>
              <Button type="submit" disabled={!name.trim()}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={modal === "merge"} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Fusionar con…</DialogTitle>
            <DialogDescription>Las sesiones de «{topic.name}» pasarán al tema elegido y este se borrará.</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {others.map((o) => (
              <button key={o.id} type="button" className={optionCls} onClick={() => { setModal(null); onMerge(o.id); }}>
                <span className="truncate">{o.name}</span>
                <span className="ml-2 text-xs text-muted-foreground tabular-nums">{o.sessions.length}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={modal === "area"} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Mover a área…</DialogTitle>
            <DialogDescription>«{topic.name}» pasará al área elegida y la IA ya no lo moverá.</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {areas.map((a) => (
              <button key={a.id} type="button" disabled={a.id === area?.id} className={`${optionCls} disabled:cursor-default disabled:opacity-50`} onClick={() => { setModal(null); onMoveArea(a.id); }}>
                <span className="flex min-w-0 items-center gap-2"><i className="size-2 shrink-0 rounded-full" style={{ background: a.color }} /><span className="truncate">{a.name}</span></span>
              </button>
            ))}
            <button type="button" disabled={!area} className={`${optionCls} disabled:cursor-default disabled:opacity-50`} onClick={() => { setModal(null); onMoveArea(null); }}>
              <span className="text-muted-foreground">Otros</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={typeof modal === "object" && modal !== null} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Mover a…</DialogTitle>
            <DialogDescription className="truncate">{typeof modal === "object" && modal ? modal.move.title : ""}</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {typeof modal === "object" && modal && (
              <>
                {others.map((o) => (
                  <button key={o.id} type="button" className={optionCls} onClick={() => { onMove(modal.move.id, o.id); setModal(null); }}>
                    <span className="truncate">{o.name}</span>
                  </button>
                ))}
                {!unsorted && (
                  <button type="button" className={optionCls} onClick={() => { onMove(modal.move.id, null); setModal(null); }}>
                    <span className="text-muted-foreground">Sin tema</span>
                  </button>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
