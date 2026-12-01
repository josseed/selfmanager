import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AreaView, DuplicateView, TopicView } from "@/api";
import { Button } from "@/components/ui/button";
import { OTHERS_COLOR } from "@/lib/areas";
import { plural } from "@/lib/topics";
import { AreaPanel } from "./AreaPanel";
import type { DuplicateActions } from "./Duplicates";
import { WorkList } from "./WorkList";

/** A whole area (or "Otros" when `area` is null): its topics, and the work list of all its sessions. */
export function AreaDetail({ area, topics, sin, areas, allTopics, duplicates, aiReady, dupActions, includeOld, onBack, onOpenTopic, onEditArea, onAnalyzeTopic, onDismiss, onMove }: {
  area: AreaView | null;
  /** Topics of this area. */
  topics: TopicView[];
  /** "Sin tema" pseudo-topic (only in "Otros"). */
  sin: TopicView | null;
  areas: AreaView[];
  /** Every topic of the space (move targets). */
  allTopics: TopicView[];
  duplicates: DuplicateView[];
  aiReady: boolean;
  dupActions: React.ComponentProps<typeof WorkList>["dupActions"] & DuplicateActions;
  includeOld: boolean;
  onBack: () => void;
  onOpenTopic: (id: string) => void;
  onEditArea?: () => void;
  /** Starts (or queues) the analysis of one topic; throws with the reason when it cannot. */
  onAnalyzeTopic: (id: string) => Promise<void>;
  onDismiss: (id: string, dismissed: boolean) => void;
  onMove: (id: string, topicId: string | null) => void;
}) {
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: "info" | "urgent" } | null>(null);
  const all = sin ? [...topics, sin] : topics;
  const running = all.filter((t) => t.analyzing).length;
  const queued = all.filter((t) => !t.analyzing && t.queued).length;
  const sessions = all.reduce((n, t) => n + t.sessions.length, 0);

  // Esc goes back, unless a dialog is open.
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog]")) onBack(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onBack]);

  /** Every topic of the area, one by one: the core runs 2 at a time and queues the rest. */
  const analyzeAll = async () => {
    setStarting(true);
    setNote(null);
    let ok = 0;
    const failed: string[] = [];
    for (const t of all) {
      if (t.analyzing || t.queued) { ok++; continue; }
      try {
        await onAnalyzeTopic(t.id);
        ok++;
      } catch (e) {
        failed.push(`${t.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setStarting(false);
    if (ok === 0 && failed.length) setNote({ text: failed[0]!, tone: "urgent" });
    else setNote({ text: `${plural(ok, "tema", "temas")} en análisis${failed.length ? ` · ${failed.length} sin sesiones para analizar` : ""}`, tone: "info" });
  };

  const color = area?.color ?? OTHERS_COLOR;
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-6" style={{ borderTop: `2px solid ${color}` }}>
        <button type="button" onClick={onBack} className="cursor-pointer text-[13px] text-muted-foreground hover:text-foreground">Agentes</button>
        <ChevronRight className="size-3 text-muted-foreground" />
        <h1 className="flex min-w-0 items-center gap-1.5 truncate text-[13px] font-medium">
          <i className="size-2 shrink-0 rounded-full" style={{ background: color }} />{area?.name ?? "Otros"}
        </h1>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {note && <span className={`max-w-[360px] truncate text-[11px] ${note.tone === "urgent" ? "text-urgent" : "text-info"}`} title={note.text}>{note.text}</span>}
          {!note && (running > 0 || queued > 0) && (
            <span className="text-[11px] text-info">{running > 0 ? `analizando ${running}` : ""}{running > 0 && queued > 0 ? " · " : ""}{queued > 0 ? `${queued} en cola` : ""}</span>
          )}
          <Button
            variant="outline" size="xs" disabled={starting || all.length === 0} onClick={() => void analyzeAll()}
            title={`Analiza cada tema de esta área (lo nuevo o, si no hay nada nuevo, el tema completo) para revisar veredictos y buscar duplicadas.${includeOld ? " Incluye sesiones de más de 30 días." : ""}`}
          >
            {starting && <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />}
            {starting ? "Iniciando…" : "Analizar área"}
          </Button>
          {onEditArea && <Button variant="outline" size="xs" onClick={onEditArea}>Renombrar o fijar</Button>}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[960px] flex-col gap-4 px-6 py-5">
          <p className="text-[12px] text-muted-foreground">{plural(all.length, "tema", "temas")} · {plural(sessions, "sesión", "sesiones")}</p>
          <AreaPanel area={area} topics={topics} extra={sin} onOpenTopic={onOpenTopic} />
          <WorkList
            topics={allTopics} areas={areas} sin={sin} duplicates={duplicates} aiReady={aiReady} dupActions={dupActions}
            fixedFilter={area?.id ?? null} onOpenTopic={onOpenTopic} onDismiss={onDismiss} onMove={onMove}
          />
        </div>
      </div>
    </>
  );
}
