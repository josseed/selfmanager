import { useState } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import type { AppState } from "@/api";
import { VIEWS, type View } from "@/views";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Props {
  state: AppState;
  view: View;
  setView: (v: View) => void;
  onSwitchSpace: (id: string) => void;
  openPalette: () => void;
}

export function Sidebar({ state, view, setView, onSwitchSpace, openPalette }: Props) {
  const [spacesOpen, setSpacesOpen] = useState(false);
  const space = state.spaces.find((s) => s.id === state.activeSpaceId);
  const urgent = state.queue.filter((q) => q.reasons.some((r) => r.tone === "urgent")).length;
  const work = state.monitors.reduce((n, m) => n + m.counts.work, 0);
  const active = state.agents.sessions.filter((s) => s.status === "working" || s.status === "waiting").length;
  const t3 = state.tools.t3;
  const t3Text = t3.installed ? (t3.running ? "T3 Code detectado" : "T3 Code instalado, sin abrir") : "T3 Code no detectado";
  const n = state.accounts.length;

  const counts: Record<View, { text: string; tone: "urgent" | "muted" } | null> = {
    ahora: urgent > 0 ? { text: String(urgent), tone: "urgent" } : null,
    monitores: work > 0 ? { text: `${work} ${work === 1 ? "nuevo" : "nuevos"}`, tone: "urgent" } : null,
    agentes: active > 0 ? { text: `${active} ${active === 1 ? "activo" : "activos"}`, tone: "muted" } : null,
    uso: null,
    ajustes: null,
  };

  return (
    <nav aria-label="Navegación" className="flex w-[216px] shrink-0 flex-col gap-0.5 border-r bg-sidebar px-2 pb-2 pt-2.5">
      <div className="mb-1 flex items-center">
        <button
          type="button"
          title={space?.name}
          aria-label={`Espacio ${space?.name ?? ""}. Cambiar de espacio`}
          onClick={() => setSpacesOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-[11px] font-semibold text-white" style={{ background: space?.color }}>
            {space?.letter}
          </span>
          <span className="truncate text-[13px] font-medium">Self Manager</span>
          <ChevronsUpDown className="ml-auto size-3 shrink-0 text-muted-foreground" />
        </button>
        <Dialog open={spacesOpen} onOpenChange={setSpacesOpen}>
          <DialogContent className="sm:max-w-[320px]">
            <DialogHeader><DialogTitle>Cambiar de espacio</DialogTitle></DialogHeader>
            <div className="flex flex-col gap-1">
              {state.spaces.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  autoFocus={s.id === state.activeSpaceId}
                  onClick={() => { setSpacesOpen(false); onSwitchSpace(s.id); }}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
                >
                  <span className="flex size-4 items-center justify-center rounded-[4px] text-[10px] font-semibold text-white" style={{ background: s.color }}>{s.letter}</span>
                  {s.name}
                  {s.id === state.activeSpaceId && <Check className="ml-auto size-3.5 text-muted-foreground" />}
                </button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <button
        onClick={openPalette}
        className="mb-1.5 flex h-7 items-center gap-2 rounded-md border bg-card px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Search className="size-3.5" />
        <span>Buscar o ejecutar…</span>
        <Kbd className="ml-auto">⌘K</Kbd>
      </button>

      {VIEWS.map((v, i) => {
        const on = view === v.id;
        const c = counts[v.id];
        return (
          <button
            key={v.id}
            onClick={() => setView(v.id)}
            aria-current={on ? "page" : undefined}
            className={cn(
              "group flex h-7 items-center gap-2 rounded-md px-2 text-left transition-colors",
              on ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <v.icon className={cn("size-4 shrink-0", on && "text-foreground")} />
            <span className={cn("flex-1 truncate", on && "font-medium")}>{v.label}</span>
            {c && (
              <span className={cn("text-[11px] tabular-nums group-hover:hidden", c.tone === "urgent" ? "text-urgent" : "text-muted-foreground")}>{c.text}</span>
            )}
            <Kbd className="hidden border-transparent bg-transparent px-0 group-hover:inline-flex">⌘{i + 1}</Kbd>
          </button>
        );
      })}

      <div className="mt-auto flex flex-col gap-1.5 px-1.5 pt-3 text-[11px] text-muted-foreground">
        {state.demo && (
          <span className="mb-0.5 inline-flex w-fit items-center rounded-full bg-primary/14 px-2 py-0.5 font-medium text-info">Modo demo</span>
        )}
        <Separator className="mb-1" />
        <span className="flex items-center gap-2"><Dot tone="ok" />{n} {n === 1 ? "cuenta conectada" : "cuentas conectadas"}</span>
        <span className="flex items-center gap-2"><Dot tone={t3.running ? "ok" : t3.installed ? "warn" : "off"} />{t3Text}</span>
        <span className="pl-3.5">IA: nunca responde solo</span>
      </div>
    </nav>
  );
}

function Dot({ tone }: { tone: "ok" | "warn" | "off" }) {
  return <span className={cn("size-[6px] shrink-0 rounded-full", tone === "ok" && "bg-success", tone === "warn" && "bg-urgent", tone === "off" && "bg-muted-foreground/50")} />;
}
