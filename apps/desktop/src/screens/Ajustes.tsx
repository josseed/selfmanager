import { useEffect, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { api, type AppState } from "../api";
import { ConnectDialog, type ConnectorEntry } from "@/components/ConnectDialog";
import { AiSelect, AiLoginHint } from "@/components/AiSelect";
import { openExternal } from "@/lib/open";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { kindLabel, kindMark } from "../util";
import { PageHeader } from "@/components/PageHeader";
import { Mark } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { SPACE_COLORS, SpaceFields, type SpaceDraft } from "@/components/SpaceForm";
import { T3Status } from "@/components/T3Status";
import { autostartEnabled, inTauri, setAutostart } from "@/lib/native";

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">{children}</div>
    </section>
  );
}

export function Ajustes({ state, onState }: { state: AppState; onState: (s: AppState) => void }) {
  const t3 = state.tools.t3;
  const space = state.spaces.find((s) => s.id === state.activeSpaceId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<AppState>) => {
    setBusy(true);
    setError(null);
    try { onState(await fn()); } catch { setError("No se pudo completar. Inténtalo de nuevo."); } finally { setBusy(false); }
  };
  const empty = (t: string) => <p className="px-3 py-2.5 text-muted-foreground">{t}</p>;
  return (
    <>
      <PageHeader title={`Ajustes${space ? ` del espacio ${space.name}` : ""}`} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-6">
          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          {space && <SpaceSection key={space.id} space={space} busy={busy} run={run} />}

          <Cuentas state={state} busy={busy} run={run} />
          <Sistema state={state} busy={busy} run={run} />
          <AiSection state={state} busy={busy} run={run} />

          <section>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <h2 className="text-[13px] font-medium">Proyectos de T3</h2>
              <span className="text-xs text-muted-foreground">Un proyecto pertenece a un solo espacio.</span>
              <Button variant="ghost" size="xs" className="ml-auto" disabled={busy} onClick={() => run(api.refreshAgents)}><RefreshCw />Actualizar</Button>
            </div>
            {state.agents.error && <p className="mb-1.5 px-1 text-xs text-urgent">{state.agents.error}</p>}
            <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
              {state.agents.projects.length === 0 && empty("Este espacio no tiene proyectos.")}
              {state.agents.projects.map((p) => (
                <div key={p.id} className="flex items-baseline gap-3 px-3 py-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{p.path}</span>
                  <Button variant="ghost" size="xs" disabled={busy} onClick={() => run(() => api.assignProject(p.id, false))}>Quitar</Button>
                </div>
              ))}
            </div>
            <h3 className="mt-3 mb-1.5 px-1 text-xs font-medium text-muted-foreground">Sin asignar</h3>
            <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
              {state.agents.unassigned.length === 0 && empty("No hay proyectos sin asignar.")}
              {state.agents.unassigned.map((p) => (
                <div key={p.id} className="flex items-baseline gap-3 px-3 py-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{p.path}</span>
                  <Button variant="outline" size="xs" disabled={busy} onClick={() => run(() => api.assignProject(p.id, true))}>Agregar</Button>
                </div>
              ))}
            </div>
          </section>

          <Section title="Herramientas" hint="Común a todos los espacios">
            <Row k="T3 Code"><T3Status t3={t3} /></Row>
            <Row k="Enviar mensajes"><span>Solo cuando tú aprietas «Enviar». Nunca responde solo.</span></Row>
          </Section>
          <div className="px-1 text-xs text-muted-foreground">Open source · MIT</div>
        </div>
      </div>
    </>
  );
}

type Run = (fn: () => Promise<AppState>) => Promise<void>;

