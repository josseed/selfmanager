import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "../api";
import type { ThreadRes } from "../api";
import { ago } from "../util";
import { cn } from "@/lib/utils";
import { MessageText } from "./MessageText";
import { MessageImages } from "./MessageImages";

/** The item whose conversation is shown (its images are read through it). */
const ItemId = createContext("");

type Msg = ThreadRes["messages"][number];
interface Cached { t: ThreadRes; at: number }

const cache = new Map<string, Cached>(); // per item id + newest message id, in memory
const RECENT = 3; // replies shown before "Ver N respuestas anteriores"
const FLAT_VISIBLE = 6;
const PALETTE = ["#7c5cbf", "#2f8f6f", "#c0703a", "#3a8fc0", "#b8527a", "#8a8f2f"];

const tail = (s: string) => s.slice(s.lastIndexOf(":") + 1);
const initials = (name: string) => (name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? "").join("") || "?").toUpperCase();
const colorOf = (name: string) => PALETTE[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length];
const hhmm = (iso: string) => { const d = new Date(iso); return Number.isNaN(+d) ? "" : d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }); };

function Avatar({ m, small }: { m: Msg; small?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn("grid shrink-0 place-items-center font-semibold", m.mine ? "bg-primary text-primary-foreground" : "text-white", small ? "size-6 rounded-md text-[10.5px]" : "size-8 rounded-[7px] text-xs")}
      style={m.mine ? undefined : { background: colorOf(m.author) }}
    >{initials(m.author)}</div>
  );
}

function Bubble({ m, small, focus, children }: { m: Msg; small?: boolean; focus?: boolean; children?: ReactNode }) {
  const [full, setFull] = useState(false);
  const itemId = useContext(ItemId);
  const long = m.text.length > (small ? 280 : 420) || m.text.split("\n").length > (small ? 4 : 6);
  return (
    <div className={cn("grid gap-2.5", small ? "grid-cols-[24px_1fr] py-2" : "grid-cols-[32px_1fr] px-3.5 py-3", small && m.mine && "-ml-2.5 rounded-lg bg-primary/10 px-2.5", focus && !m.mine && "bg-accent/40")}>
      <Avatar m={m} small={small} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-1.5 text-xs">
          <span className="font-semibold text-foreground">{m.author}</span>
          {m.mine && <span className="rounded-full border border-primary/60 px-1.5 text-[9.5px] text-primary">tú</span>}
          {m.bot && <span className="rounded-full border px-1.5 text-[9.5px] text-muted-foreground">bot</span>}
          <span className="text-[11.5px] text-muted-foreground">{hhmm(m.at)} · {ago(m.at)}</span>
        </div>
        {m.text.trim() && (
          <div className={cn(!full && long && (small ? "line-clamp-4" : "line-clamp-6"))}>
            <MessageText text={m.text} className="text-foreground/90" />
          </div>
        )}
        <MessageImages itemId={itemId} files={m.files} />
        {long && (
          <button type="button" onClick={() => setFull((v) => !v)} className="mt-1 text-xs text-info hover:underline">{full ? "Ver menos" : "Ver completo"}</button>
        )}
        {children}
      </div>
    </div>
  );
}

/** Id of the first message from others after your last message (only when there is one and you wrote before). */
function separatorId(msgs: Msg[]): string | null {
  const last = msgs.map((m) => !!m.mine).lastIndexOf(true);
  if (last < 0) return null;
  return msgs.slice(last + 1).find((m) => !m.mine)?.id ?? null;
}

const Sep = () => (
  <div className="my-1 flex items-center gap-2 text-[10.5px] text-warning" role="separator">
    nuevo desde que respondiste<span className="h-px flex-1 bg-warning/45" />
  </div>
);

/**
 * The conversation around an item's message, loaded lazily and cached per item + newest message
 * (a new message seen by the monitors changes `lastMessageId` and reads it again). `children` (the reply box) go inside the card.
 */
