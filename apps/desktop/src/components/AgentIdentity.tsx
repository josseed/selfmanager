import { useState } from "react";
import { Bot } from "lucide-react";
import { api, type Account, type AppState, type SpaceView } from "@/api";
import { openExternal } from "@/lib/open";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";
import { signatureOf } from "@selfmanager/core/src/connectors/identity";

type Run = (fn: () => Promise<AppState>) => Promise<void>;
const SLACK_APPS = "https://api.slack.com/apps";

/** Ajustes → "Identidad del agente": who replies appear from when you pick "como agente" (one per space). */
export function AgentIdentitySection({ space, busy, run }: { space: SpaceView; busy: boolean; run: Run }) {
  const cur = space.agent;
  const [name, setName] = useState(cur?.name ?? "");
  const [avatarUrl, setAvatarUrl] = useState(cur?.avatarUrl ?? "");
  const [signature, setSignature] = useState(cur?.signature ?? "");
  const [byDefault, setByDefault] = useState(cur?.byDefault ?? false);
  const avatarOk = avatarUrl.trim() === "" || /^https:\/\/\S+$/.test(avatarUrl.trim());
  // Empty name = the suggestion ("Asistente de José"), so a first save needs no typing.
  const suggested = space.ownerName ? `Asistente de ${space.ownerName}` : "Asistente";
  const finalName = name.trim() || suggested;
  const dirty = !cur || finalName !== cur.name || avatarUrl.trim() !== (cur?.avatarUrl ?? "") || signature.trim() !== (cur?.signature ?? "") || byDefault !== (cur?.byDefault ?? false);
  const canSave = !busy && dirty && avatarOk;
  const save = () => void run(() => api.updateSpace(space.id, {
    agent: { name: finalName, avatarUrl: avatarUrl.trim() || null, signature: signature.trim() || null, byDefault },
  }));
  const remove = () => void run(async () => {
    const s = await api.updateSpace(space.id, { agent: null });
    setName(""); setAvatarUrl(""); setSignature(""); setByDefault(false);
    return s;
  });
  const preview = signatureOf({ name: finalName, signature, byDefault });

  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">Identidad del agente</h2>
        <span className="text-xs text-muted-foreground">Para responder como un agente y no como tú.</span>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-3" onKeyDown={onSubmitShortcut(save, canSave)}>
        <div className="flex gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Nombre
            <Input value={name} maxLength={60} placeholder={suggested} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Avatar (URL https, opcional)
            <Input value={avatarUrl} maxLength={500} placeholder="https://…/avatar.png" aria-invalid={!avatarOk} onChange={(e) => setAvatarUrl(e.target.value)} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Nota al pie cuando sale desde tu cuenta (opcional)
          <Input value={signature} maxLength={120} placeholder="Enviado con Self Manager" onChange={(e) => setSignature(e.target.value.replace(/[\r\n]/g, " "))} />
        </label>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={byDefault} onChange={(e) => setByDefault(e.target.checked)} />
          Responder como el agente por defecto
        </label>
        <p className="text-[11px] text-muted-foreground">
          En Slack, con el bot de una app tuya (Cuentas → Bot del agente) sale con este nombre y avatar. "Borrador con IA" escribe como este asistente cuando eliges responder como agente. En DMs, grupos, canales sin el bot y en el correo sale desde tu cuenta con una nota chica al pie, como «<span className="text-foreground">{preview}</span>» (en Slack, si agregaste el bot del agente, dice «Enviado con @bot» con el enlace a tu app). La app de Slack del bot puede llamarse como quieras: el mensaje muestra este nombre. Discord ya responde como su bot.
        </p>
        <div className="flex gap-2">
          <Button disabled={!canSave} onClick={save}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button>
          {cur && <Button variant="ghost" disabled={busy} onClick={remove}>Quitar identidad</Button>}
        </div>
      </div>
    </section>
  );
}

/** Status of the Slack agent bot on the account row. */
export function AgentBotPill({ account }: { account: Account }) {
  if (!account.agentBot) return null;
  return <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" title={`Bot ${account.agentBot.name}`}><Bot className="size-3" />Bot del agente</span>;
}

/** "Bot del agente": the Bot User OAuth Token of the same Slack app, sent once to the Keychain. */
export function AgentBotDialog({ account, onClose, onState }: { account: Account; onClose: () => void; onState: (s: AppState) => void }) {
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = token.trim() !== "";
  const save = async () => {
    const botToken = token.trim();
    setToken("");
    setPending(true);
    setError(null);
    try {
      onState(await api.setAgentBot(account.id, botToken));
      onClose();
    } catch (e) {
      setPending(false);
      setError(e instanceof Error && e.message ? e.message : "No se pudo guardar. Revisa el token e inténtalo de nuevo.");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Bot del agente en Slack</DialogTitle>
          <DialogDescription>Usa el bot de una app de Slack que ya tengas en este workspace. Lo que envíes "como agente" sale con el nombre y avatar de la identidad del espacio. Solo se usa para enviar; el token va al Llavero.</DialogDescription>
        </DialogHeader>
        <ol className="flex list-decimal flex-col gap-2.5 pl-4 text-xs text-muted-foreground marker:text-muted-foreground">
          <li>
            Abre tu app y, en <span className="text-foreground">OAuth &amp; Permissions → Bot Token Scopes</span>, confirma que tenga <span className="font-mono text-foreground">chat:write</span> y <span className="font-mono text-foreground">chat:write.customize</span> (y <span className="font-mono text-foreground">chat:write.public</span> para canales públicos donde no esté). Si agregas alguno, reinstálala.
            <div className="mt-1.5"><Button type="button" variant="outline" size="xs" onClick={() => void openExternal(SLACK_APPS)}>Abrir mis apps de Slack</Button></div>
          </li>
          <li>Copia el <span className="text-foreground">Bot User OAuth Token</span> de esa misma página.</li>
          <li>
            Pégalo aquí (empieza con <span className="font-mono">xoxb-…</span>):
            <form id="agent-bot-form" autoComplete="off" className="mt-1.5" onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} onSubmit={(e) => { e.preventDefault(); if (ready && !pending) void save(); }}>
              <Input type="password" autoComplete="off" spellCheck={false} placeholder="xoxb-…" value={token} onChange={(e) => setToken(e.target.value)} />
            </form>
          </li>
          <li>Para canales privados, invita al bot al canal. En DMs y grupos un bot no puede escribir: ahí sale desde tu cuenta con la nota al pie.</li>
        </ol>
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="agent-bot-form" disabled={pending || !ready}>{pending ? "Comprobando…" : "Guardar"}<Kbd className="ml-1">⌘↵</Kbd></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
