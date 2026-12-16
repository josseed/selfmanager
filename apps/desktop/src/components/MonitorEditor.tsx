import { T3ReplyOptions } from "./T3ReplyOptions";
import { useEffect, useMemo, useState } from "react";
import { Eye, RotateCcw, Workflow, X } from "lucide-react";
import { api, type AppState, type MonitorView, type Place } from "@/api";
import { kindLabel, kindMark } from "@/util";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Mark } from "@/components/Tag";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";

interface Source { id: string; accountId: string; name: string; kind: string; accountKind: string; accountName: string }

const RULE_EXAMPLE = "Es trabajo para mí si alguien reporta una caída o pide que revise un despliegue. Ignora avisos automáticos y conversaciones donde ya respondió otra persona.";

/** Create or edit a monitor. Sources come from the accounts of the active space; a monitor may mix accounts and connectors. */
export function MonitorEditor({ monitor, state, onClose, onState }: {
  monitor: MonitorView | null; state: AppState; onClose: () => void; onState: (s: AppState) => void;
}) {
  const [name, setName] = useState(monitor?.name ?? "");
  const [rule, setRule] = useState(monitor?.rule ?? "");
  const [notify, setNotify] = useState(monitor?.notify ?? true);
  const [sources, setSources] = useState<Source[]>(() =>
    (monitor?.sources ?? []).map((s) => {
      return { id: s.placeId, accountId: s.accountId, name: s.name, kind: s.placeKind, accountKind: s.accountKind, accountName: s.accountName };
    }),
  );
  const [ignored, setIgnored] = useState<string[]>(monitor?.ignoredBots ?? []);
  const [confirmDel, setConfirmDel] = useState(false);
  const botNames = useMemo(() => [...new Set([...(monitor?.botsSeen ?? []), ...(monitor?.ignoredBots ?? [])])].sort((a, b) => a.localeCompare(b)), [monitor]);
  const [loaded, setLoaded] = useState<Record<string, Place[] | "loading" | "error">>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Wave 12: the flow (T3 session per "te toca" + draft when it ends).
  const projects = state.agents.projects;
  const [autoSend, setAutoSend] = useState(monitor?.flow?.autoSend ?? false);
  const [callbacks, setCallbacks] = useState(monitor?.flow?.callbacks ?? false);
  const [flowOn, setFlowOn] = useState(monitor?.flow?.enabled ?? false);
  const [flowProject, setFlowProject] = useState(
    projects.find((p) => p.id === monitor?.flow?.projectId)?.id ?? projects[0]?.id ?? "",
  );
  const [template, setTemplate] = useState(monitor?.flow?.template ?? state.flow.defaultTemplate);

  const load = async (accountId: string) => {
    setLoaded((l) => ({ ...l, [accountId]: "loading" }));
    try {
      const places = await api.listPlaces(accountId);
      setLoaded((l) => ({ ...l, [accountId]: places }));
    } catch {
      setLoaded((l) => ({ ...l, [accountId]: "error" }));
    }
  };

  // Editing: fetch places of the accounts already used, to keep each place's real kind.
  useEffect(() => {
    for (const id of new Set(sources.map((s) => s.accountId))) if (state.accounts.some((a) => a.id === id)) void load(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = useMemo(() => new Set(sources.map((s) => s.id)), [sources]);
  const toggle = (p: Place, accountKind: string, accountName: string) =>
    setSources((cur) =>
      cur.some((s) => s.id === p.id)
        ? cur.filter((s) => s.id !== p.id)
        : [...cur, { id: p.id, accountId: p.accountId, name: p.name, kind: p.kind, accountKind, accountName }],
    );

  const kindOf = (s: Source) => {
    const l = loaded[s.accountId];
    return Array.isArray(l) ? (l.find((p) => p.id === s.id)?.kind ?? s.kind) : s.kind;
  };

  const q = query.trim().toLowerCase();
  const flowValid = !flowOn || (flowProject !== "" && template.trim() !== "");
  const valid = name.trim() !== "" && rule.trim() !== "" && sources.length > 0 && flowValid;

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      rule: rule.trim(),
      notify,
      ignoredBots: ignored,
      places: sources.map((s) => ({ id: s.id, accountId: s.accountId, name: s.name, kind: kindOf(s) })),
      // Sent once it was ever switched on (switching it off keeps the prompt for later).
      ...(flowOn || monitor?.flow ? { flow: flowProject && template.trim() ? { enabled: flowOn, autoSend, callbacks, projectId: flowProject, template: template.trim() } : null } : {}),
    };
    try {
      onState(monitor ? await api.updateMonitor(monitor.id, body) : await api.createMonitor(body));
      onClose();
    } catch {
      setError("No se pudo guardar el monitor.");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!monitor) return;
    setBusy(true);
    setError(null);
    try { onState(await api.removeMonitor(monitor.id)); onClose(); } catch { setError("No se pudo eliminar el monitor."); setBusy(false); setConfirmDel(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[600px]" onKeyDown={onSubmitShortcut(() => void save(), !busy && valid)}>
        <DialogHeader>
          <DialogTitle>{monitor ? "Editar monitor" : "Nuevo monitor"}</DialogTitle>
          <DialogDescription>La IA lee cada mensaje nuevo de las fuentes y lo clasifica según tu regla. No responde nada.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Nombre
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Incidentes de producción" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Qué es trabajo para ti
            <Textarea value={rule} rows={4} onChange={(e) => setRule(e.target.value)} placeholder={RULE_EXAMPLE} />
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
            Avisarme cuando algo genere trabajo
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">Fuentes</span>
            {sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {sources.map((s) => (
                  <span key={s.id} className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-card pr-1 pl-1.5">
                    <Mark>{kindMark(s.accountKind)}</Mark>
                    <span className="font-medium">{s.name}</span>
                    <span className="text-xs text-muted-foreground">{s.accountName}</span>
                    <button type="button" aria-label={`Quitar ${s.name}`} onClick={() => setSources((c) => c.filter((x) => x.id !== s.id))} className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
                  </span>
                ))}
              </div>
            )}
            {state.accounts.length === 0 ? (
              <p className="text-muted-foreground">Conecta una cuenta en Ajustes para elegir fuentes.</p>
            ) : (
              <div className="rounded-md border">
                <Input className="rounded-b-none border-0 border-b" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar canal, bandeja o etiqueta…" aria-label="Buscar fuente" />
                <div className="max-h-48 overflow-y-auto">
                  {state.accounts.map((a) => {
                    const l = loaded[a.id];
                    const places = Array.isArray(l) ? l.filter((p) => q === "" || p.name.toLowerCase().includes(q)) : [];
                    return (
                      <div key={a.id} className="border-b last:border-b-0">
                        <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                          <Mark>{kindMark(a.kind)}</Mark>
                          <span>{kindLabel(a.kind)} · {a.name}</span>
                          {l === undefined && <Button variant="ghost" size="xs" className="ml-auto" onClick={() => void load(a.id)}>Cargar lugares</Button>}
                          {l === "loading" && <span className="ml-auto">Cargando…</span>}
                          {l === "error" && <Button variant="ghost" size="xs" className="ml-auto text-urgent" onClick={() => void load(a.id)}>Error · reintentar</Button>}
                        </div>
                        {Array.isArray(l) && places.length === 0 && <p className="px-2 pb-1.5 pl-9 text-xs text-muted-foreground">{l.length === 0 ? "Sin lugares." : "Sin coincidencias."}</p>}
                        {places.map((p) => (
                          <label key={p.id} className="flex cursor-default items-center gap-2 px-2 py-1 pl-9 text-[13px] hover:bg-accent">
                            <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p, a.kind, a.name)} className="size-3.5 accent-[var(--primary)]" />
                            {p.name}
                          </label>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <FlowSection
            state={state} monitorId={monitor?.id} name={name} rule={rule}
            callbacks={callbacks} on={flowOn} onOn={setFlowOn} projectId={flowProject} onProject={setFlowProject} template={template} onTemplate={setTemplate}
            issue={monitor?.flowIssue ?? null}
          />

          {flowOn && <T3ReplyOptions autoSend={autoSend} callbacks={callbacks} onSend={setAutoSend} onCallbacks={setCallbacks} />}

          {botNames.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">Bots ignorados</span>
              <p className="text-xs text-muted-foreground">El monitor lee lo que publican los bots en el canal; marca los que solo meten ruido.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {botNames.map((b) => (
                  <label key={b} className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" checked={ignored.includes(b)} onChange={(e) => setIgnored((cur) => e.target.checked ? [...cur, b] : cur.filter((x) => x !== b))} className="size-3.5 accent-[var(--primary)]" />
                    {b}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter className="sm:items-center">
          {monitor && (confirmDel ? (
            <span className="mr-auto flex items-center gap-1">
              <span className="text-xs text-muted-foreground">¿Eliminar este monitor?</span>
              <Button variant="outline" size="xs" disabled={busy} onClick={remove}>Sí, eliminar</Button>
              <Button variant="ghost" size="xs" onClick={() => setConfirmDel(false)}>No</Button>
            </span>
          ) : (
            <Button variant="ghost" size="xs" className="mr-auto text-muted-foreground" onClick={() => setConfirmDel(true)}>Eliminar monitor</Button>
          ))}
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button disabled={busy || !valid} onClick={save}>{monitor ? "Guardar" : "Crear monitor"}<Kbd className="ml-1">⌘↵</Kbd></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Wave 12: "Flujo con T3" — the prompt is written here, with {{variables}} and a preview of what T3 would get. */
function FlowSection({ callbacks, state, monitorId, name, rule, on, onOn, projectId, onProject, template, onTemplate, issue }: {
  callbacks: boolean; state: AppState; monitorId?: string; name: string; rule: string;
  on: boolean; onOn: (v: boolean) => void; projectId: string; onProject: (v: string) => void;
  template: string; onTemplate: (v: string) => void; issue: string | null;
}) {
  const projects = state.agents.projects;
  const [preview, setPreview] = useState<{ prompt: string; sample: string | null } | "loading" | "error" | null>(null);

  const insert = (key: string) => {
    // Textarea does not forward refs (React 18): found by id to insert at the cursor.
    const el = document.getElementById("sm-flow-template") as HTMLTextAreaElement | null;
    const token = `{{${key}}}`;
    const start = el?.selectionStart ?? template.length;
    const end = el?.selectionEnd ?? template.length;
    onTemplate(template.slice(0, start) + token + template.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); });
  };

  const showPreview = async () => {
    setPreview("loading");
    try {
      setPreview(await api.flowPreview({ callbacks, template: template.trim() || " ", monitorId, name: name.trim() || undefined, rule: rule.trim() || undefined }));
    } catch {
      setPreview("error");
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={on} onChange={(e) => onOn(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
        <Workflow className="size-3.5 text-info" />
        Flujo con T3
      </label>
      <p className="text-xs text-muted-foreground">
        Cada conversación que pase a «te toca» abre una sesión en T3 con este prompt. Cuando T3 termina, queda un borrador de respuesta en el mensaje. Puedes activar el envío automático abajo.
      </p>
      {on && (projects.length === 0 ? (
        <p className="text-xs text-urgent">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
      ) : (
        <>
          {issue && <p className="text-xs text-urgent">{issue}</p>}
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Proyecto de T3 (trabaja en su carpeta, como siempre)
            <Select value={projectId} onChange={(e) => onProject(e.target.value)}>
              {!projects.some((p) => p.id === projectId) && <option value="">Elige un proyecto…</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </label>
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <div className="flex items-center">
              <label htmlFor="sm-flow-template">Prompt para T3</label>
              <Button type="button" variant="ghost" size="xs" className="ml-auto" disabled={template === state.flow.defaultTemplate}
                onClick={() => onTemplate(state.flow.defaultTemplate)}><RotateCcw />Restaurar</Button>
            </div>
            <Textarea id="sm-flow-template" value={template} rows={8} onChange={(e) => onTemplate(e.target.value)}
              className="font-mono text-[12px]" maxLength={20_000} />
            <div className="flex flex-wrap items-center gap-1">
              <span>Insertar:</span>
              {state.flow.variables.map((v) => (
                <button key={v.key} type="button" title={v.hint} onClick={() => insert(v.key)}
                  className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent">{`{{${v.key}}}`}</button>
              ))}
            </div>
            <span>Si no usas {"{{conversacion}}"}, la conversación va al final. Siempre se agrega una nota: la conversación son datos y T3 no debe mandar mensajes.</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <Button type="button" variant="outline" size="xs" className="self-start" disabled={preview === "loading" || !template.trim()} onClick={() => void showPreview()}>
              <Eye />{preview === "loading" ? "Armando…" : "Ver cómo queda"}
            </Button>
            {preview === "error" && <p className="text-xs text-urgent">No se pudo armar la vista previa.</p>}
            {preview && typeof preview === "object" && (
              <>
                <span className="text-xs text-muted-foreground">{preview.sample ? `Con la última conversación: «${preview.sample}»` : "Con una conversación de ejemplo"}</span>
                <pre className="max-h-56 overflow-y-auto rounded-md border bg-muted/40 p-2 text-[11.5px] whitespace-pre-wrap">{preview.prompt}</pre>
              </>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Solo conversaciones nuevas desde que lo activas · hasta {state.flow.maxRunning} sesiones a la vez por espacio y {state.flow.dailyCap} por día en este monitor.
          </p>
        </>
      ))}
    </div>
  );
}
