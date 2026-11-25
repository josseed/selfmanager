import { useState } from "react";
import { ChevronRight, MessageSquare, X } from "lucide-react";
import type { Item, ThreadRes } from "@/api";
import { MessageText } from "@/components/MessageText";
import { toPlainText } from "@/lib/slack";
import { cn } from "@/lib/utils";

const fmt = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** Collapsible "Adjunto" card: the conversation to append to the instruction. Read-only; messages can be excluded. */
export function ConversationAttachment({ item, thread, status, include, onInclude, excluded, onToggle }: {
  item: Item;
  thread: ThreadRes | null;
  status: "idle" | "loading" | "error";
  include: boolean;
  onInclude: (v: boolean) => void;
  excluded: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = thread?.messages.length ?? 0;
  const allExcluded = !!thread && count > 0 && excluded.size >= count;
  const preview = toPlainText(item.message?.text ?? item.excerpt ?? "");

  return (
    <div className={cn("rounded-md border bg-card", !include && "opacity-70")}>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={open ? "Contraer conversación" : "Expandir conversación"}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 text-[13px] font-medium">
            Conversación · {item.source}{thread ? ` · ${count - excluded.size} mensajes` : ""}
          </span>
          {!open && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{status === "loading" ? "Cargando conversación…" : preview}</span>}
        </button>
        <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={include} onChange={(e) => onInclude(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
          Incluir
        </label>
      </div>
      {open && (
        <div className="border-t">
          {status === "loading" && <p className="px-3 py-2 text-xs text-muted-foreground">Cargando conversación…</p>}
          {status === "error" && <p className="px-3 py-2 text-xs text-muted-foreground">No se pudo cargar la conversación. Se adjuntará solo el extracto.</p>}
          {thread && (
            <div className="max-h-[240px] overflow-y-auto">
              {thread.messages.map((m) => {
                const off = excluded.has(m.id);
                const focus = m.id === thread.focusId;
                return (
                  <div key={m.id} className={cn("group flex gap-2 border-b px-3 py-1.5 last:border-b-0", focus && "bg-accent/50", off && "opacity-50")}>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] text-muted-foreground">{m.author} · {fmt(m.at)}{focus && " · este mensaje"}</div>
                      <MessageText text={m.text} className={cn("text-xs", off && "line-through")} />
                    </div>
                    <button type="button" onClick={() => onToggle(m.id)} title={off ? "Incluir de nuevo" : "Excluir"}
                      className="shrink-0 self-start text-[11px] text-muted-foreground hover:text-foreground">
                      {off ? "Incluir de nuevo" : <X className="size-3.5" />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {allExcluded && <p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">Excluiste todos los mensajes: no se adjuntará la conversación.</p>}
        </div>
      )}
    </div>
  );
}
