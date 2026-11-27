import { useState } from "react";
import { api, type Account, type AppState } from "@/api";
import { openExternal } from "@/lib/open";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { MANIFEST_PRETTY, copyText } from "@/components/ConnectDialog";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut } from "@/lib/submitShortcut";

const SLACK_APPS = "https://api.slack.com/apps";

/** Status of Slack in real time, shown on the account row. */
export function LivePill({ account }: { account: Account }) {
  const live = account.live ?? "off";
  if (live === "on") return <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">En vivo</span>;
  if (live === "connecting") return <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">Conectando…</span>;
  if (live === "error") {
    return <span className="max-w-[260px] truncate rounded-full bg-urgent/10 px-2 py-0.5 text-[11px] text-urgent" title={account.liveError}>Error: {account.liveError ?? "no se pudo conectar"}</span>;
  }
  return <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">Desactivado</span>;
}

function ManifestDialog({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Manifiesto de Slack</DialogTitle>
          <DialogDescription>En api.slack.com/apps → tu app → App Manifest, pega esto y guarda.</DialogDescription>
        </DialogHeader>
        <pre className="max-h-[50vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-snug text-foreground">{MANIFEST_PRETTY}</pre>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cerrar</Button>
          <Button type="button" onClick={() => void copyText(MANIFEST_PRETTY).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>{copied ? "Copiado" : "Copiar"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Activar en vivo": guides the user to the app-level token and sends it once (never kept in state after sending). */
export function LiveDialog({ account, onClose, onState }: { account: Account; onClose: () => void; onState: (s: AppState) => void }) {
  const [token, setToken] = useState("");
  const [manifest, setManifest] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = token.trim() !== "";

  const save = async () => {
    const appToken = token.trim();
    setToken("");
    setPending(true);
    setError(null);
    try {
      onState(await api.enableLive(account.id, appToken));
      onClose();
    } catch (e) {
      setPending(false);
      setError(e instanceof Error && e.message ? e.message : "No se pudo activar. Revisa el token e inténtalo de nuevo.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Activar Slack en vivo</DialogTitle>
          <DialogDescription>Recibe menciones, grupos, @here y DMs al instante. El token va al Llavero y no se vuelve a mostrar.</DialogDescription>
        </DialogHeader>
        <ol className="flex list-decimal flex-col gap-2.5 pl-4 text-xs text-muted-foreground marker:text-muted-foreground">
          <li>
            Actualiza la app de Slack con el manifiesto nuevo (activa Socket Mode y los eventos). Si Slack te pide reinstalarla, acepta.
            <div className="mt-1.5 flex gap-1.5">
              <Button type="button" variant="outline" size="xs" onClick={() => setManifest(true)}>Ver manifiesto</Button>
              <Button type="button" variant="outline" size="xs" onClick={() => void openExternal(SLACK_APPS)}>Abrir la app en Slack</Button>
            </div>
          </li>
          <li>En <span className="text-foreground">Basic Information → App-Level Tokens</span> crea un token con el permiso <span className="font-mono text-foreground">connections:write</span>.</li>
          <li>
            Pégalo aquí (empieza con <span className="font-mono">xapp-…</span>):
            <form id="live-form" autoComplete="off" onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} className="mt-1.5" onSubmit={(e) => { e.preventDefault(); if (ready && !pending) void save(); }}>
              <Input type="password" autoComplete="off" spellCheck={false} placeholder="xapp-…" value={token} onChange={(e) => setToken(e.target.value)} />
            </form>
          </li>
        </ol>
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="live-form" disabled={pending || !ready}>{pending ? "Conectando…" : "Guardar"}<Kbd className="ml-1">⌘↵</Kbd></Button>
        </DialogFooter>
        {manifest && <ManifestDialog onClose={() => setManifest(false)} />}
      </DialogContent>
    </Dialog>
  );
}
