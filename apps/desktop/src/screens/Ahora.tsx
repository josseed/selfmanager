import { useEffect, useRef, useState } from "react";
import { Check, Clock, ExternalLink, LoaderCircle, Sparkles, TriangleAlert } from "lucide-react";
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
import { ReasonDialog } from "@/components/ReasonDialog";
import { convMeta, splitAutoClosed } from "@/lib/triage";
import {
  avatarColor, avatarInitial, elapsed, elapsedTitle, filterWaiting, waitCounts, kindLabel, REMINDER, type WaitFilter,
} from "@/lib/waiting";

export function Ahora({ state, ctl, refresh }: { state: AppState; ctl: QueueCtl; refresh: () => void }) {
  const { queue } = state;
  const { hero, rest } = ctl;
  const tabs = <Tabs tab={ctl.tab} setTab={ctl.setTab} counts={{ pendientes: queue.length, esperando: state.waiting.length, pospuestas: state.snoozed.length, resueltas: state.resolved.length }} />;

  // Same header and same content frame on every tab: switching tabs only swaps the list.
  return (
    <>
      <PageHeader title="Ahora" lead={tabs}>
        {state.triage.pending > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" />Analizando {state.triage.pending} {state.triage.pending === 1 ? "conversación" : "conversaciones"}…
          </span>
        )}
        {state.triage.error && (
          <span className="inline-flex items-center gap-1 text-xs text-urgent" title={state.triage.error}>
            <TriangleAlert className="size-3" />Falló el análisis
          </span>
        )}
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6 px-6 py-5">
          {ctl.tab === "esperando" ? (
            <Waiting items={state.waiting} hours={state.followUpHours} refresh={refresh} />
          ) : ctl.tab === "pospuestas" ? (
            <ClosedList items={state.snoozed} kind="snoozed" empty="Nada pospuesto" refresh={refresh} />
          ) : ctl.tab === "resueltas" ? (
            <ClosedList items={state.resolved} kind="resolved" empty="Nada resuelto todavía" refresh={refresh} />
          ) : (
            <>
              {!hero && <Empty icon={<Check className="size-4" />} title="Estás al día" text="No hay nada esperándote en este espacio." />}
              {hero && <Hero key={hero.item.id} entry={hero} ctl={ctl} state={state} refresh={refresh} />}
              {rest.length > 0 && (
                <section>
                  <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">Después <span className="ml-1 tabular-nums">{rest.length}</span></h3>
                  <div role="listbox" aria-label="Después" className="overflow-hidden rounded-lg border bg-card">
                    {rest.map(({ q }) => {
                      const r = q.reasons[0];
                      return (
                        <button
                          key={q.item.id}
                          role="option"
                          aria-selected={false}
                          onClick={() => ctl.select(q.item.id)}
                          className="flex h-9 w-full items-center gap-3 border-b px-3 text-left transition-colors last:border-b-0 hover:bg-accent"
                        >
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
              <AutoClosed items={state.triage.autoClosedToday} refresh={refresh} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** "Se ordenó solo hoy": conversations the AI closed by itself, each with an undo. */
function AutoClosed({ items, refresh }: { items: Item[]; refresh: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [undo, setUndo] = useState<Item | null>(null);
  if (items.length === 0) return null;
  const { visible, hidden } = splitAutoClosed(items, expanded);
  return (
    <section className="rounded-lg border border-dashed p-3">
      <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Se ordenó solo hoy <span className="ml-1 tabular-nums">{items.length}</span></h3>
      <div className="flex flex-col">
        {visible.map((item) => {
          const open = item.url && item.url.startsWith("https://") ? item.url : null;
          const c = item.conversation;
          return (
            <div key={item.id} className="flex items-center gap-2 py-1">
              <button
                type="button"
                disabled={!open}
                title={open ? "Abrir original" : undefined}
                onClick={() => open && void openExternal(open)}
                className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left text-xs disabled:cursor-default"
              >
                <Check className="size-3 shrink-0 self-center text-success" />
                <span className="min-w-0 truncate">
                  {c?.who && <span className="font-medium">{c.who} · </span>}
                  <span>{item.title}</span>
                  {c?.autoClosed && <span className="text-muted-foreground"> — {c.autoClosed.reason}</span>}
                </span>
              </button>
              <Button type="button" variant="ghost" size="xs" onClick={() => setUndo(item)}>Deshacer</Button>
            </div>
          );
        })}
      </div>
      {(hidden > 0 || expanded) && items.length > 4 && (
        <button type="button" onClick={() => setExpanded((e) => !e)} className="mt-1 text-xs text-muted-foreground hover:text-foreground">
          {expanded ? "Ver menos" : `Ver las ${items.length} de hoy`}
        </button>
      )}
      {undo && (
        <ReasonDialog
          open
          onOpenChange={(o) => { if (!o) setUndo(null); }}
          title="Deshacer"
          description="Vuelve a Pendientes. La IA lo usará como ejemplo: sí era trabajo."
          confirm="Deshacer"
          placeholder="Por qué sí era trabajo (opcional)"
          onConfirm={async (reason) => { await api.undoAuto(undo.id, reason); refresh(); }}
        />
      )}
    </section>
  );
}

function Empty({ icon, title, text }: { icon?: React.ReactNode; title: string; text?: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-16 text-center">
      {icon && <div className="mb-2 flex size-9 items-center justify-center rounded-full bg-success/12 text-success">{icon}</div>}
      <h2 className="text-[15px] font-medium">{title}</h2>
      {text && <p className="text-muted-foreground">{text}</p>}
    </div>
  );
}

const TABS: { id: AhoraTab; label: string }[] = [
  { id: "pendientes", label: "Pendientes" },
  { id: "esperando", label: "Esperando a otros" },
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

const FILTERS: { id: WaitFilter; label: string }[] = [
  { id: "todos", label: "Todos" },
  { id: "personas", label: "Personas" },
  { id: "t3", label: "T3" },
];

function Waiting({ items, hours, refresh }: { items: Item[]; hours: number; refresh: () => void }) {
  const [filter, setFilter] = useState<WaitFilter>("todos");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const counts = waitCounts(items);
  const shown = filterWaiting(items, filter);
  const stop = async (id: string) => {
    setBusy(id);
    setError(null);
    try { await api.itemAction(id, { action: "stopWaiting" }); refresh(); } catch { setError("No se pudo completar la acción."); } finally { setBusy(null); }
  };
  return (
    <div className="flex flex-col gap-3">
      {items.length === 0 ? (
        <Empty title="No esperas nada de nadie" />
      ) : (
        <>
          <div className="flex gap-1.5" role="group" aria-label="Filtrar">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                  filter === f.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >{f.label} <span className="ml-0.5 tabular-nums">{counts[f.id]}</span></button>
            ))}
          </div>
          {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
          {shown.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">Nada en este filtro.</p>
          ) : (
            <div className="overflow-hidden rounded-lg border bg-card">
              {shown.map((item) => <WaitingRow key={item.id} item={item} busy={busy === item.id} onStop={() => void stop(item.id)} />)}
            </div>
          )}
        </>
      )}
      <p className="px-1 text-[11px] text-muted-foreground">
        Solo entran tus mensajes que preguntan o piden algo. Plazo: {hours} h hábiles · se cambia en Ajustes.
      </p>
    </div>
  );
}

function WaitingRow({ item, busy, onStop }: { item: Item; busy: boolean; onStop: () => void }) {
  const f = item.followUp;
  const run = item.agentRun;
  if (!f) {
    if (!run) return null;
    return (
      <div className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0">
        <span className="flex size-[26px] shrink-0 items-center justify-center"><StatusIcon status="working" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{item.title}</div>
          <div className="truncate text-xs text-muted-foreground">T3 · {run.projectName} · trabajando {ago(run.startedAt)}</div>
        </div>
        <Button type="button" variant="outline" size="xs" onClick={() => void openExternal(run.url)}>Abrir en T3<ExternalLink /></Button>
      </div>
    );
  }
  const color = avatarColor(f.who);
  const e = elapsed(f.sentAt, f.dueAt);
  const open = item.url && item.url.startsWith("https://") ? item.url : null;
  return (
    <div className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-accent/50">
      <button
        type="button"
        disabled={!open}
        title={open ? "Abrir original" : undefined}
        onClick={() => open && void openExternal(open)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
      >
        <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full text-[11px] font-semibold" style={{ background: `${color}22`, color }}>{avatarInitial(f.who)}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="font-semibold">{f.who}</span>
            <span className="text-muted-foreground">· {kindLabel(f.kind)}</span>
            <Tag>{ago(f.sentAt)}</Tag>
          </span>
          <span className="block truncate text-xs text-muted-foreground">Tú: {toPlainText(f.sentText)}</span>
        </span>
      </button>
      <span className="h-[3px] w-[70px] shrink-0 overflow-hidden rounded-full bg-accent" title={elapsedTitle(e)}>
        <span className="block h-full bg-muted-foreground" style={{ width: `${Math.round(e.fraction * 100)}%` }} />
      </span>
      <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onStop}>Ya no espero</Button>
    </div>
  );
}

function ClosedList({ items, kind, empty, refresh }: { items: Item[]; kind: "snoozed" | "resolved"; empty: string; refresh: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reopen = async (id: string) => {
    setBusy(id);
    setError(null);
    try { await api.itemAction(id, { action: "reopen" }); refresh(); } catch { setError("No se pudo completar la acción."); } finally { setBusy(null); }
  };
  if (items.length === 0) return <Empty title={empty} />;
  return (
    <div className="flex flex-col gap-2">
      <div className="contents">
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
  const [notMineOpen, setNotMineOpen] = useState(false);
  const conv = item.conversation ?? null;
  const monitorName = conv && item.monitorId ? state.monitors.find((m) => m.id === item.monitorId)?.name : undefined;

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
  const f = item.origin === "outgoing" ? item.followUp ?? null : null;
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
          {conv ? (
            <>
              <span className="min-w-0 truncate">{convMeta(item)}</span>
              {conv.status === "te_toca" && <Tag tone="urgent">{monitorName ?? "te toca"}</Tag>}
            </>
          ) : (
            <>
              {message?.author && <span className="font-medium text-foreground">{message.author}</span>}
              <span className={message?.author ? undefined : "font-medium text-foreground"}>{message?.author ? `· ${item.source}` : item.source}</span>
              <span>· {ago(item.waitingSince)}</span>
            </>
          )}
          {message && original && (
            <button type="button" onClick={() => void openExternal(original)} className="ml-auto inline-flex items-center gap-1 text-info hover:underline">Abrir original<ExternalLink className="size-3" /></button>
          )}
        </div>
        <h2 className="text-lg leading-snug font-semibold tracking-[-0.01em]">{item.title}</h2>
        {conv?.why && <p className="border-l-2 pl-3 text-muted-foreground">{conv.why}</p>}
        <div className="flex flex-wrap gap-1.5">
          {f?.status === "respondio" && <Tag tone="ok">{f.reply?.author ?? f.who} respondió</Tag>}
          {f?.status === "vencido" && <Tag tone="urgent">Sin respuesta {ago(f.sentAt)}</Tag>}
          {reasons.filter((r) => !f || (r.tone !== "ok" && !/respondi|sin respuesta/i.test(r.label))).map((r) => <Tag key={r.label} tone={toneOf(r.tone)}>{r.label}</Tag>)}
        </div>
        {f ? <FollowUpBlock f={f} /> : item.excerpt && <MessageText text={item.excerpt} className="text-foreground/85" />}
        {message && !f && <Conversation itemId={item.id} />}
        {run && <T3Block item={item} run={run} state={state} refresh={refresh} />}

        {(message || f || item.draft !== null) && (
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
            <Textarea id="reply" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && message && text && !sending) { e.preventDefault(); setSendOpen(true); }
            }} placeholder={message ? "Escribe tu respuesta o pídele un borrador a la IA…" : undefined} />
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
            <Button disabled={!text || sending} onClick={() => setSendOpen(true)}>Responder en {destination}<Kbd className="ml-1">⌘↵</Kbd></Button>
            <Dialog open={sendOpen} onOpenChange={setSendOpen}>
              <DialogContent className="sm:max-w-[480px]" onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); }
              }}>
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
        {f?.status === "vencido" && (
          <Button variant="outline" onClick={() => { setDraft((d) => (d.trim() ? d : REMINDER)); document.getElementById("reply")?.focus(); }}>Recordar</Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {conv && <Button variant="ghost" className="text-muted-foreground" onClick={() => setNotMineOpen(true)}>No es para mí…</Button>}
          {f && <Button variant="outline" onClick={() => ctl.followUp("keepWaiting")}>Seguir esperando</Button>}
          {f?.status === "vencido" && <Button variant="outline" onClick={() => ctl.followUp("stopWaiting")}>Ya no espero</Button>}
          <Button variant="outline" onClick={() => ctl.setSnoozeOpen(true)}><Clock />Posponer</Button>
          <SnoozeDialog ctl={ctl} />
          {conv && (
            <ReasonDialog
              open={notMineOpen}
              onOpenChange={setNotMineOpen}
              title="No es para mí"
              description="La IA lo usará como ejemplo para no repetirlo."
              confirm="No es para mí"
              placeholder="Por qué no es para ti (opcional)"
              onConfirm={async (reason) => { await api.notMine(item.id, reason); refresh(); }}
            />
          )}
          {f?.status !== "vencido" && <Button variant="outline" onClick={ctl.done}><Check className="text-success" />Hecho</Button>}
        </div>
      </div>
    </article>
  );
}

function Bubble({ who, at, mine, text }: { who: string; at: string; mine?: boolean; text: string }) {
  return (
    <div className={cn("rounded-md px-3 py-2", mine ? "border border-primary/25 bg-primary/14" : "border bg-background/60")}>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium text-foreground">{who}</span>
        <span className="text-muted-foreground">{ago(at)}</span>
      </div>
      <MessageText text={text} className="text-foreground/90" />
    </div>
  );
}

function FollowUpBlock({ f }: { f: NonNullable<Item["followUp"]> }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Bubble mine who="Tú" at={f.sentAt} text={f.sentText} />
      {f.status === "respondio" && f.reply && <Bubble who={f.reply.author} at={f.reply.at} text={f.reply.text} />}
    </div>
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
