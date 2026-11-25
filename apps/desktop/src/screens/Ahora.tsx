import { useEffect, useRef, useState } from "react";
import { Check, Clock, ExternalLink, Sparkles, TriangleAlert } from "lucide-react";
import { api, type AppState, type Item, type QueueEntry } from "../api";
import { ago } from "../util";
import { tomorrowAt9, type AhoraTab, type QueueCtl } from "@/lib/queue";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageHeader } from "@/components/PageHeader";
import { Tag, type Tone } from "@/components/Tag";
import { StatusIcon } from "@/components/StatusIcon";
import { SendToT3 } from "@/components/SendToT3";
import { Input } from "@/components/ui/field";
import { MessageText, toPlainText } from "@/components/MessageText";
import { Conversation } from "@/components/Conversation";
import { openExternal } from "@/lib/open";

export function Ahora({ state, ctl, refresh }: { state: AppState; ctl: QueueCtl; refresh: () => void }) {
  const { queue } = state;
  const { hero, rest } = ctl;
  const tabs = <Tabs tab={ctl.tab} setTab={ctl.setTab} counts={{ pendientes: queue.length, pospuestas: state.snoozed.length, resueltas: state.resolved.length }} />;

  if (ctl.tab === "pospuestas") {
    return (
      <>
        <PageHeader title="Ahora">{tabs}</PageHeader>
        <ClosedList items={state.snoozed} kind="snoozed" empty="Nada pospuesto" refresh={refresh} />
      </>
    );
  }
  if (ctl.tab === "resueltas") {
    return (
      <>
        <PageHeader title="Ahora">{tabs}</PageHeader>
        <ClosedList items={state.resolved} kind="resolved" empty="Nada resuelto todavía" refresh={refresh} />
      </>
    );
  }

  if (!hero) {
    return (
      <>
        <PageHeader title="Ahora">{tabs}</PageHeader>
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
          <div className="mb-2 flex size-9 items-center justify-center rounded-full bg-success/12 text-success"><Check className="size-4" /></div>
          <h2 className="text-[15px] font-medium">Estás al día</h2>
          <p className="text-muted-foreground">No hay nada esperándote en este espacio.</p>
        </div>
      </>
    );
  }

  const urgent = queue.filter((q) => q.reasons.some((r) => r.tone === "urgent")).length;
  const pos = queue.indexOf(hero);

  return (
    <>
      <PageHeader title="Ahora" meta={<>{pos + 1} de {queue.length} · {urgent} {urgent === 1 ? "urgente" : "urgentes"}</>}>
        {tabs}
        <span className="hidden items-center gap-3 text-[11px] text-muted-foreground lg:flex">
          <span className="flex items-center gap-1"><Kbd>J</Kbd><Kbd>K</Kbd> mover</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> abrir</span>
        </span>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6 px-6 py-5">
          <Hero key={hero.item.id} entry={hero} ctl={ctl} state={state} refresh={refresh} />
          {rest.length > 0 && (
            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">Después <span className="ml-1 tabular-nums">{rest.length}</span></h3>
              <div role="listbox" aria-label="Después" className="overflow-hidden rounded-lg border bg-card">
                {rest.map(({ q, n }) => {
                  const r = q.reasons[0];
                  const cur = ctl.cursorId === q.item.id;
                  return (
                    <button
                      key={q.item.id}
                      role="option"
                      aria-selected={cur}
                      onClick={() => ctl.select(q.item.id)}
                      ref={(el) => { if (cur) el?.scrollIntoView({ block: "nearest" }); }}
                      className={cn(
                        "flex h-9 w-full items-center gap-3 border-b px-3 text-left transition-colors last:border-b-0 hover:bg-accent",
                        cur && "bg-accent shadow-[inset_2px_0_0_var(--primary)]",
                      )}
                    >
                      <span className="w-3 text-[11px] text-muted-foreground tabular-nums">{n}</span>
                      <span className="w-[132px] shrink-0 truncate text-xs text-muted-foreground">{q.item.source}</span>
                      <span className="min-w-0 flex-1 truncate">
                        {q.item.message?.author && <span className="mr-1 text-muted-foreground">{q.item.message.author} ·</span>}
                        <span className="font-medium">{q.item.title}</span>
                        {q.item.excerpt && <span className="ml-2 text-muted-foreground">{toPlainText(q.item.excerpt)}</span>}
                      </span>
                      {r && <Tag tone={r.tone === "ok" ? "ok" : r.tone === "urgent" ? "urgent" : "muted"}>{r.label}</Tag>}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

const TABS: { id: AhoraTab; label: string }[] = [
  { id: "pendientes", label: "Pendientes" },
  { id: "pospuestas", label: "Pospuestas" },
  { id: "resueltas", label: "Resueltas" },
];

function Tabs({ tab, setTab, counts }: { tab: AhoraTab; setTab: (t: AhoraTab) => void; counts: Record<AhoraTab, number> }) {
  return (
    <div role="tablist" aria-label="Ahora" className="flex items-center gap-0.5 rounded-md border bg-card p-0.5">
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          onClick={() => setTab(t.id)}
          className={cn(
            "rounded px-2 py-0.5 text-xs transition-colors",
            tab === t.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label} <span className="ml-0.5 tabular-nums">{counts[t.id]}</span>
        </button>
      ))}
    </div>
  );
}

const untilLabel = (iso: string | null) =>
  iso
    ? "hasta " + new Date(iso).toLocaleString("es", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "sin fecha";

function ClosedList({ items, kind, empty, refresh }: { items: Item[]; kind: "snoozed" | "resolved"; empty: string; refresh: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reopen = async (id: string) => {
    setBusy(id);
    setError(null);
    try { await api.itemAction(id, { action: "reopen" }); refresh(); } catch { setError("No se pudo completar la acción."); } finally { setBusy(null); }
  };
  if (items.length === 0) {
    return <div className="flex flex-1 items-center justify-center text-muted-foreground">{empty}</div>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[860px] flex-col gap-2 px-6 py-5">
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <div className="overflow-hidden rounded-lg border bg-card">
          {items.map((item) => {
            const open = item.url && item.url.startsWith("https://") ? item.url : null;
            return (
              <div key={item.id} className="flex h-9 items-center gap-3 border-b px-3 last:border-b-0 hover:bg-accent">
                <button
                  type="button"
                  disabled={!open}
                  title={open ? "Abrir original" : undefined}
                  onClick={() => open && void openExternal(open)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
                >
                  <span className="w-[132px] shrink-0 truncate text-xs text-muted-foreground">{item.source}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {item.message?.author && <span className="mr-1 text-muted-foreground">{item.message.author} ·</span>}
                    <span className="font-medium">{item.title}</span>
                    {item.excerpt && <span className="ml-2 text-muted-foreground">{toPlainText(item.excerpt)}</span>}
                  </span>
                </button>
                {kind === "resolved" && item.repliedAt && <Tag tone="ok">Respondida</Tag>}
                <span className="shrink-0 text-xs text-muted-foreground">
                  {kind === "snoozed" ? untilLabel(item.snoozedUntil) : `resuelta ${ago(item.closedAt ?? item.waitingSince)}`}
                </span>
                <Button type="button" variant="outline" size="xs" disabled={busy === item.id} onClick={() => void reopen(item.id)}>
                  {kind === "snoozed" ? "Reactivar" : "Reabrir"}
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const toneOf = (t: QueueEntry["reasons"][number]["tone"]): Tone => (t === "urgent" ? "urgent" : t === "ok" ? "ok" : "info");

const RUN_LABEL = { working: "Trabajando…", waiting: "Te pregunta algo", done: "Respondió", failed: "Falló" } as const;

function T3Block({ item, run, state, refresh }: { item: QueueEntry["item"]; run: NonNullable<QueueEntry["item"]["agentRun"]>; state: AppState; refresh: () => void }) {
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
  return (
    <div className="rounded-md border bg-background/60 p-3">
      <div className="flex items-center gap-2 text-xs">
        <StatusIcon status={run.status} />
        <span className="font-medium">{RUN_LABEL[run.status]}</span>
        <span className="text-muted-foreground">T3 · {run.projectName} · {ago(run.startedAt)}</span>
        <button type="button" onClick={() => openExternal(run.url)} className="ml-auto inline-flex items-center gap-1 text-info hover:underline">Abrir en T3<ExternalLink className="size-3" /></button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
        {run.status === "working" ? (
          <Button type="button" variant="ghost" size="xs" disabled title="T3 está trabajando">Volver a enviar</Button>
        ) : (
          <Button type="button" variant="ghost" size="xs" onClick={() => setResend(true)}>Volver a enviar</Button>
        )}
        {confirm ? (
          <span className="inline-flex items-center gap-1">
            <span className="text-muted-foreground">¿Quitar la sesión de este ítem? Seguirá en T3.</span>
            <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void clear()}>Sí, quitar</Button>
            <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setConfirm(false)}>No</Button>
          </span>
        ) : (
          <Button type="button" variant="ghost" size="xs" onClick={() => setConfirm(true)}>Quitar</Button>
        )}
      </div>
      {resend && <SendToT3 item={item} state={state} open={resend} onOpenChange={setResend} onSent={refresh} />}
      {run.reply && (
        <div className="mt-2">
          <div className={cn("whitespace-pre-wrap text-foreground/90", !open && "line-clamp-3")}>{run.reply}</div>
          <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 text-xs text-muted-foreground hover:text-foreground">{open ? "Ocultar" : "Ver completa"}</button>
        </div>
      )}
      {run.status === "waiting" && (
        <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer(); }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Responder a T3…" aria-label="Responder a T3" />
          <Button type="submit" variant="outline" disabled={busy || !text.trim()}>Responder</Button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-urgent">{error}</p>}
    </div>
  );
}

function Hero({ entry, ctl, state, refresh }: { entry: QueueEntry; ctl: QueueCtl; state: AppState; refresh: () => void }) {
  const { item, reasons } = entry;
  const run = item.agentRun;
  const message = item.message ?? null;
  const [sendOpen, setSendOpen] = useState(false);
  const [t3Open, setT3Open] = useState(false);

  // Editable draft, saved (debounced) with itemAction draft. Nothing here sends anything.
  const [draft, setDraft] = useState(item.draft ?? "");
  const saved = useRef(item.draft ?? "");
  const latest = useRef(draft);
  latest.current = draft;
  const persist = (value: string) => {
    if (value === saved.current) return;
    saved.current = value;
    void api.itemAction(item.id, { action: "draft", draft: value });
  };
  useEffect(() => {
    const t = setTimeout(() => persist(draft), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  useEffect(() => () => persist(latest.current), []); // eslint-disable-line react-hooks/exhaustive-deps

  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const account = message ? state.accounts.find((a) => a.id === message.accountId) : undefined;
  const connector = account ? state.connectors.find((c) => c.kind === account.kind) : undefined;
  const asBot = connector?.sendsAs === "bot";
  const destination = `${item.source}${asBot ? " como el bot" : ""}`;
  const original = message?.url || item.url;
  const text = draft.trim();

  const generate = async () => {
    setDrafting(true);
    setError(null);
    try {
      const it = await api.generateDraft(item.id);
      const next = it.draft ?? "";
      saved.current = next; // the core already stored it
      setDraft(next);
    } catch { setError("No se pudo redactar con IA."); } finally { setDrafting(false); }
  };

  const send = async () => {
    if (sending || !text) return;
    setSending(true);
    setError(null);
    try {
      await api.reply(item.id, text);
      setSendOpen(false);
      refresh(); // the item leaves Ahora once the core marks it done
    } catch {
      setError("No se pudo enviar la respuesta. No se envió nada.");
      setSendOpen(false);
    } finally { setSending(false); }
  };

  const draftBtn = (
    <Button variant="outline" disabled={!state.ai.ready || drafting} onClick={generate}>
      <Sparkles />{drafting ? "Redactando…" : "Redactar con IA"}
    </Button>
  );

  return (
    <article className="overflow-hidden rounded-lg border bg-card">
      <div className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {message?.author && <span className="font-medium text-foreground">{message.author}</span>}
          <span className={message?.author ? undefined : "font-medium text-foreground"}>{message?.author ? `· ${item.source}` : item.source}</span>
          <span>· {ago(item.waitingSince)}</span>
          {message && original && (
            <button type="button" onClick={() => void openExternal(original)} className="ml-auto inline-flex items-center gap-1 text-info hover:underline">Abrir original<ExternalLink className="size-3" /></button>
          )}
        </div>
        <h2 className="text-lg leading-snug font-semibold tracking-[-0.01em]">{item.title}</h2>
        <div className="flex flex-wrap gap-1.5">
          {reasons.map((r) => <Tag key={r.label} tone={toneOf(r.tone)}>{r.label}</Tag>)}
        </div>
        {item.excerpt && <MessageText text={item.excerpt} className="text-foreground/85" />}
        {message && <Conversation itemId={item.id} />}
        {run && <T3Block item={item} run={run} state={state} refresh={refresh} />}

        {(message || item.draft !== null) && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <label htmlFor="reply" className="text-xs font-medium text-muted-foreground">Respuesta</label>
              {message && (
                <span className="ml-auto">
                  {state.ai.ready ? draftBtn : (
                    <span title="Elige una IA en Ajustes">{draftBtn}</span>
                  )}
                </span>
              )}
            </div>
            <Textarea id="reply" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={message ? "Escribe tu respuesta o pídele un borrador a la IA…" : undefined} />
            <span className="text-[11px] text-muted-foreground">Borrador: nunca se envía solo</span>
            {asBot && (
              <span className="flex items-center gap-1.5 text-xs text-urgent"><TriangleAlert className="size-3.5" />Se enviará como el bot, no como tú.</span>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
      </div>

      <div className="flex items-center gap-2 border-t bg-background/40 px-5 py-2.5">
        {message && (
          <>
            <Button disabled={!text || sending} onClick={() => setSendOpen(true)}>Responder en {destination}</Button>
            <Dialog open={sendOpen} onOpenChange={setSendOpen}>
              <DialogContent className="sm:max-w-[480px]">
                <DialogHeader>
                  <DialogTitle>Responder en {destination}</DialogTitle>
                  <DialogDescription>No se envía nada hasta que pulses Enviar.</DialogDescription>
                </DialogHeader>
                {asBot && <p className="flex items-center gap-1.5 text-xs text-urgent"><TriangleAlert className="size-3.5" />Aparecerá como el bot, no como tú.</p>}
                <div className="max-h-60 overflow-y-auto rounded-md border bg-background/60 p-2 whitespace-pre-wrap">{text}</div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setSendOpen(false)}>Cancelar</Button>
                  <Button disabled={sending} onClick={send} autoFocus>{sending ? "Enviando…" : "Enviar"}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        )}
        {!run && <Button variant="outline" onClick={() => setT3Open(true)}>Enviar a T3</Button>}
        {t3Open && <SendToT3 item={item} state={state} open={t3Open} onOpenChange={setT3Open} onSent={refresh} />}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" onClick={() => ctl.setSnoozeOpen(true)}><Clock />Posponer <Kbd className="ml-1">P</Kbd></Button>
          <SnoozeDialog ctl={ctl} />
          <Button variant="outline" onClick={ctl.done}><Check className="text-success" />Hecho <Kbd className="ml-1">D</Kbd></Button>
        </div>
      </div>
    </article>
  );
}

function SnoozeDialog({ ctl }: { ctl: QueueCtl }) {
  const options: { label: string; until: () => string }[] = [
    { label: "1 hora", until: () => new Date(Date.now() + 3600_000).toISOString() },
    { label: "Mañana 9:00", until: tomorrowAt9 },
  ];
  return (
    <Dialog open={ctl.snoozeOpen} onOpenChange={ctl.setSnoozeOpen}>
      <DialogContent className="sm:max-w-[320px]" onKeyDown={(e) => {
        const i = Number(e.key);
        if (i >= 1 && i <= options.length) { e.preventDefault(); ctl.snooze(options[i - 1]!.until()); }
      }}>
        <DialogHeader>
          <DialogTitle>Posponer</DialogTitle>
          <DialogDescription>Vuelve a aparecer en Ahora a esa hora.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          {options.map((o, i) => (
            <Button key={o.label} variant="outline" className="justify-start" autoFocus={i === 0} onClick={() => ctl.snooze(o.until())}>
              {o.label}<Kbd className="ml-auto">{i + 1}</Kbd>
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
