import { Check, Clock, CornerDownLeft } from "lucide-react";
import type { AppState } from "@/api";
import { tomorrowAt9, type QueueCtl } from "@/lib/queue";
import { VIEWS, type View } from "@/views";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";

interface Props {
  open: boolean;
  setOpen: (v: boolean) => void;
  state: AppState;
  ctl: QueueCtl;
  setView: (v: View) => void;
  onSwitchSpace: (id: string) => void;
}

export function CommandPalette({ open, setOpen, state, ctl, setView, onSwitchSpace }: Props) {
  const run = (fn: () => void) => () => { setOpen(false); fn(); };
  const others = state.spaces.filter((s) => s.id !== state.activeSpaceId);
  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Paleta de comandos"
      description="Busca una acción o una vista"
      showCloseButton={false}
      className="top-[16%] max-w-[560px] translate-y-0 gap-0 rounded-xl p-0 sm:max-w-[560px]"
    >
      <CommandInput placeholder="Escribe un comando o busca…" />
      <CommandList className="max-h-[400px]">
        <CommandEmpty>Sin resultados.</CommandEmpty>
        {ctl.hero && ctl.tab === "pendientes" && (
          <CommandGroup heading="Elemento actual">
            <CommandItem onSelect={run(ctl.done)} keywords={["hecho", "completar", "listo"]}>
              <Check className="text-success!" /> Hecho <CommandShortcut><Kbd>D</Kbd></CommandShortcut>
            </CommandItem>
            <CommandItem onSelect={run(() => ctl.snooze(new Date(Date.now() + 3600_000).toISOString()))} keywords={["posponer", "snooze"]}>
              <Clock /> Posponer 1 hora <CommandShortcut><Kbd>P</Kbd></CommandShortcut>
            </CommandItem>
            <CommandItem onSelect={run(() => ctl.snooze(tomorrowAt9()))} keywords={["posponer", "snooze"]}>
              <Clock /> Posponer hasta mañana 9:00
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup heading="Ir a">
          {VIEWS.map((v, i) => (
            <CommandItem key={v.id} onSelect={run(() => setView(v.id))} keywords={["ir", "vista", v.id]}>
              <v.icon /> {v.label} <CommandShortcut><Kbd>⌘{i + 1}</Kbd></CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
        {others.length > 0 && (
          <CommandGroup heading="Cambiar de espacio">
            {others.map((s) => (
              <CommandItem key={s.id} onSelect={run(() => onSwitchSpace(s.id))} keywords={["espacio", s.name]}>
                <span className="flex size-4 items-center justify-center rounded-[4px] text-[10px] font-semibold text-white" style={{ background: s.color }}>{s.letter}</span>
                Cambiar a {s.name}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
      <div className="flex items-center gap-3 border-t px-3 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navegar</span>
        <span className="flex items-center gap-1"><Kbd><CornerDownLeft /></Kbd> ejecutar</span>
        <span className="ml-auto flex items-center gap-1"><Kbd>esc</Kbd> cerrar</span>
      </div>
    </CommandDialog>
  );
}
