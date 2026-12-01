import { useEffect, useRef, useState } from "react";
import type { DuplicateMergeReq } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { openExternal } from "@/lib/open";
import { isSubmitShortcut } from "@/lib/submitShortcut";
import { cn } from "@/lib/utils";
import type { DuplicatePair, WorkItem } from "@/lib/workList";
import { ago } from "../../util";

export interface DuplicateActions {
  context: (id: string, mode: "ai" | "raw") => Promise<void>;
  merge: (id: string, body: DuplicateMergeReq) => Promise<void>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A proposed pair in "Por revisar": both sessions side by side, why, and the proposal. */
export function DuplicateCard({ pair, tag, onMerge, onReject }: {
  pair: DuplicatePair;
  tag: React.ReactNode;
  onMerge: () => void;
  onReject: () => void;
}) {
  const { dup, older, newer } = pair;
  const kept = dup.keep ? [older, newer].find((i) => i.card.id === dup.keep) ?? null : null;
  const side = (i: WorkItem) => {
    const keep = kept?.card.id === i.card.id;
    return (
      <div className={cn("grid min-w-0 gap-0.5 rounded-md border bg-card px-2.5 py-1.5", keep && "border-violet-400/60")}>
        {kept && <span className={cn("text-[10px] font-semibold", keep ? "text-violet-400" : "text-muted-foreground")}>{keep ? "SE QUEDA" : "SE UNE A LA OTRA"}</span>}
        <button type="button" onClick={() => void openExternal(i.card.url)} title="Abrir en T3" className="cursor-pointer truncate text-left text-[12.5px] font-medium hover:underline">{i.card.title}</button>
        <span className="truncate text-[11px] text-muted-foreground">{i.card.projectName} · {ago(i.card.updatedAt)}</span>
        <span className="line-clamp-2 text-[11px] text-muted-foreground">{i.card.analysis?.reason || i.card.summary}</span>
      </div>
    );
  };
  return (
    <div className="grid gap-2 border-b bg-violet-500/[0.06] px-2.5 py-2.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-violet-500/20 px-1.5 text-[10px] font-semibold text-violet-400">MISMO TRABAJO</span>
        {tag}
        <span className="ml-auto text-[11px] text-muted-foreground">detectado por el análisis · {ago(dup.detectedAt)}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{side(older)}{side(newer)}</div>
      {dup.reason && <p className="text-[12.5px]"><span className="font-medium">Por qué:</span> {dup.reason}</p>}
      <p className="text-[12.5px]">
        <span className="font-medium">Propuesta:</span>{" "}
        {kept ? <>quedarse con «{kept.card.title}»; la otra ya no aporta.</> : <>unir en una sesión nueva: cada una tiene una parte útil.</>}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="xs" onClick={onMerge}>Unir…</Button>
        <Button size="xs" variant="outline" onClick={() => { void openExternal(older.card.url); void openExternal(newer.card.url); }}>Abrir ambas en T3</Button>
        <Button size="xs" variant="outline" onClick={onReject}>No son lo mismo</Button>
      </div>
    </div>
  );
}

type Choice = "new" | string; // "new" or the session id to keep

/** "Unir sesiones duplicadas": keep one, or prepare the context and start a new T3 session. Mount with key = pair id. */
export function MergeDialog({ pair, aiReady, actions, onClose, onDone }: {
  pair: DuplicatePair;
  /** The space's analysis is on: the context can be written by AI. */
  aiReady: boolean;
  actions: DuplicateActions;
  onClose: () => void;
  /** After a successful merge: message for the toast, and whether it can be undone. */
  onDone: (text: string, undoable: boolean) => void;
}) {
  const ctx = pair.dup.context;
  const [choice, setChoice] = useState<Choice>(pair.dup.keep ?? "new");
  const [mode, setMode] = useState<"ai" | "raw">(ctx?.mode ?? (aiReady ? "ai" : "raw"));
  const [start, setStart] = useState<"wait" | "go">("wait");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const loaded = useRef<string | null>(null); // context already copied into the editor
  const asked = useRef(new Set<string>()); // modes already requested automatically

  // The context arrives (now or by polling): copy it into the editor once.
  useEffect(() => {
    if (!ctx || ctx.status !== "done") return;
    const key = `${ctx.mode}:${ctx.text}`;
    if (loaded.current === key) return;
    loaded.current = key;
    setText(ctx.text);
    setTitle(ctx.title || pair.newer.card.title);
  }, [ctx, pair]);

  const request = async (m: "ai" | "raw") => {
    setError(null);
    setRequesting(true);
    loaded.current = null;
    setText("");
    try {
      await actions.context(pair.dup.id, m);
    } catch (e) {
      setError(message(e));
    } finally {
      setRequesting(false);
    }
  };

  // Choosing "new" without a context for the current mode asks for one, once per mode (a failure shows "Reintentar").
  const needsContext = choice === "new" && (!ctx || ctx.mode !== mode);
  useEffect(() => {
    if (!needsContext || asked.current.has(mode)) return;
    asked.current.add(mode);
    void request(mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsContext, mode]);

  const { older, newer } = pair;
  const working = choice === "new" && (requesting || (ctx?.mode === mode && ctx.status === "working"));
  // Context could not be prepared: the thread failed, or the request was refused (e.g. T3 off).
  const ctxError = choice === "new" && !working ? (ctx?.mode === mode && ctx.status === "failed" ? ctx.error ?? "No se pudo preparar el contexto" : needsContext ? error : null) : null;
  const ready = choice !== "new" || (ctx?.mode === mode && ctx.status === "done" && text.trim() !== "" && title.trim() !== "");
  const keepTitle = (id: string) => (id === older.card.id ? older : newer).card.title;
  const otherTitle = (id: string) => (id === older.card.id ? newer : older).card.title;

  const submit = async () => {
    if (!ready || sending) return;
    setSending(true);
    setError(null);
    try {
      if (choice === "new") {
        await actions.merge(pair.dup.id, { title: title.trim(), context: text, start });
        onDone(`Sesión «${title.trim()}» creada en T3. Las originales quedaron como unidas.`, false);
      } else {
        await actions.merge(pair.dup.id, { keep: choice });
        onDone(`«${otherTitle(choice)}» quedó unida en «${keepTitle(choice)}».`, true);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setSending(false);
    }
  };

  const option = (value: Choice, label: string, hint: string) => (
    <button
      type="button" role="radio" aria-checked={choice === value} onClick={() => { setChoice(value); setError(null); }}
      className={cn("flex w-full cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 text-left hover:bg-accent", choice === value && "border-primary bg-primary/10")}
    >
      <span className={cn("mt-0.5 size-3.5 shrink-0 rounded-full border-[1.5px] border-muted-foreground", choice === value && "border-4 border-primary")} />
      <span className="min-w-0">
        <span className="text-[13px] font-medium">{label}</span>
        {(pair.dup.keep ?? "new") === value && <span className="ml-1.5 text-[10px] font-semibold text-violet-400">PROPUESTA</span>}
        <span className="block text-[11.5px] text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
  const seg = (on: boolean) => cn("cursor-pointer px-2 py-px", on ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground");

  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent className="sm:max-w-xl" onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); void submit(); } }}>
        <DialogHeader>
          <DialogTitle className="text-sm">Unir sesiones duplicadas</DialogTitle>
          <DialogDescription className="truncate">«{older.card.title}» y «{newer.card.title}»</DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label="Cómo unir" className="grid gap-1.5">
          {option("new", "Crear sesión nueva con lo último", "Junta el contexto de ambas en una sesión nueva de T3.")}
          {option(newer.card.id, `Quedarse con «${newer.card.title}»`, `«${older.card.title}» se marca como unida. No se crea nada en T3.`)}
          {option(older.card.id, `Quedarse con «${older.card.title}»`, `«${newer.card.title}» se marca como unida. No se crea nada en T3.`)}
        </div>

        {choice === "new" && (
          <div className="grid gap-2">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-muted-foreground">
              Contexto para la sesión nueva
              <span className="ml-auto flex overflow-hidden rounded-md border text-[10.5px] font-normal">
                <button type="button" disabled={!aiReady} className={cn(seg(mode === "ai"), "disabled:cursor-default disabled:opacity-50")} title={aiReady ? "Un hilo de IA lee ambas sesiones, ramas y PR (≈1 min)" : "Activa el análisis en Ajustes para usar IA"} onClick={() => { setMode("ai"); setError(null); }}>Con IA</button>
                <button type="button" className={seg(mode === "raw")} title="Pedido inicial y últimos mensajes de cada una, sin IA" onClick={() => { setMode("raw"); setError(null); }}>Rápido</button>
              </span>
            </div>
            {working ? (
              <div className="flex min-h-[180px] items-start gap-2 rounded-md border bg-muted/40 p-3 text-[12px] text-muted-foreground">
                <span className="mt-0.5 size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-info border-r-transparent" />
                <span>
                  {mode === "ai" ? "Leyendo ambas sesiones y revisando ramas y PR…" : "Juntando ambas sesiones…"}
                  {ctx?.url && mode === "ai" && <> · <button type="button" className="cursor-pointer underline" onClick={() => void openExternal(ctx.url!)}>ver en T3</button></>}
                </span>
              </div>
            ) : ctxError || needsContext ? (
              <div className="grid gap-2 rounded-md border border-dashed p-3 text-[12px]">
                <span className="text-urgent">{ctxError ?? "Sin contexto todavía"}</span>
                <span className="flex gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => void request(mode)}>Reintentar</Button>
                  {mode === "ai" && <Button size="xs" variant="outline" onClick={() => setMode("raw")}>Usar «Rápido»</Button>}
                </span>
              </div>
            ) : (
              <>
                <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Título de la sesión nueva" aria-label="Título de la sesión nueva" />
                <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={8000} spellCheck={false} aria-label="Contexto" className="max-h-[280px] min-h-[180px] font-mono text-[11.5px] md:text-[11.5px]" />
              </>
            )}
            <div className="text-[11px] font-semibold text-muted-foreground">Al arrancar, la sesión nueva…</div>
            <div role="radiogroup" aria-label="Al arrancar" className="flex flex-wrap gap-1.5">
              {([["wait", "Resume el estado y te espera"], ["go", "Sigue sola con lo pendiente"]] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={start === v} onClick={() => setStart(v)}
                  className={cn("cursor-pointer rounded-full border px-2.5 py-0.5 text-[11.5px]", start === v ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground")}
                >{label}</button>
              ))}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Se crea en T3 en <b className="font-medium text-foreground">{newer.card.projectName}</b>, tema <b className="font-medium text-foreground">{newer.topic.name}</b>.
              Las dos originales quedan como “unidas”; en T3 no se borra nada.
            </p>
          </div>
        )}

        {error && error !== ctxError && <p className="text-[12px] text-urgent">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={sending} onClick={onClose}>Cancelar</Button>
          <Button type="button" disabled={!ready || sending} onClick={() => void submit()}>
            {sending ? "Uniendo…" : choice === "new" ? "Unir y abrir" : "Unir"}<Kbd className="ml-1">⌘↵</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
