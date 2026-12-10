import { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";
import { fileUrl, type MessageFile } from "@/api";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Loads one image of an item's conversation through the core (it holds the token). */
function useFileUrl(itemId: string, fileId: string, thumb: boolean) {
  const [state, setState] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ url: null, error: null });
    fileUrl(itemId, fileId, thumb)
      .then((url) => { if (live) setState({ url, error: null }); })
      .catch((e) => { if (live) setState({ url: null, error: e instanceof Error ? e.message : "No se pudo cargar." }); });
    return () => { live = false; };
  }, [itemId, fileId, thumb]);
  return state;
}

/** A thumbnail; click opens it big. Without the permission it shows the name and why it cannot load. */
export function ImageThumb({ itemId, file, className }: { itemId: string; file: MessageFile; className?: string }) {
  const { url, error } = useFileUrl(itemId, file.id, true);
  const [open, setOpen] = useState(false);
  if (error) {
    return (
      <span className={cn("inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] text-muted-foreground", className)} title={error}>
        <ImageOff className="size-3.5 shrink-0" />
        <span className="truncate">{file.name}</span>
        <span className="hidden truncate sm:inline">· {error.startsWith("Falta el permiso") ? "falta permiso files:read" : "no se pudo cargar"}</span>
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn("overflow-hidden rounded-md border bg-muted/40", !url && "h-24 w-32 animate-pulse", className)}
        aria-label={`Ver imagen ${file.name}`}
      >
        {url && <img src={url} alt={file.name} className="max-h-40 max-w-[240px] object-contain" />}
      </button>
      {open && <ImageDialog itemId={itemId} file={file} onClose={() => setOpen(false)} />}
    </>
  );
}

function ImageDialog({ itemId, file, onClose }: { itemId: string; file: MessageFile; onClose: () => void }) {
  const { url, error } = useFileUrl(itemId, file.id, false);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-[min(1100px,92vw)]">
        <DialogTitle className="truncate text-sm">{file.name}</DialogTitle>
        <DialogDescription className="sr-only">Imagen adjunta del mensaje</DialogDescription>
        {error ? <p className="text-xs text-muted-foreground">{error}</p>
          : url ? <img src={url} alt={file.name} className="mx-auto max-h-[75vh] object-contain" />
          : <div className="h-64 animate-pulse rounded bg-muted" />}
      </DialogContent>
    </Dialog>
  );
}

/** The images of one message, under its text. */
export function MessageImages({ itemId, files }: { itemId: string; files?: MessageFile[] }) {
  if (!files?.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {files.map((f) => <ImageThumb key={f.id} itemId={itemId} file={f} />)}
    </div>
  );
}
