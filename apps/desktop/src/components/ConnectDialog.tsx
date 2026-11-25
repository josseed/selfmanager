import { useState } from "react";
import { api, type AppState, type ConnectorInfo } from "@/api";
import { openExternal } from "@/lib/open";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";

export type ConnectorEntry = ConnectorInfo & { appConfigured: boolean };

const DOCS: Record<string, string> = {
  slack: "docs/connectors/slack-app-manifest.json",
  google: "docs/connectors/google-oauth.md",
  discord: "docs/connectors/discord-bot.md",
};
const REPO = "https://github.com/josseed/selfmanager/blob/main/";

/** "Conectar …": renders the connector's fields. Secrets are typed here, sent once and cleared. */
export function ConnectDialog({ connector, onClose, onState }: {
  connector: ConnectorEntry; onClose: () => void; onState: (s: AppState) => void;
}) {
  const fields = connector.fields.filter((f) => f.scope === "account" || !connector.appConfigured);
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const doc = DOCS[connector.kind];
  const ready = fields.every((f) => (values[f.key] ?? "").trim() !== "");

  const submit = async () => {
    setPending(true);
    setError(null);
    const body = { kind: connector.kind, fields: Object.fromEntries(fields.map((f) => [f.key, (values[f.key] ?? "").trim()])) };
    setValues({}); // never keep what was typed
    try {
      const s = await api.connectAccount(body);
      onState(s);
      onClose();
    } catch {
      setPending(false);
      setError("No se pudo conectar. Revisa los datos e inténtalo de nuevo.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Conectar {connector.displayName}</DialogTitle>
          <DialogDescription>
            Se conecta al espacio activo. Los secretos van al Llavero y no se vuelven a mostrar.
          </DialogDescription>
        </DialogHeader>
        {pending && connector.auth === "oauth" ? (
          <p className="text-muted-foreground">Esperando a que apruebes en el navegador…</p>
        ) : (
          <form id="connect-form" autoComplete="off" className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready && !pending) void submit(); }}>
            {fields.length === 0 && <p className="text-muted-foreground">Se abrirá el navegador para que apruebes el acceso.</p>}
            {fields.map((f, i) => (
              <label key={f.key} className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span className="text-foreground">{f.label}</span>
                <Input
                  autoFocus={i === 0}
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
                {f.help && <span>{f.help}</span>}
              </label>
            ))}
          </form>
        )}
        {doc && (
          <p className="text-xs text-muted-foreground">
            Guía:{" "}
            <button type="button" onClick={() => void openExternal(REPO + doc)} className="font-mono text-info hover:underline">{doc}</button>
          </p>
        )}
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          {!(pending && connector.auth === "oauth") && (
            <Button type="submit" form="connect-form" disabled={pending || !ready}>{connector.auth === "oauth" ? "Continuar en el navegador" : "Conectar"}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
