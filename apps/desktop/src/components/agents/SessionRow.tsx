import type { SessionCard } from "@/api";
import { StatusIcon } from "@/components/StatusIcon";
import { Button } from "@/components/ui/button";
import { openExternal } from "@/lib/open";
import { cn } from "@/lib/utils";
import { ago } from "../../util";

/** One-line session row; clicking expands it inline with the analysis detail and actions. */
export function SessionRow({ card, open, onToggle, onDismiss, onMove }: {
  card: SessionCard;
  open: boolean;
  onToggle: () => void;
  onDismiss: (dismissed: boolean) => void;
  onMove: () => void;
}) {
  const a = card.analysis;
  return (
    <div className="border-b last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex h-9 w-full cursor-pointer items-center gap-2.5 px-2.5 text-left hover:bg-accent"
      >
        <StatusIcon status={card.status} />
        <span className="max-w-[42%] shrink-0 truncate font-medium">{card.title}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{a?.reason || card.summary}</span>
        <span className="shrink-0 rounded border bg-muted px-1.5 text-[10.5px] text-muted-foreground">{card.projectName}</span>
        <span className="w-[72px] shrink-0 text-right text-[11px] text-muted-foreground">{ago(card.updatedAt)}</span>
      </button>
      {open && (
        <div className={cn("grid gap-2 border-t bg-muted/40 px-3 py-2.5 pl-[34px] text-[12.5px]")}>
          {a ? (
            <>
              {a.reason && <p>{a.reason}</p>}
              {a.evidence && <p className="text-muted-foreground">{a.evidence}</p>}
              {a.nextStep && <p><span className="font-medium">Siguiente paso:</span> {a.nextStep}</p>}
            </>
          ) : (
            <p className="text-muted-foreground">{card.summary || "Sin análisis todavía."}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button size="xs" onClick={() => void openExternal(card.url)}>Abrir sesión</Button>
            {a && <Button size="xs" variant="outline" onClick={() => void openExternal(a.url)}>Ver análisis</Button>}
            {a && <Button size="xs" variant="outline" onClick={() => onDismiss(!a.dismissed)}>{a.dismissed ? "Restaurar" : "Descartar"}</Button>}
            <Button size="xs" variant="outline" onClick={onMove}>Mover a…</Button>
          </div>
        </div>
      )}
    </div>
  );
}
