import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cleanReason } from "@/lib/triage";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";

/** Dialog with an optional free-text reason (<= 300 chars), used by "No es para mí…" and "Deshacer". */
export function ReasonDialog({ open, onOpenChange, title, description, confirm, onConfirm, placeholder }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  confirm: string;
  placeholder?: string;
  onConfirm: (reason: string | undefined) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(cleanReason(text));
      setText("");
      onOpenChange(false);
    } catch { setError("No se pudo completar la acción."); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]" onKeyDown={onSubmitShortcut(() => void go(), !busy)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Textarea
          value={text}
          maxLength={300}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder ?? "Motivo (opcional)"}
          aria-label="Motivo (opcional)"
        />
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button disabled={busy} onClick={() => void go()}>{confirm}<Kbd className="ml-1">⌘↵</Kbd></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
