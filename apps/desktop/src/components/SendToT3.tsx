import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, type AppState, type Item, type ThreadRes } from "@/api";
import { composePrompt, simplePrompt, threadPrompt } from "@/lib/threadPrompt";
import { ConversationAttachment } from "@/components/ConversationAttachment";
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
  const [instruction, setInstruction] = useState("");
  const [include, setInclude] = useState(true);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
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

  const toggle = (id: string) => setExcluded((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const attachment = useMemo(() => {
    if (!include) return "";
    if (thread) {
      if (thread.messages.length > 0 && thread.messages.every((m) => excluded.has(m.id))) return "";
      return threadPrompt(item, thread, excluded);
    }
    return threadState === "loading" ? "" : simplePrompt(item);
  }, [include, thread, threadState, excluded, item]);
  const finalPrompt = composePrompt(instruction, attachment);

  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try { setInstruction((await api.agentPrompt(item.id)).prompt); } catch { setError("No se pudo generar con IA."); } finally { setGenerating(false); }
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.sendToAgent(item.id, { projectId, prompt: finalPrompt, title: title.trim() || undefined });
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
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-[640px]">
        <DialogHeader className="px-6 pt-6 pb-3">
          <DialogTitle>Enviar a T3</DialogTitle>
          <DialogDescription>Se abre una sesión nueva en el proyecto que elijas. Revisa el texto antes de enviar.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-2">
          {projects.length === 0 ? (
            <p className="text-muted-foreground">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
          ) : (
            <>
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
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <div className="flex items-center">
                  <label htmlFor="sm-t3-instruction">Instrucción</label>
                  {state.ai.ready ? (
                    <Button type="button" variant="ghost" size="xs" className="ml-auto" disabled={generating} onClick={generate}><Sparkles />{generating ? "Generando…" : "Generar con IA"}</Button>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild><span tabIndex={0} className="ml-auto"><Button type="button" variant="ghost" size="xs" disabled><Sparkles />Generar con IA</Button></span></TooltipTrigger>
                      <TooltipContent>Elige una IA en Ajustes</TooltipContent>
                    </Tooltip>
                  )}
                </div>
                <Textarea id="sm-t3-instruction" value={instruction} onChange={(e) => setInstruction(e.target.value)}
                  placeholder="¿Qué quieres que haga T3? Ej: investiga por qué el enlace abre otra página y propone el arreglo"
                  className="min-h-[4.5rem] max-h-[11rem] resize-none overflow-y-auto" />
              </div>
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                Adjunto
                {hasThread ? (
                  <ConversationAttachment item={item} thread={thread} status={threadState} include={include} onInclude={setInclude} excluded={excluded} onToggle={toggle} />
                ) : (
                  <label className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-[13px] text-foreground">
                    <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
                    <span className="truncate">{item.title}</span>
                  </label>
                )}
              </div>
            </>
          )}
        </div>
        <div className="flex flex-col gap-2 px-6 pt-3 pb-6">
          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          <p className="text-[11px] text-muted-foreground">Se enviarán ~{finalPrompt.length.toLocaleString("es")} caracteres</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button disabled={busy || !projectId || finalPrompt === ""} onClick={send}>Enviar a T3</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