function SpaceSection({ space, busy, run }: { space: AppState["spaces"][number]; busy: boolean; run: Run }) {
  const [draft, setDraft] = useState<SpaceDraft>({ name: space.name, letter: space.letter, color: space.color });
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<SpaceDraft>({ name: "", letter: "", color: SPACE_COLORS[1]! });
  const dirty = draft.name !== space.name || draft.letter !== space.letter || draft.color !== space.color;
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h2 className="text-[13px] font-medium">Espacio</h2>
        <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setCreating((c) => !c)}>{creating ? "Cancelar" : "Nuevo espacio"}</Button>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-3">
        {!creating ? (
          <>
            <SpaceFields value={draft} onChange={setDraft} />
            <div><Button disabled={busy || !dirty || draft.name.trim() === "" || draft.letter === ""} onClick={() => run(() => api.updateSpace(space.id, { name: draft.name.trim(), letter: draft.letter, color: draft.color }))}>Guardar</Button></div>
          </>
        ) : (
          <>
            <SpaceFields autoFocus value={fresh} onChange={setFresh} />
            <div><Button disabled={busy || fresh.name.trim() === "" || fresh.letter === ""} onClick={() => run(async () => { const s = await api.createSpace({ name: fresh.name.trim(), letter: fresh.letter, color: fresh.color }); setCreating(false); return s; })}>Crear y cambiar</Button></div>
          </>
        )}
      </div>
    </section>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <span className="w-36 shrink-0 text-muted-foreground">{k}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function Cuentas({ state, busy, run }: { state: AppState; busy: boolean; run: Run }) {
  const [connecting, setConnecting] = useState<ConnectorEntry | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const kinds = [...new Set(state.accounts.map((a) => a.kind))];
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h2 className="text-[13px] font-medium">Cuentas</h2>
        <span className="text-xs text-muted-foreground">Las usas en Ahora y en tus monitores.</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" className="ml-auto" disabled={state.connectors.length === 0}><Plus />Conectar…</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {state.connectors.map((c) => (
              <DropdownMenuItem key={c.kind} onSelect={() => setConnecting(c)}>{c.displayName}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
        {state.accounts.length === 0 && <p className="px-3 py-2.5 text-muted-foreground">No hay cuentas conectadas en este espacio.</p>}
        {kinds.map((k) => (
          <div key={k}>
            <div className="flex items-center gap-2 px-3 pt-2 text-xs font-medium text-muted-foreground"><Mark>{kindMark(k)}</Mark>{state.connectors.find((c) => c.kind === k)?.displayName ?? kindLabel(k)}</div>
            {state.accounts.filter((a) => a.kind === k).map((a) => (
              <div key={a.id} className="flex items-center gap-2.5 px-3 py-1.5 pl-[42px]">
                <span className="font-medium">{a.name}</span>
                {a.error && <span className="min-w-0 truncate text-xs text-urgent" title={a.error}>{a.error}</span>}
                <span className="ml-auto flex items-center gap-1">
                  {confirmId === a.id ? (
                    <>
                      <span className="text-xs text-muted-foreground">¿Quitar esta cuenta?</span>
                      <Button variant="outline" size="xs" disabled={busy} onClick={() => { setConfirmId(null); void run(() => api.removeAccount(a.id)); }}>Sí, quitar</Button>
                      <Button variant="ghost" size="xs" onClick={() => setConfirmId(null)}>No</Button>
                    </>
                  ) : (
                    <Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirmId(a.id)}>Quitar</Button>
                  )}
                </span>
              </div>
            ))}
            <div className="h-1.5" />
          </div>
        ))}
      </div>
      {connecting && <ConnectDialog key={connecting.kind} connector={connecting} onClose={() => setConnecting(null)} onState={(s) => { void run(async () => s); }} />}
    </section>
  );
}

function AiSection({ state, busy, run }: { state: AppState; busy: boolean; run: Run }) {
  const { ai } = state;
  const anyInstalled = ai.providers.some((p) => p.installed);
  const link = (url: string) => (
    <a href={url} className="underline underline-offset-2" onClick={(e) => { e.preventDefault(); void openExternal(url); }}>{url}</a>
  );
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">IA</h2>
        <span className="text-xs text-muted-foreground">Clasifica, resume y redacta borradores. Nunca envía.</span>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
        {!anyInstalled ? (
          <p className="px-3 py-2.5 text-muted-foreground">
            Self Manager usa tu Claude Code o Codex ya instalado (sin claves de API). Instala {link("https://claude.com/claude-code")} o {link("https://developers.openai.com/codex")} e inicia sesión.
          </p>
        ) : (
          <>
            <Row k="Este espacio">
              <AiSelect label="IA de este espacio" inherit ai={ai} value={ai.spaceChoice} disabled={busy} onChange={(c) => run(() => api.setAiChoice("space", c))} />
            </Row>
            <Row k="Por defecto en la app">
              <AiSelect label="IA por defecto en la app" ai={ai} value={ai.appDefault} disabled={busy} onChange={(c) => run(() => api.setAiChoice("app", c))} />
            </Row>
            <div className="flex flex-col gap-1 px-3 py-2 text-xs">
              {ai.ready ? <span className="text-success">Lista ✓</span> : ai.error ? <span className="text-urgent/70">{ai.error}</span> : <span className="text-muted-foreground">Sin IA elegida.</span>}
              <AiLoginHint ai={ai} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Toggle({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-primary" : "bg-input"}`}
    >
      <span className={`absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background shadow transition-transform ${on ? "translate-x-3.5" : ""}`} />
    </button>
  );
}

function Sistema({ state, busy, run }: { state: AppState; busy: boolean; run: Run }) {
  const [login, setLogin] = useState<boolean | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { void autostartEnabled().then(setLogin); }, []);
  return (
    <Section title="Avisos" hint="Común a todos los espacios; solo avisa el espacio activo.">
      <Row k="Avisos">
        <Toggle on={state.settings.notifications} label="Avisos" disabled={busy} onChange={(v) => run(() => api.setSettings({ notifications: v }))} />
        <span className="text-xs text-muted-foreground">Notificación y globo en el Dock cuando algo te espera.</span>
      </Row>
      {inTauri() && (
        <Row k="Abrir al iniciar sesión">
          <Toggle on={login === true} label="Abrir al iniciar sesión" disabled={login === null} onChange={(v) => { setErr(false); setAutostart(v).then(setLogin, () => setErr(true)); }} />
          {err && <span role="alert" className="text-xs text-urgent">No se pudo cambiar.</span>}
        </Row>
      )}
    </Section>
  );
}
