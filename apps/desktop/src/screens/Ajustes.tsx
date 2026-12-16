import { useEffect, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { api, mapApi, type AgentMap, type AppState } from "../api";
import { ConnectDialog } from "@/components/ConnectDialog";
import { LiveDialog, LivePill } from "@/components/LiveDialog";
import { AgentBotDialog, AgentBotPill, AgentIdentitySection } from "@/components/AgentIdentity";
import { AiSelect, AiLoginHint } from "@/components/AiSelect";
import { openExternal } from "@/lib/open";
import { kindLabel, kindMark } from "../util";
import { PageHeader } from "@/components/PageHeader";
import { Mark } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { correctionLabel } from "@/lib/triage";
import { ago } from "../util";
import { SPACE_COLORS, SpaceFields, type SpaceDraft } from "@/components/SpaceForm";
import { cn } from "@/lib/utils";
import { chooseModel, chooseProvider, EFFORT_LABELS, RECOMMENDED, effortsOf, modelsOf, sameModel, shownEffort, type ModelChoice } from "@/lib/analysisModel";
import { T3Status } from "@/components/T3Status";
import { autostartEnabled, inTauri, setAutostart } from "@/lib/native";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";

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
          {space && <SpaceSection key={`space-${space.id}`} space={space} hours={state.followUpHours} busy={busy} run={run} />}
          {space && <AgentIdentitySection key={`agent-${space.id}`} space={space} busy={busy} run={run} />}

          {space && <AnalisisSection key={`analysis-${space.id}`} spaceId={space.id} spaceName={space.name} />}

          <Cuentas state={state} busy={busy} run={run} />
          <Sistema state={state} busy={busy} run={run} />
          <AiSection state={state} busy={busy} run={run} />
          {space && <ComoTrabajo key={`triage-${space.id}`} triage={state.triage} busy={busy} run={run} />}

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

function SpaceSection({ space, hours, busy, run }: { space: AppState["spaces"][number]; hours: number; busy: boolean; run: Run }) {
  const [draft, setDraft] = useState<SpaceDraft>({ name: space.name, letter: space.letter, color: space.color });
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<SpaceDraft>({ name: "", letter: "", color: SPACE_COLORS[1]! });
  const dirty = draft.name !== space.name || draft.letter !== space.letter || draft.color !== space.color;
  const canSave = !busy && dirty && draft.name.trim() !== "" && draft.letter !== "";
  const canCreate = !busy && fresh.name.trim() !== "" && fresh.letter !== "";
  const saveSpace = () => void run(() => api.updateSpace(space.id, { name: draft.name.trim(), letter: draft.letter, color: draft.color }));
  const createSpace = () => void run(async () => { const s = await api.createSpace({ name: fresh.name.trim(), letter: fresh.letter, color: fresh.color }); setCreating(false); return s; });
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h2 className="text-[13px] font-medium">Espacio</h2>
        <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setCreating((c) => !c)}>{creating ? "Cancelar" : "Nuevo espacio"}</Button>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-3">
        {!creating ? (
          <div className="flex flex-col gap-3" onKeyDown={onSubmitShortcut(saveSpace, canSave)}>
            <SpaceFields value={draft} onChange={setDraft} />
            <div><Button disabled={!canSave} onClick={saveSpace}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button></div>
          </div>
        ) : (
          <div className="flex flex-col gap-3" onKeyDown={onSubmitShortcut(createSpace, canCreate)}>
            <SpaceFields autoFocus value={fresh} onChange={setFresh} />
            <div><Button disabled={!canCreate} onClick={createSpace}>Crear y cambiar<Kbd className="ml-1">⌘↵</Kbd></Button></div>
          </div>
        )}
      </div>
      <FollowUpHours key={space.id} hours={hours} busy={busy} run={run} />
    </section>
  );
}

