import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import { api, type AppState, type ConnectorInfo } from "@/api";
import { openExternal } from "@/lib/open";
import { kindMark } from "../util";
import { Mark } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import slackManifest from "../../../../docs/connectors/slack-app-manifest.json";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut } from "@/lib/submitShortcut";

export type ConnectorEntry = ConnectorInfo & { appConfigured: boolean };

const BLURB: Record<string, string> = {
  slack: "Mensajes directos, menciones y canales",
  google: "Varias cuentas de correo",
  discord: "Canales de tus servidores, responde como bot",
};

const SLACK_NEW_APP = "https://api.slack.com/apps?new_app=1&manifest_json=" + encodeURIComponent(JSON.stringify(slackManifest));
export const MANIFEST_PRETTY = JSON.stringify(slackManifest, null, 2);

function Link({ url, children }: { url: string; children: React.ReactNode }) {
  return (
    <a href={url} className="text-info underline-offset-2 hover:underline" onClick={(e) => { e.preventDefault(); void openExternal(url); }}>{children}</a>
  );
}

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-xs text-muted-foreground marker:text-muted-foreground">{children}</ol>;
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch { /* fall back */ }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  document.body.removeChild(ta);
}

function SlackGuide() {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await copyText(MANIFEST_PRETTY);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Steps>
      <li>
        <Button type="button" variant="outline" size="xs" onClick={() => void openExternal(SLACK_NEW_APP)}>Crear la app en Slack</Button>
        <span className="ml-1.5">Ya viene con los permisos necesarios.</span>
      </li>
      <li>
        <button type="button" className="text-foreground hover:underline" onClick={() => setOpen(true)}>Ver manifiesto</button>
        {" "}por si Slack te lo pide.
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="sm:max-w-[560px]">
            <DialogHeader>
              <DialogTitle>Manifiesto de Slack</DialogTitle>
              <DialogDescription>Pégalo en api.slack.com/apps → Create New App → From a manifest.</DialogDescription>
            </DialogHeader>
            <pre className="max-h-[50vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-snug text-foreground">{MANIFEST_PRETTY}</pre>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cerrar</Button>
              <Button type="button" onClick={() => void copy()}>{copied ? "Copiado" : "Copiar"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </li>
      <li>Instala la app en tu workspace.</li>
      <li>Copia el User OAuth Token (<span className="font-mono">xoxp-…</span>) en OAuth &amp; Permissions y pégalo aquí.</li>
    </Steps>
  );
}

function GoogleGuide({ configured }: { configured: boolean }) {
  if (configured) {
    return (
      <p className="text-xs text-muted-foreground">
        Se abrirá el navegador para que elijas tu cuenta de Google. Verás “Google no ha verificado esta app”: pulsa Avanzado → Ir a Self Manager.
      </p>
    );
  }
  return (
    <>
      <Steps>
        <li>Activa la <Link url="https://console.cloud.google.com/apis/library/gmail.googleapis.com">API de Gmail</Link>.</li>
        <li>Configura la <Link url="https://console.cloud.google.com/auth/branding">pantalla de consentimiento</Link> en modo Testing y añade tus cuentas como <Link url="https://console.cloud.google.com/auth/audience">usuarios de prueba</Link>.</li>
        <li>Crea un <Link url="https://console.cloud.google.com/auth/clients/create">cliente OAuth</Link> de tipo “Aplicación de escritorio” y pega sus datos aquí.</li>
      </Steps>
      <p className="text-xs text-muted-foreground">
        Al conectar verás “Google no ha verificado esta app”: pulsa Avanzado → Ir a Self Manager.
      </p>
    </>
  );
}

function DiscordGuide() {
  const [appId, setAppId] = useState("");
  const id = appId.trim();
  const invite = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(id)}&scope=bot&permissions=274877975552`;
  return (
    <>
      <Steps>
        <li>
          En <Link url="https://discord.com/developers/applications">Discord Developers</Link> crea una aplicación, ve a Bot, pulsa Reset Token y copia el token.
          Activa también Message Content Intent.
        </li>
        <li>
          Pega el Application ID para invitar el bot a tu servidor:
          <div className="mt-1.5 flex gap-1.5">
            <Input className="h-7 text-xs" placeholder="Application ID" inputMode="numeric" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} />
            <Button type="button" variant="outline" size="xs" className="h-7" disabled={!/^\d+$/.test(id)} onClick={() => void openExternal(invite)}>Abrir invitación</Button>
          </div>
        </li>
        <li>Tu ID de usuario: en Discord activa Modo desarrollador (Ajustes → Avanzado), clic derecho sobre tu nombre → Copiar ID.</li>
      </Steps>
      <p className="text-xs text-muted-foreground">Las respuestas salen a nombre del bot.</p>
    </>
  );
}

/** "Conectar cuenta": step 1 picks the service, step 2 guides and asks for the fields. Secrets are typed here, sent once and cleared. */
export function ConnectDialog({ connectors, onClose, onState }: {
  connectors: ConnectorEntry[]; onClose: () => void; onState: (s: AppState) => void;
}) {
  const [connector, setConnector] = useState<ConnectorEntry | null>(null);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[480px]">
        {connector ? (
          <ConnectStep key={connector.kind} connector={connector} onBack={() => setConnector(null)} onClose={onClose} onState={onState} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Conectar cuenta</DialogTitle>
              <DialogDescription>Elige el servicio. Se conecta al espacio activo.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              {connectors.map((c) => (
                <button
                  key={c.kind} type="button" onClick={() => setConnector(c)}
                  className="flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <Mark>{kindMark(c.kind)}</Mark>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{c.displayName}</span>
                    <span className="text-xs text-muted-foreground">{BLURB[c.kind] ?? ""}</span>
                  </span>
                </button>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Cancelar</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConnectStep({ connector, onBack, onClose, onState }: {
  connector: ConnectorEntry; onBack: () => void; onClose: () => void; onState: (s: AppState) => void;
}) {
  const fields = connector.fields.filter((f) => f.scope === "account" || !connector.appConfigured);
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = fields.every((f) => (values[f.key] ?? "").trim() !== "");
  const waiting = pending && connector.auth === "oauth";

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
    <>
      <DialogHeader>
        <button type="button" onClick={onBack} disabled={waiting} className="mb-1 flex w-fit items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
          <ChevronLeft className="size-3.5" />Volver
        </button>
        <DialogTitle>Conectar {connector.displayName}</DialogTitle>
        <DialogDescription>Los secretos van al Llavero y no se vuelven a mostrar.</DialogDescription>
      </DialogHeader>
      {waiting ? (
        <p className="text-muted-foreground">Esperando a que apruebes en el navegador…</p>
      ) : (
        <div className="flex flex-col gap-3">
          {connector.kind === "slack" && <SlackGuide />}
          {connector.kind === "google" && <GoogleGuide configured={connector.appConfigured} />}
          {connector.kind === "discord" && <DiscordGuide />}
          <form id="connect-form" autoComplete="off" onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready && !pending) void submit(); }}>
            {fields.map((f) => (
              <label key={f.key} className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span className="text-foreground">{f.label}</span>
                <Input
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
        </div>
      )}
      {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        {!waiting && (
          <Button type="submit" form="connect-form" disabled={pending || !ready}>{connector.auth === "oauth" ? "Continuar en el navegador" : "Conectar"}<Kbd className="ml-1">⌘↵</Kbd></Button>
        )}
      </DialogFooter>
    </>
  );
}
