import { useState } from "react";
import { canActivateFollowUp } from "@selfmanager/core/src/model";
import { api, type Item } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function ActivateFollowUp({ items, refresh, batch = false }: {
  items: Item[]; refresh: () => void; batch?: boolean;
}) {
  const eligible = items.filter(canActivateFollowUp);
  const [snapshot, setSnapshot] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [autoSend, setAutoSend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!eligible.length && !snapshot.length) return null;
  const chosen = snapshot.filter(i => selected.has(i.id));
  const open = () => {
    setSnapshot(eligible);
    setSelected(new Set(batch ? [] : eligible.map(i => i.id)));
    setAutoSend(false);
    setError("");
  };
  const activate = async () => {
    setBusy(true);
    try {
      await api.activateFollowUp(chosen, autoSend);
      setSnapshot([]);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo activar el seguimiento.");
    } finally { setBusy(false); }
  };
  return (
    <>
      <Button type="button" variant="outline" size="xs" className={batch ? "" : "mt-2"} onClick={open}>
        Activar seguimiento{batch ? ` (${eligible.length})` : ""}
      </Button>
      <Dialog open={snapshot.length > 0} onOpenChange={v => { if (!v && !busy) setSnapshot([]); }}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Activar seguimiento</DialogTitle>
            <DialogDescription>T3 retomará cada sesión existente para comprobar si hay novedades. Se conservarán tus borradores.</DialogDescription>
          </DialogHeader>
          {batch && (
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" disabled={busy} checked={!!chosen.length && chosen.length === snapshot.length}
                onChange={e => setSelected(new Set(e.target.checked ? snapshot.slice(0, 100).map(i => i.id) : []))} />
              Seleccionar {snapshot.length > 100 ? "las primeras 100" : "todas"} · {chosen.length} de {snapshot.length}
            </label>
          )}
          <div className="min-h-0 divide-y overflow-y-auto rounded-md border">
            {snapshot.map(i => (
              <label key={i.id} className="flex items-start gap-2 p-3 text-sm">
                {batch && <input type="checkbox" className="mt-1" checked={selected.has(i.id)}
                  disabled={busy || (selected.size >= 100 && !selected.has(i.id))}
                  onChange={() => {
                    const next = new Set(selected);
                    if (next.has(i.id)) next.delete(i.id); else next.add(i.id);
                    setSelected(next);
                  }} />}
                <span>{i.title}<span className="block text-xs text-muted-foreground">{i.source} · {i.agentRun?.projectName}{i.draft?.trim() ? " · Con borrador" : ""}</span></span>
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={busy} checked={autoSend} onChange={e => setAutoSend(e.target.checked)} />
            Enviar automáticamente las nuevas respuestas
          </label>
          <p className="text-xs text-muted-foreground">{autoSend
            ? "Se enviarán al hilo original sin confirmación, con la identidad predeterminada. Si ya hay un borrador, la propuesta quedará para revisión."
            : "Podrás revisar cada respuesta antes de enviarla. T3 podrá programar nuevas comprobaciones."}</p>
          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setSnapshot([])}>Cancelar</Button>
            <Button disabled={busy || !chosen.length} onClick={activate}>{busy ? "Activando…" : batch ? `Activar en ${chosen.length}` : "Activar seguimiento"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