export function Conversation({ itemId, version = 0, lastMessageId = "", thread = false, children }: {
  itemId: string; version?: number; lastMessageId?: string; thread?: boolean; children?: ReactNode;
}) {
  const key = `${itemId}|${lastMessageId}`;
  const [data, setData] = useState<Cached | null>(cache.get(key) ?? null);
  const [loading, setLoading] = useState(!cache.has(key));
  const [failed, setFailed] = useState(false);
  const [older, setOlder] = useState(false);
  const [flatAll, setFlatAll] = useState(false);
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const t = await api.thread(itemId);
      const c = { t, at: Date.now() };
      cache.set(key, c);
      setData(c);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, [itemId, key]);

  useEffect(() => {
    const c = cache.get(key);
    if (c) { setData(c); setLoading(false); } else void load();
  }, [key, load]);
  // A reply was sent from here: read the conversation again (the new message is in it).
  useEffect(() => { if (version > 0) void load(); }, [version, load]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []); // "actualizado hace X"

  const t = data?.t;
  const msgs = t?.messages ?? [];
  const where = msgs.find((m) => m.where)?.where ?? "";
  const root = thread ? msgs.find((m) => tail(m.id) === tail(m.threadKey)) : undefined;
  const replies = root ? msgs.filter((m) => m !== root) : [];
  const split = !!root && replies.length > 0;
  const sep = separatorId(split ? replies : msgs);

  const hidden = older ? 0 : Math.max(0, replies.length - RECENT);
  const shownReplies = replies.slice(hidden);
  const flatHidden = flatAll ? 0 : Math.max(0, msgs.length - FLAT_VISIBLE);
  const names = [...new Set(replies.map((m) => (m.mine ? "tú" : m.author)))];
  const lastReply = replies[replies.length - 1];

  return (
    <ItemId.Provider value={itemId}>
    <section className="overflow-hidden rounded-lg border bg-background/40" aria-label="Conversación">
      <div className="flex items-center gap-2 border-b bg-foreground/[0.03] px-3.5 py-2 text-[11.5px] text-muted-foreground">
        <h3 className="font-normal">{where}</h3>
        <span>·</span>
        <span>{split ? "mensaje + hilo" : "conversación"}</span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            aria-label="Actualizar conversación"
            className="inline-flex items-center gap-1 transition-colors hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
            {data && <span>actualizado {ago(new Date(data.at).toISOString())}</span>}
          </button>
        </span>
      </div>
      {loading && !data && (
        <div className="flex flex-col gap-2 p-3.5" aria-busy="true">
          {[60, 85, 45].map((w) => <div key={w} className="h-3 animate-pulse rounded bg-muted" style={{ width: `${w}%` }} />)}
        </div>
      )}
      {failed && (
        <p className="px-3.5 py-2 text-xs text-muted-foreground">
          No se pudo cargar la conversación.{" "}
          <button type="button" onClick={() => void load()} className="text-info hover:underline">Reintentar</button>
        </p>
      )}
      {t?.gone && !failed && (
        <p className="px-3.5 py-2 text-xs text-muted-foreground">{t.gone} La conversación se cerró sola; abajo queda la copia que se guardó.</p>
      )}
      {data && msgs.length === 0 && !failed && <p className="px-3.5 py-2 text-xs text-muted-foreground">Sin mensajes.</p>}

      {data && split && root && (
        <>
          <Bubble m={root} focus={root.id === t!.focusId} />
          <div className="mr-3.5 ml-[30px] border-l-2 pb-2 pl-[22px]">
            <div className="-ml-[22px] mt-0.5 mb-1 pl-[22px] text-[11.5px] text-muted-foreground">
              💬 <b className="font-medium text-foreground">{replies.length} {replies.length === 1 ? "respuesta" : "respuestas"}</b>
              {names.length > 0 && <> · {names.slice(0, 3).join(", ")}{names.length > 3 ? "…" : ""}</>}
              {lastReply && <> · última {ago(lastReply.at)}</>}
            </div>
            {hidden > 0 && (
              <button type="button" onClick={() => setOlder(true)} className="my-1.5 flex items-center text-xs text-muted-foreground hover:text-foreground">
                <span className="rounded-full border px-2.5 py-px">Ver {hidden} {hidden === 1 ? "respuesta anterior" : "respuestas anteriores"}</span>
              </button>
            )}
            {shownReplies.map((m) => (
              <div key={m.id}>
                {m.id === sep && <Sep />}
                <Bubble m={m} small focus={m.id === t!.focusId} />
              </div>
            ))}
          </div>
        </>
      )}

      {data && !split && msgs.length > 0 && (
        <div className="flex flex-col">
          {flatHidden > 0 && (
            <button type="button" onClick={() => setFlatAll(true)} className="border-b px-3.5 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground">
              Ver {flatHidden} {flatHidden === 1 ? "anterior" : "anteriores"}
            </button>
          )}
          {msgs.slice(flatHidden).map((m) => (
            <div key={m.id} className="border-b last:border-b-0">
              {m.id === sep && <div className="px-3.5"><Sep /></div>}
              <Bubble m={m} focus={m.id === t!.focusId} />
            </div>
          ))}
        </div>
      )}

      {children && <div className={cn("mt-1 mr-3.5 mb-3.5", split ? "ml-[30px]" : "ml-3.5")}>{children}</div>}
    </section>
    </ItemId.Provider>
  );
}