function FollowUpHours({ hours, busy, run }: { hours: number; busy: boolean; run: Run }) {
  const [value, setValue] = useState(String(hours));
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 240;
  const dirty = valid && n !== hours;
  return (
    <div className="mt-3 flex flex-col gap-1.5 rounded-lg border bg-card p-3">
      <label htmlFor="follow-up-hours" className="text-xs font-medium text-muted-foreground">Plazo para avisar sin respuesta</label>
      <div className="flex items-center gap-2">
        <Input
          id="follow-up-hours" type="number" min={1} max={240} inputMode="numeric" className="w-20"
          value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && dirty && !busy) void run(() => api.setSettings({ followUpHours: n })); }}
          aria-invalid={!valid}
        />
        <span className="text-xs text-muted-foreground">h</span>
        <Button variant="outline" disabled={busy || !dirty} onClick={() => run(() => api.setSettings({ followUpHours: n }))}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button>
      </div>
      <span className="text-[11px] text-muted-foreground">Horas hábiles (lun–vie, 9–18 h)</span>
    </div>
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
  const [connecting, setConnecting] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [liveFor, setLiveFor] = useState<string | null>(null);
  const liveAccount = state.accounts.find((a) => a.id === liveFor) ?? null;
  const [botFor, setBotFor] = useState<string | null>(null);
  const botAccount = state.accounts.find((a) => a.id === botFor) ?? null;
  const kinds = [...new Set(state.accounts.map((a) => a.kind))];
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h2 className="text-[13px] font-medium">Cuentas</h2>
        <span className="text-xs text-muted-foreground">Las usas en Ahora y en tus monitores.</span>
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => setConnecting(true)}><Plus />Conectar cuenta</Button>
        </span>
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
                {a.kind === "slack" && <LivePill account={a} />}
                {a.kind === "slack" && <AgentBotPill account={a} />}
                <span className="ml-auto flex items-center gap-1">
                  {a.kind === "slack" && (a.agentBot
                    ? <Button variant="ghost" size="xs" disabled={busy} onClick={() => void run(() => api.removeAgentBot(a.id))}>Quitar bot</Button>
                    : <Button variant="outline" size="xs" disabled={busy} onClick={() => setBotFor(a.id)}>Bot del agente</Button>)}
                  {a.kind === "slack" && (a.live === undefined || a.live === "off" || a.live === "error") && (
                    <Button variant="outline" size="xs" disabled={busy} onClick={() => setLiveFor(a.id)}>Activar en vivo</Button>
                  )}
                  {a.kind === "slack" && (a.live === "on" || a.live === "connecting" || a.live === "error") && (
                    <Button variant="ghost" size="xs" disabled={busy} onClick={() => void run(() => api.disableLive(a.id))}>Desactivar</Button>
                  )}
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
      {botAccount && <AgentBotDialog account={botAccount} onClose={() => setBotFor(null)} onState={(s) => { void run(async () => s); }} />}
      {liveAccount && <LiveDialog account={liveAccount} onClose={() => setLiveFor(null)} onState={(s) => { void run(async () => s); }} />}
      {connecting && <ConnectDialog connectors={state.connectors} onClose={() => setConnecting(false)} onState={(s) => { void run(async () => s); }} />}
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
        <span className="text-xs text-muted-foreground">Clasifica, resume y redacta borradores. El envío automático se configura en cada tarea o monitor.</span>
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

