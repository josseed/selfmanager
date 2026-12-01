import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "../api";
import type { ThreadRes } from "../api";
import { ago } from "../util";
import { cn } from "@/lib/utils";
import { MessageText } from "./MessageText";

const cache = new Map<string, ThreadRes>(); // per item id, in memory
const VISIBLE = 6;

/** The conversation around an item's message, loaded lazily and cached per item. */
export function Conversation({ itemId, version = 0 }: { itemId: string; version?: number }) {
  const [data, setData] = useState<ThreadRes | null>(cache.get(itemId) ?? null);
  const [loading, setLoading] = useState(!cache.has(itemId));
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const t = await api.thread(itemId);
      cache.set(itemId, t);
      setData(t);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, [itemId]);

  useEffect(() => { if (!cache.has(itemId)) void load(); }, [itemId, load]);
  // A reply was sent from here: read the conversation again (the new message is in it).
  useEffect(() => { if (version > 0) void load(); }, [version, load]);

  const msgs = data?.messages ?? [];
  const hidden = all ? 0 : Math.max(0, msgs.length - VISIBLE);
  const shown = hidden ? msgs.slice(hidden) : msgs;

  return (
    <section className="flex flex-col gap-1.5" aria-label="Conversación">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Conversación</h3>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Actualizar conversación"
          className="text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
        ><RefreshCw className={cn("size-3", loading && "animate-spin")} /></button>
      </div>
      {loading && !data && (
        <div className="flex flex-col gap-2 py-1" aria-busy="true">
          {[60, 85, 45].map((w) => <div key={w} className="h-3 animate-pulse rounded bg-muted" style={{ width: `${w}%` }} />)}
        </div>
      )}
      {failed && (
        <p className="text-xs text-muted-foreground">
          No se pudo cargar la conversación.{" "}
          <button type="button" onClick={() => void load()} className="text-info hover:underline">Reintentar</button>
        </p>
      )}
      {data && msgs.length === 0 && !failed && <p className="text-xs text-muted-foreground">Sin mensajes.</p>}
      {data && msgs.length > 0 && (
        <div className="flex flex-col rounded-md border bg-background/40">
          {hidden > 0 && (
            <button type="button" onClick={() => setAll(true)} className="border-b px-3 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground">
              Ver {hidden} {hidden === 1 ? "anterior" : "anteriores"}
            </button>
          )}
          {shown.map((m) => (
            <div key={m.id} className={cn("border-b border-l-2 px-3 py-2 last:border-b-0", m.id === data.focusId ? "border-l-primary bg-accent/50" : "border-l-transparent")}>
              <div className="flex items-baseline gap-2 text-xs">
                <span className="font-medium text-foreground">{m.author}</span>
                <span className="text-muted-foreground">{ago(m.at)}</span>
              </div>
              <MessageText text={m.text} className="text-foreground/90" />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
