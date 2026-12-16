import { T3ReplyOptions } from "./T3ReplyOptions";
import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, type AppState, type Item, type ThreadRes } from "@/api";
import { composePrompt, simplePrompt, threadPrompt } from "@/lib/threadPrompt";
import { ConversationAttachment } from "@/components/ConversationAttachment";
import { ImageThumb } from "@/components/MessageImages";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";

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
  const [autoSend, setAutoSend] = useState(false);
  const [callbacks, setCallbacks] = useState(false);
  const [draft, setDraft] = useState(true);
  useEffect(() => {
    setAutoSend(false);
    setCallbacks(false);
    setDraft(true);
  }, [open, item.id]);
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
  // Images of the included messages (max 10, the core's limit); each can be left out.
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const images = useMemo(() => {
    if (!include || !thread) return [];
    return thread.messages.filter((m) => !excluded.has(m.id)).flatMap((m) => m.files ?? []).slice(0, 10);
  }, [include, thread, excluded]);
  const chosen = images.filter((f) => !skipped.has(f.id)).map((f) => f.id);
  const skip = (id: string) => setSkipped((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try { setInstruction((await api.agentPrompt(item.id)).prompt); } catch { setError("No se pudo generar con IA."); } finally { setGenerating(false); }
  };

  const canSend = !busy && !!projectId && finalPrompt !== "";
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.sendToAgent(item.id, { projectId, prompt: finalPrompt, ...(item.conversation && draft ? { draft, autoSend, callbacks } : {}), title: title.trim() || undefined, ...(chosen.length ? { files: chosen } : {}) });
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
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-[640px]" onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (canSend) void send(); }
      }}>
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
                    <Button type="button" variant="ghost" size="xs" className="ml-auto" disabled title="Elige una IA en Ajustes"><Sparkles />Generar con IA</Button>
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
              {item.conversation && (
                <>
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={draft} onChange={e => setDraft(e.target.checked)} />
                    Preparar un borrador al terminar T3
                  </label>
                  {draft && <T3ReplyOptions autoSend={autoSend} callbacks={callbacks} onSend={setAutoSend} onCallbacks={setCallbacks} />}
                </>
              )}
              {images.length > 0 && (
                <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Imágenes ({chosen.length} de {images.length})
                  <div className="flex flex-wrap gap-2">
                    {images.map((f) => (
                      <div key={f.id} className={cn("flex flex-col items-start gap-1", skipped.has(f.id) && "opacity-50")}>
                        <ImageThumb itemId={item.id} file={f} />
                        <label className="flex items-center gap-1.5 text-[11.5px] text-foreground">
                          <input type="checkbox" checked={!skipped.has(f.id)} onChange={() => skip(f.id)} className="size-3.5 accent-[var(--primary)]" />
                          <span className="max-w-[180px] truncate">{f.name}</span>
                        </label>
                      </div>
                    ))}
                  </div>
                  <span className="text-[11px]">Se descargan a tu Mac y T3 las abre desde ahí; sus rutas van al final del mensaje.</span>
                </div>
              )}
            </>
          )}
        </div>
        <div className="flex flex-col gap-2 px-6 pt-3 pb-6">
          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          <p className="text-[11px] text-muted-foreground">Se enviarán ~{finalPrompt.length.toLocaleString("es")} caracteres</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button disabled={!canSend} onClick={send}>Enviar a T3<Kbd className="ml-1">⌘↵</Kbd></Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
