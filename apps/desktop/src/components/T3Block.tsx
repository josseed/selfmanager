import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { api, type AgentRun, type AppState, type Item } from "../api";
import { ago } from "../util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { SendToT3 } from "@/components/SendToT3";
import { openExternal } from "@/lib/open";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut } from "@/lib/submitShortcut";

import { ActivateFollowUp } from "./ActivateFollowUp";

const RUN_LABEL = { working: "Trabajando…", waiting: "Te pregunta algo", done: "Respondió", failed: "Falló" } as const;

export function T3Block({ item, run, state, refresh }: { item: Item; run: AgentRun; state: AppState; refresh: () => void }) {
  const [resend, setResend] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState(run.status === "waiting");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async () => {
    setBusy(true);
    setError(null);
    try { await api.agentReply(item.id, text.trim()); setText(""); refresh(); } catch { setError("No se pudo enviar la respuesta."); } finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true);
    setError(null);
    try { await api.clearAgent(item.id); refresh(); } catch { setError("No se pudo quitar la sesión."); setBusy(false); }
  };
  const flow = run.flow;
  const status = flow?.result?.status ?? flow?.progress;
  const dot = { working: "bg-info animate-pulse", waiting: "bg-urgent", done: "bg-success", failed: "bg-urgent" }[run.status];
  return (
    <div className="rounded-md border bg-background/60 px-3 py-2">
      <div className="flex items-center gap-2 text-xs">
        <span className={cn("size-2 shrink-0 rounded-full", dot)} title={RUN_LABEL[run.status]} />
        <span className="font-semibold">T3</span>
        <span className="shrink-0 text-muted-foreground">{run.projectName} · {ago(run.startedAt)}</span>
        {run.reply && !open ? (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{run.reply.replace(/\s+/g, " ")}</span>
        ) : (
          <span className="flex-1 text-muted-foreground">{run.reply ? "" : RUN_LABEL[run.status]}</span>
        )}
        {run.reply && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shrink-0 text-info hover:underline">{open ? "Ocultar" : "Ver"}</button>
        )}
        <button type="button" onClick={() => openExternal(run.url)} className="inline-flex shrink-0 items-center gap-1 text-info hover:underline">Abrir en T3<ExternalLink className="size-3" /></button>
      </div>
      <ActivateFollowUp items={[item]} refresh={refresh} />
      {flow?.draft === "skipped" && flow.result?.draft && flow.note === "Ya tenías un borrador" && (
        <div className="mt-2 select-text whitespace-pre-wrap rounded-md border p-2 text-xs">
          <strong className="mb-1 block">Nueva propuesta de T3 · tu borrador se conservó</strong>{flow.result.draft}
        </div>
      )}
      {status && status !== flow?.note && <p className="mt-2 break-words text-xs">{status}</p>}
      {flow?.resumeAt && flow.activating && <p className="mt-1 text-xs text-info">Seguimiento en cola</p>}
      {flow?.resumeAt && !flow.activating && <p className="mt-1 text-xs text-muted-foreground">Seguimiento programado para {new Date(flow.resumeAt).toLocaleString("es")}</p>}
      {flow && <p className="mt-1 text-xs text-muted-foreground">{flow.note ?? (flow.delivery === "sent" ? "Respuesta enviada" :
        flow.delivery === "sending" ? "Envío sin confirmar" : flow.draft === "pending" && flow.autoSend ? "Envío automático activo" : "")}</p>}
      {open && run.reply && <div className="mt-2 whitespace-pre-wrap text-foreground/90">{run.reply}</div>}
      {(open || run.status !== "done" || confirm || !!flow?.resumeAt) && (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
          {run.status === "working" ? (
            <Button type="button" variant="ghost" size="xs" disabled title="T3 está trabajando">Volver a enviar</Button>
          ) : (
            <Button type="button" variant="ghost" size="xs" onClick={() => setResend(true)}>Volver a enviar</Button>
          )}
          {confirm ? (
            <span className="inline-flex items-center gap-1">
              <span className="text-muted-foreground">¿Quitar la sesión y detener el seguimiento? La sesión seguirá en T3.</span>
              <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void clear()}>Sí, quitar</Button>
              <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setConfirm(false)}>No</Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" size="xs" onClick={() => setConfirm(true)}>Quitar</Button>
          )}
        </div>
      )}
      {run.status === "working" && (
        <p className="mt-1.5 text-xs text-muted-foreground">Cuando T3 termine o te pregunte algo, lo verás aquí y en Ahora → Esperando.</p>
      )}
      {resend && <SendToT3 item={item} state={state} open={resend} onOpenChange={setResend} onSent={refresh} />}
      {run.status === "waiting" && (
        <form className="mt-2 flex gap-2" onKeyDown={(e) => { if (isSubmitShortcut(e)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) void answer(); }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Responder a T3…" aria-label="Responder a T3" />
          <Button type="submit" variant="outline" disabled={busy || !text.trim()}>Responder<Kbd className="ml-1">⌘↵</Kbd></Button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-urgent">{error}</p>}
    </div>
  );
}