/** "Cómo trabajo": the profile the AI reads in every conversation analysis, plus what it learned from corrections. */
function ComoTrabajo({ triage, busy, run }: { triage: AppState["triage"]; busy: boolean; run: Run }) {
  const [text, setText] = useState(triage.profile);
  const [justSaved, setJustSaved] = useState(false);
  const dirty = text !== triage.profile;
  const saveProfile = () => void run(async () => { const s = await api.saveProfile(text); setJustSaved(true); return s; });
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">Cómo trabajo</h2>
        <span className="text-xs text-muted-foreground">La IA lo lee cada vez que analiza una conversación, junto con la regla de cada monitor.</span>
      </div>
      <div className="flex flex-col gap-2 rounded-lg border bg-card p-3" onKeyDown={onSubmitShortcut(saveProfile, !busy && dirty)}>
        <Textarea
          value={text}
          maxLength={6000}
          rows={12}
          className="min-h-56 font-mono text-xs"
          aria-label="Cómo trabajo"
          onChange={(e) => { setText(e.target.value); setJustSaved(false); }}
          placeholder="Ej.: Soy el tech lead. Los saludos y agradecimientos no son trabajo. Lo que pide Daniel suele ser urgente."
        />
        <div className="flex items-center gap-2">
          <Button disabled={busy || !dirty} onClick={saveProfile}>Guardar<Kbd className="ml-1">⌘↵</Kbd></Button>
          {justSaved && !dirty && <span className="text-xs text-success">Guardado</span>}
          <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{text.length} / 6000</span>
        </div>
      </div>
      <h3 className="mt-3 mb-1.5 px-1 text-xs font-medium text-muted-foreground">Lo que aprendió de tus correcciones</h3>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
        {triage.corrections.length === 0 && (
          <p className="px-3 py-2.5 text-muted-foreground">Todavía no hay correcciones. Cuando uses «No es para mí…» o «Deshacer», aparecerán aquí.</p>
        )}
        {triage.corrections.map((c) => (
          <div key={c.id} className="flex items-start gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
                <span>{ago(c.at)}</span>
                <span className="font-medium text-foreground">{correctionLabel(c.kind)}</span>
              </div>
              <div>{c.reason || <span className="text-muted-foreground">(sin motivo)</span>}</div>
              <div className="truncate text-xs text-muted-foreground">{c.sample.who} · {c.sample.title}</div>
            </div>
            <Button variant="ghost" size="xs" disabled={busy} onClick={() => void run(() => api.removeCorrection(c.id))}>Olvidar</Button>
          </div>
        ))}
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

function AnalisisSection({ spaceId, spaceName }: { spaceId: string; spaceName: string }) {
  const [view, setView] = useState<AgentMap["analysis"] | null>(null);
  const [path, setPath] = useState("");
  const [model, setModel] = useState<ModelChoice>({ provider: "claudeAgent", model: "claude-sonnet-5-5" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(t);
  }, [saved]);

  const apply = (a: AgentMap["analysis"]) => {
    setView(a);
    setPath(a.contextPath ?? a.suggestedContextPath ?? "");
    setModel(a.model);
  };
  useEffect(() => {
    let live = true;
    mapApi.agentMap().then((m) => live && apply(m.analysis), (e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [spaceId]);

  const save = async (body: Parameters<typeof mapApi.analysisSettings>[0]) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try { apply((await mapApi.analysisSettings(body)).analysis); setSaved(true); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const dirty = !!view && (path.trim() !== (view.contextPath ?? view.suggestedContextPath ?? "") || !sameModel(model, view.model));
  const providers = view?.providers ?? [];
  const levels = effortsOf(providers, model.provider, model.model);
  const effort = shownEffort(providers, model);
  const selected = providers.find((p) => p.id === model.provider);
  // The built-in instance runs with T3's default login, not one of the accounts configured in T3.
  const builtinWarning = !!selected?.builtin && providers.some((p) => !p.builtin && p.driver === selected.driver);
  const pill = (on: boolean) => `cursor-pointer px-2.5 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`;
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">Análisis de sesiones</h2>
        <span className="text-xs text-muted-foreground">Revisa qué sesiones antiguas siguen haciendo falta.</span>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0" onKeyDown={onSubmitShortcut(() => void save({ contextPath: path.trim() || null, model }), !!view && !busy && dirty)}>
        {!view ? (
          <p className="px-3 py-2.5 text-muted-foreground">{error ?? "Cargando…"}</p>
        ) : (
          <>
            <Row k="Análisis">
              <Toggle on={view.enabled} label="Analizar sesiones de más de 1 día" disabled={busy} onChange={(v) => void save({ enabled: v, contextPath: path.trim() || null, model })} />
              <span className="text-xs">Analizar sesiones de más de 1 día</span>
            </Row>
            <div className="grid gap-1.5 px-3 py-2.5">
              <label className="grid gap-1.5 text-xs font-medium">
                Carpeta de contexto
                <Input value={path} onChange={(e) => setPath(e.target.value)} className="font-mono text-xs" placeholder="/ruta/al/proyecto" />
              </label>
              <p className="text-xs text-muted-foreground">
                El proyecto {spaceName}-analisis de T3 trabaja en una carpeta propia de Self Manager que enlaza el CLAUDE.md, AGENTS.md y skills de esta carpeta. No se escribe nada en ella.
              </p>
            </div>
            <div className="grid gap-1.5 px-3 py-2.5">
              <span className="text-xs font-medium">Cuenta</span>
              <div role="radiogroup" aria-label="Cuenta para analizar" className="grid gap-1">
                {providers.map((p) => {
                  const on = model.provider === p.id;
                  return (
                    <button
                      key={p.id} type="button" role="radio" aria-checked={on} onClick={() => setModel(chooseProvider(providers, model, p.id))}
                      className={cn("flex cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-1.5 text-left", on ? "border-primary bg-primary/10" : "hover:bg-accent")}
                    >
                      <span className={cn("size-3.5 shrink-0 rounded-full border-[1.5px] border-muted-foreground", on && "border-4 border-primary")} />
                      <span className="text-xs font-medium">{p.name}</span>
                      <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-muted-foreground">
                        {p.home ? p.home.replace(/^\/Users\/[^/]+/, "~") : p.builtin ? "sesión por defecto de T3" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
              {builtinWarning && (
                <p className="text-xs text-urgent">
                  «{selected?.name}» usa la sesión por defecto de T3, que puede ser otra cuenta. Elige una de tus cuentas configuradas en T3.
                </p>
              )}
            </div>
            <Row k="Modelo">
              <div role="group" aria-label="Modelo" className="flex flex-wrap gap-1.5">
                {modelsOf(providers, model.provider).map((m) => (
                  <button key={m} type="button" aria-pressed={model.model === m} onClick={() => setModel(chooseModel(providers, model, model.provider, m))} className={`rounded-md border font-mono ${pill(model.model === m)}`}>
                    {m}
                  </button>
                ))}
              </div>
            </Row>
            {levels && (
              <Row k="Razonamiento">
                <div role="radiogroup" aria-label="Razonamiento" className="flex flex-wrap gap-1.5">
                  {levels.options.map((e) => (
                    <button
                      key={e} type="button" role="radio" aria-checked={effort === e}
                      onClick={() => setModel({ ...model, effort: e })}
                      title={e === levels.default ? "El que usa T3 si no se elige otro" : undefined}
                      className={`rounded-md border ${pill(effort === e)}`}
                    >
                      {EFFORT_LABELS[e] ?? e}{e === levels.default && <span className="ml-1 opacity-70">· T3</span>}
                    </button>
                  ))}
                </div>
              </Row>
            )}
            {(model.model !== RECOMMENDED.model || effort !== RECOMMENDED.effort) && (
              <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                <span>Recomendado: <span className="font-mono">{RECOMMENDED.model}</span> con razonamiento {EFFORT_LABELS[RECOMMENDED.effort]}. Revisa ramas y PR y detecta sesiones ya reemplazadas por otras.</span>
                {modelsOf(providers, model.provider).includes(RECOMMENDED.model) && (
                  <button type="button" className="cursor-pointer underline underline-offset-2 hover:text-foreground" onClick={() => setModel({ provider: model.provider, model: RECOMMENDED.model, effort: RECOMMENDED.effort })}>Usar</button>
                )}
              </div>
            )}
            <div className="flex items-center gap-3 px-3 py-2">
              <Button size="xs" variant={dirty ? "default" : "outline"} disabled={busy || !dirty} onClick={() => void save({ contextPath: path.trim() || null, model })}>
                {busy ? "Guardando…" : "Guardar"}{dirty && !busy && <Kbd className="ml-1">⌘↵</Kbd>}
              </Button>
              <span role="status" className="text-xs">
                {saved ? <span className="text-success">Guardado ✓</span> : dirty ? <span className="text-urgent">Cambios sin guardar</span> : <span className="text-muted-foreground">Sin cambios</span>}
              </span>
              {view.projectName && <span className="ml-auto text-xs text-muted-foreground">Proyecto de T3: <span className="font-mono">{view.projectName}</span></span>}
            </div>
            {(error || view.error) && <p role="alert" className="px-3 py-2 text-xs text-urgent">{error ?? view.error}</p>}
          </>
        )}
      </div>
    </section>
  );
}
