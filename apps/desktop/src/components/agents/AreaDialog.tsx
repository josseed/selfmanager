import { useState } from "react";
import type { AreaView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut } from "@/lib/submitShortcut";

/** Rename / pin an area. Mount with `key={area.id}` so the form resets per area. */
export function AreaDialog({ area, onClose, onSave }: {
  area: AreaView | null;
  onClose: () => void;
  onSave: (id: string, body: { name?: string; pinned?: boolean }) => void;
}) {
  const [name, setName] = useState(area?.name ?? "");
  const [pinned, setPinned] = useState(area?.pinned ?? false);
  return (
    <Dialog open={!!area} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        {area && (
          <form
            className="grid gap-4"
            onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }}
            onSubmit={(e) => {
              e.preventDefault();
              const n = name.trim();
              if (!n) return;
              const body: { name?: string; pinned?: boolean } = {};
              if (n !== area.name) body.name = n;
              if (pinned !== area.pinned) body.pinned = pinned;
              if (Object.keys(body).length) onSave(area.id, body);
              onClose();
            }}
          >
            <DialogHeader>
              <DialogTitle className="text-sm">Área</DialogTitle>
              <DialogDescription>Un área fijada y el nombre que pongas no los cambia la IA.</DialogDescription>
            </DialogHeader>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Nombre del área" />
            <label className="flex cursor-pointer items-center gap-2 text-[13px]">
              <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
              Fijar área
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
              <Button type="submit" disabled={!name.trim()}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
