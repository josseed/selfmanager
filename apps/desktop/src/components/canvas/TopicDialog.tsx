import { useEffect, useState } from "react";
import type { TopicView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export interface TopicEdit { name?: string; pinned?: boolean; mergeInto?: string }

/** Rename, pin and merge a topic. A Dialog (no Popper): works in the packaged WebView. */
export function TopicDialog({ topic, others, onSave, onClose }: {
  topic: TopicView | null;
  others: TopicView[];
  onSave: (topic: TopicView, edit: TopicEdit) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [pinned, setPinned] = useState(false);
  const [mergeInto, setMergeInto] = useState<string | null>(null);

  useEffect(() => {
    if (!topic) return;
    setName(topic.name);
    setPinned(topic.pinned);
    setMergeInto(null);
  }, [topic?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => {
    if (!topic) return;
    const trimmed = name.trim();
    onSave(topic, {
      name: trimmed && trimmed !== topic.name ? trimmed : undefined,
      pinned: pinned !== topic.pinned ? pinned : undefined,
      mergeInto: mergeInto ?? undefined,
    });
  };

  return (
    <Dialog open={!!topic} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => { e.preventDefault(); save(); }} className="grid gap-4">
          <DialogHeader>
            <DialogTitle className="text-sm">Editar tema</DialogTitle>
            <DialogDescription>Lo que cambies aquí no lo reordena la IA.</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1.5 text-xs font-medium">
            Nombre
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} className="size-3.5 accent-primary" />
            Fijar tema
          </label>
          {others.length > 0 && (
            <div className="grid gap-1.5">
              <span className="text-xs font-medium">Fusionar con…</span>
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {others.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setMergeInto(mergeInto === o.id ? null : o.id)}
                    className={cn(
                      "flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-1 text-left text-[13px] hover:bg-accent",
                      mergeInto === o.id && "border-primary bg-accent",
                    )}
                  >
                    <span className="truncate">{o.name}</span>
                    <span className="ml-2 text-xs text-muted-foreground tabular-nums">{o.sessions.length}</span>
                  </button>
                ))}
              </div>
              {mergeInto && <p className="text-xs text-muted-foreground">Las sesiones de este tema pasarán al elegido y este se borrará.</p>}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
            <Button type="submit" disabled={!name.trim()}>Guardar</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
