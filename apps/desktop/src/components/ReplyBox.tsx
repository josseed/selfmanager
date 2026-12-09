import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, type AppState, type Item } from "../api";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_MISSING_HINT, agentIdentityMissing, agentReplyOption, hasThread, isReanalyzing, replyLabels, SENT_NOTE } from "@/lib/replyBox";
import { ReplyAs, type ReplyAsValue } from "@/components/ReplyAs";
import { isSubmitShortcut } from "@/lib/submitShortcut";

export const REPLY_BOX_ID = "monitor-reply";

/**
 * Reply box under a conversation. Nothing is sent but by the button / ⌘↵; a failed send keeps the text.
 * The unsent draft is stored with the item on blur and when the item is left (never per keystroke).
 */
export function ReplyBox({ item, state, onSent, onSentDone }: { item: Item; state: AppState; onSent: () => void; onSentDone?: () => void | Promise<void> }) {
  const [text, setText] = useState(item.draft ?? "");
  const saved = useRef(item.draft ?? "");
  const latest = useRef(text);
  latest.current = text;
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const itemId = item.id;
  const agentOpt = agentReplyOption(state, item);
  const [as, setAs] = useState<ReplyAsValue>(agentOpt?.identity.byDefault ? "agent" : "me");
  const sendAs: ReplyAsValue = agentOpt ? as : "me";

  const persist = () => {
    const v = latest.current;
    if (v === saved.current) return;
    saved.current = v;
    void api.itemAction(itemId, { action: "draft", draft: v }).catch(() => undefined);
  };
  useEffect(() => persist, []); // eslint-disable-line react-hooks/exhaustive-deps -- saves when the item is left

  // A draft written by the core while the box is open (a monitor flow): shown only if you have not typed anything.
  const incoming = item.draft ?? "";
  useEffect(() => {
    if (!incoming || incoming === saved.current || latest.current !== saved.current) return;
    saved.current = incoming;
    setText(incoming);
  }, [incoming]);

  const labels = replyLabels(hasThread(item));
  const body = text.trim();

  const send = async (andDone = false) => {
    if (sending || !body) return;
    setSending(true);
    setError(null);
    try {
      await api.reply(itemId, body, sendAs);
      saved.current = ""; // the core cleared the stored draft
      latest.current = "";
      setText("");
      onSent();
      if (andDone && onSentDone) await onSentDone();
    } catch {
      setError("No se pudo enviar. No se envió nada; tu texto sigue aquí.");
    } finally { setSending(false); }
  };

  const generate = async () => {
    setDrafting(true);
    setError(null);
    try {
      const it = await api.generateDraft(itemId, sendAs);
      const next = it.draft ?? "";
      saved.current = next; // the core already stored it
      setText(next);
    } catch { setError("No se pudo redactar con IA."); } finally { setDrafting(false); }
  };

  const draftBtn = (
    <Button variant="ghost" size="xs" className="text-muted-foreground" disabled={!state.ai.ready || drafting || sending} onClick={() => void generate()}>
      <Sparkles />{drafting ? "Redactando…" : "Borrador con IA"}
    </Button>
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!isSubmitShortcut(e)) return;
    e.preventDefault();
    if (!body || sending) return;
    void send(e.shiftKey && !!onSentDone);
  };

  return (
    <section className="flex flex-col gap-1.5" aria-label="Responder">
      <div className="overflow-hidden rounded-lg border focus-within:border-ring">
        <Textarea
          id={REPLY_BOX_ID}
          value={text}
          disabled={sending}
          onChange={(e) => setText(e.target.value)}
          onBlur={persist}
          onKeyDown={onKeyDown}
          placeholder={hasThread(item) ? "Responder en el hilo…" : "Escribe tu respuesta…"}
          className="min-h-11 rounded-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex flex-wrap items-center gap-1.5 border-t px-2 py-1.5">
          {state.ai.ready ? draftBtn : <span title="Elige una IA en Ajustes">{draftBtn}</span>}
          {agentOpt && <ReplyAs option={agentOpt} value={sendAs} onChange={setAs} disabled={sending} />}
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="xs" disabled={!body || sending || drafting} onClick={() => void send()}>
              {sending ? "Enviando…" : labels.button}<Kbd className="ml-1">⌘↵</Kbd>
            </Button>
            {onSentDone && (
              <Button size="xs" disabled={!body || sending || drafting} onClick={() => void send(true)}>
                {labels.button} y marcar Listo<Kbd className="ml-1">⌘⇧↵</Kbd>
              </Button>
            )}
          </span>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
      {!error && !agentOpt && agentIdentityMissing(state, item) && <p className="text-[11px] text-muted-foreground">{AGENT_MISSING_HINT}</p>}
      {!error && agentOpt && sendAs === "agent" && <p className="text-xs text-muted-foreground">{agentOpt.note}</p>}
      {!error && isReanalyzing(item) && <p role="status" className="text-xs text-muted-foreground">{SENT_NOTE}</p>}
    </section>
  );
}
