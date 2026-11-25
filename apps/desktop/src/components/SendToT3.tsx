import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, type AppState, type Item, type ThreadRes } from "@/api";
import { simplePrompt, threadPrompt } from "@/lib/threadPrompt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Textarea } from "@/components/ui/textarea";

const LAST_KEY = "sm.lastAgentProject";
const lastUsed = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };
const remember = (id: string) => { try { localStorage.setItem(LAST_KEY, id); } catch { /* optional */ } };

/** "Enviar a T3": nothing leaves until the user presses the button. */
export function SendToT3({ item, state, open, onOpenChange, onSent }: {
  item: Item; state: AppState; open: boolean; onOpenChange: (v: boolean) => void; onSent: () => void;
}) {
  const projects = state.agents.projects;
  const last = lastUsed();
  const [projectId, setProjectId] = useState(projects.find((p) => p.id === last)?.id ?? projects[0]?.id ?? "");
  const [title, setTitle] = useState(item.title);
  const [prompt, setPrompt] = useState(simplePrompt(item));
  const [edited, setEdited] = useState(false);
  const [include, setInclude] = useState(true);
  const [thread, setThread] = useState<ThreadRes | null>(null);
  const [threadState, setThreadState] = useState<"idle" | "loading" | "error">("idle");
  const hasThread = !!item.message;

  useEffect(() => {
    if (!open || !hasThread) return;
    let live = true;
    setThreadState("loading");
    api.thread(item.id)
      .then((t) => { if (live) { setThread(t); setThreadState("idle"); } })
      .catch(() => { if (live) setThreadState("error"); });
    return () => { live = false; };
  }, [open, hasThread, item.id]);

  useEffect(() => {
    if (edited) return;
    setPrompt(include && thread ? threadPrompt(item, thread) : simplePrompt(item));
  }, [thread, include, edited, item]);
  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try { setPrompt((await api.agentPrompt(item.id)).prompt); setEdited(true); } catch { setError("No se pudo generar con IA."); } finally { setGenerating(false); }
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.sendToAgent(item.id, { projectId, prompt: prompt.trim(), title: title.trim() || undefined });
      remember(projectId);
      onOpenChange(false);
      onSent();
    } catch (e) {
      setError(`No se pudo enviar a T3: ${e instanceof Error ? e.message : "error desconocido"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Enviar a T3</DialogTitle>
          <DialogDescription>Se abre una sesión nueva en el proyecto que elijas. Revisa el texto antes de enviar.</DialogDescription>
        </DialogHeader>
        {projects.length === 0 ? (
          <p className="text-muted-foreground">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Proyecto
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Título
              <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span className="flex items-center">
                Mensaje
                {hasThread && threadState === "loading" && <span className="ml-2">Cargando conversación…</span>}
                {hasThread && threadState === "error" && <span className="ml-2">No se pudo cargar la conversación</span>}
                {state.ai.ready ? (
                  <Button type="button" variant="ghost" size="xs" className="ml-auto" disabled={generating} onClick={generate}><Sparkles />{generating ? "Generando…" : "Generar con IA"}</Button>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild><span tabIndex={0} className="ml-auto"><Button type="button" variant="ghost" size="xs" disabled><Sparkles />Generar con IA</Button></span></TooltipTrigger>
                    <TooltipContent>Elige una IA en Ajustes</TooltipContent>
                  </Tooltip>
                )}
              </span>
              <Textarea value={prompt} rows={7} onChange={(e) => { setPrompt(e.target.value); setEdited(true); }} />
              {hasThread && (
                edited ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={0} className="flex w-fit items-center gap-2 opacity-60">
                        <input type="checkbox" disabled checked={include} className="size-3.5 accent-[var(--primary)]" />Incluir toda la conversación
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>Ya editaste el mensaje</TooltipContent>
                  </Tooltip>
                ) : (
                  <span className="flex w-fit items-center gap-2">
                    <input id="sm-incl-thread" type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
                    <span>Incluir toda la conversación</span>
                  </span>
                )
              )}
            </label>
          </div>
        )}
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button disabled={busy || !projectId || prompt.trim() === ""} onClick={send}>Enviar a T3</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
