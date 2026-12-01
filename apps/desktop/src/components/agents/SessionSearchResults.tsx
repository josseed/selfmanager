import { Sparkles } from "lucide-react";
import type { SessionHit, SessionSearchRes } from "@/api";
import { StatusIcon } from "@/components/StatusIcon";
import { Button } from "@/components/ui/button";
import { highlight, STATUS_CHIPS, STATUS_LABEL, type StatusFilter } from "@/lib/sessionSearch";
import { plural } from "@/lib/topics";
import { cn } from "@/lib/utils";
import { openExternal } from "@/lib/open";
import { ago } from "../../util";

export function Highlighted({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlight(text, q).map((s, i) =>
        s.match ? <mark key={i} className="rounded-[3px] bg-info/20 px-px text-foreground">{s.text}</mark> : <span key={i}>{s.text}</span>)}
    </>
  );
}

export type AiState = { phase: "idle" } | { phase: "loading" } | { phase: "done" } | { phase: "error"; message: string };

export function SessionSearchResults({ q, res, status, onStatus, selected, onSelect, ai, aiReady, onAi }: {
  q: string;
  res: SessionSearchRes | null;
  status: StatusFilter;
  onStatus: (s: StatusFilter) => void;
  selected: number;
  onSelect: (i: number) => void;
  ai: AiState;
  aiReady: boolean;
  onAi: () => void;
}) {
  const hits = res?.hits ?? [];
  const idx = res?.index;
  return (
    <div className="flex flex-col gap-4 px-6 py-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-[11px] text-muted-foreground">
          {plural(hits.length, "sesión", "sesiones")}{ai.phase === "done" ? " · elegidas por la IA" : " · ordenadas por coincidencia y actividad"}
        </span>
        <div role="radiogroup" aria-label="Estado" className="flex gap-1">
          {STATUS_CHIPS.map((c) => (
            <button
              key={c.id} type="button" role="radio" aria-checked={status === c.id} onClick={() => onStatus(c.id)}
              className={cn("cursor-pointer rounded-full border px-2.5 py-[3px] text-[11px]", status === c.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
            >{c.label}</button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {!aiReady && <span className="text-[11px] text-muted-foreground">Elige una IA en Ajustes</span>}
          {ai.phase === "error" && <span className="max-w-[280px] truncate text-[11px] text-urgent" title={ai.message}>{ai.message}</span>}
          <Button variant="outline" size="xs" disabled={!aiReady || !q.trim() || ai.phase === "loading"} onClick={onAi}>
            <Sparkles /> {ai.phase === "loading" ? "Buscando con IA…" : "Buscar con IA"}
          </Button>
        </div>
      </div>
      {idx && (idx.running || idx.indexed < idx.total) && (
        <p className="text-[11px] text-muted-foreground">Indexando contenido de sesiones: {idx.indexed} de {idx.total}</p>
      )}
      {res && hits.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground">Nada coincide. Prueba con otras palabras o «Buscar con IA».</p>
      ) : (
        <ul className="flex flex-col overflow-hidden rounded-lg border">
          {hits.map((h, i) => (
            <HitRow key={h.session.id} hit={h} q={q} active={i === selected} onHover={() => onSelect(i)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function HitRow({ hit, q, active, onHover }: { hit: SessionHit; q: string; active: boolean; onHover: () => void }) {
  const s = hit.session;
  const text = hit.snippet ?? s.summary;
  return (
    <li className="border-b last:border-b-0" ref={(el) => { if (active) el?.scrollIntoView({ block: "nearest" }); }}>
      <button
        type="button" onClick={() => void openExternal(s.url)} onMouseEnter={onHover}
        className={cn("group flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left", active && "bg-accent")}
      >
        <span className="mt-[3px]"><StatusIcon status={s.status} /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate font-medium"><Highlighted text={s.title} q={q} /></span>
          <span className="truncate text-[11.5px] text-muted-foreground">
            <Highlighted text={s.projectName} q={q} /> · {hit.topicName ? <>tema “<Highlighted text={hit.topicName} q={q} />”</> : "Sin tema"}
          </span>
          {text && <span className="line-clamp-2 text-[12px] text-muted-foreground"><Highlighted text={text} q={q} /></span>}
          {hit.reason && <span className="text-[12px] italic text-muted-foreground">Por qué: {hit.reason}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1 text-[11px] text-muted-foreground">
          <span>{STATUS_LABEL[s.status]}</span>
          <span>{ago(s.updatedAt)}</span>
          <span className={cn("font-medium text-foreground", active ? "visible" : "invisible group-hover:visible")}>Abrir en T3 ↗</span>
        </span>
      </button>
    </li>
  );
}
