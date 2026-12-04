import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type AppState, type QueueEntry } from "./api";
import { Ahora } from "./screens/Ahora";
import { Monitores } from "./screens/Monitores";
import { Agentes } from "./screens/Agentes";
import { Ajustes } from "./screens/Ajustes";
import { Uso } from "./screens/Uso";
import { Inicio } from "./screens/Inicio";
import { Sidebar } from "@/components/Sidebar";
import { CommandPalette } from "@/components/CommandPalette";
import { VIEWS, type View } from "@/views";
import type { AhoraTab, QueueCtl } from "@/lib/queue";
import { notify, setBadge } from "@/lib/native";

function initialView(): View {
  const v = new URLSearchParams(window.location.search).get("view");
  return VIEWS.some((x) => x.id === v) ? (v as View) : "ahora";
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState(false);
  const [view, setView] = useState<View>(initialView);
  const [agentesQuery, setAgentesQuery] = useState<{ q: string; n: number } | undefined>();
  const [palette, setPalette] = useState(() => new URLSearchParams(window.location.search).get("palette") === "1");
  const [selected, setSelected] = useState<string | null>(null);
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const s = await api.state();
      if (alive.current) { setState(s); setError(false); }
    } catch {
      if (alive.current) setError(true);
    }
  }, []);

  // While the core can't be reached (still starting, or blocked by a macOS prompt) keep retrying.
  useEffect(() => {
    if (!error) return;
    const t = setInterval(() => void refresh(), 3000);
    return () => clearInterval(t);
  }, [error, refresh]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { alive.current = false; window.removeEventListener("focus", onFocus); };
  }, [refresh]);

  // Native notifications for new notices (then ack), and the Dock badge.
  const delivered = useRef(new Set<string>());
  useEffect(() => {
    const fresh = (state?.notices ?? []).filter((n) => !delivered.current.has(n.id));
    if (fresh.length === 0) return;
    fresh.forEach((n) => delivered.current.add(n.id));
    void notify(fresh).then(async (handled) => {
      if (!handled) { fresh.forEach((n) => delivered.current.delete(n.id)); return; }
      try { await api.ackNotices(fresh.map((n) => n.id)); } catch { fresh.forEach((n) => delivered.current.delete(n.id)); }
    });
  }, [state?.notices]);
  const badge = state?.badge;
  useEffect(() => { if (badge !== undefined) void setBadge(badge); }, [badge]);

  // Poll fast while T3 is working on something sent from Ahora, slowly otherwise.
  const working = (state?.queue.some((q) => q.item.agentRun?.status === "working") || state?.waiting.some((i) => i.agentRun?.status === "working")) ?? false;
  useEffect(() => {
    const t = setInterval(refresh, working ? 3000 : 15000);
    return () => clearInterval(t);
  }, [refresh, working]);

  const queue = useMemo(() => state?.queue ?? [], [state]);
  const hero = queue.find((q) => q.item.id === selected) ?? queue[0];
  const heroId = hero?.item.id;
  const rest = useMemo(
    () => queue.map((q, i) => ({ q, n: i + 1 })).filter(({ q }) => q.item.id !== heroId),
    [queue, heroId],
  );

  const act = useCallback(async (id: string, body: Parameters<typeof api.itemAction>[1]) => {
    setState((s) => (s ? { ...s, queue: s.queue.filter((q) => q.item.id !== id) } : s));
    setSelected(null);
    setCursorId(null);
    setSnoozeOpen(false);
    try { await api.itemAction(id, body); } finally { void refresh(); }
  }, [refresh]);

  const [tab, setTab] = useState<AhoraTab>("pendientes");
  const ctl: QueueCtl = {
    tab, setTab, hero, rest, cursorId, snoozeOpen, setSnoozeOpen,
    select: (id) => { setSelected(id); setCursorId(null); },
    done: () => { if (heroId) void act(heroId, { action: "done" }); },
    snooze: (until) => { if (heroId) void act(heroId, { action: "snooze", until }); },
    followUp: (action) => { if (heroId) void act(heroId, { action }); },
  };

  useEffect(() => { if (view !== "agentes") setAgentesQuery(undefined); }, [view]);

  const switchSpace = async (id: string) => {
    if (!state || id === state.activeSpaceId) return;
    try { setState(await api.switchSpace(id)); setSelected(null); setCursorId(null); setError(false); } catch { setError(true); }
  };

  // Global keyboard: ⌘K palette and ⌘1-5 views. In Ahora, ⌘↵ in the reply opens the send dialog.
  const latest = useRef({ ctl, view });
  latest.current = { ctl, view };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((o) => !o); return; }
      if (e.metaKey && /^[1-5]$/.test(e.key)) { e.preventDefault(); setView(VIEWS[Number(e.key) - 1]!.id); return; }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const banner = error && (
    <div role="alert" className="border-b border-urgent/30 bg-urgent/10 px-4 py-1.5 text-center text-xs text-urgent">
      No se pudo conectar con el núcleo
    </div>
  );
  if (!state) {
    return (
      <div className="flex h-full flex-col">
        {banner}
        <p className="p-6 text-muted-foreground">{error ? "" : "Cargando…"}</p>
      </div>
    );
  }

  if (state.needsSetup) {
    return (
      <div className="flex h-full flex-col">
        {banner}
        <div className="min-h-0 flex-1"><Inicio state={state} onState={(s) => { setState(s); setView("ahora"); }} /></div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {banner}
      <div className="flex min-h-0 flex-1">
        <Sidebar state={state} view={view} setView={setView} onSwitchSpace={switchSpace} openPalette={() => setPalette(true)} />
        <main className="flex min-w-0 flex-1 flex-col bg-background">
          {view === "ahora" && <Ahora state={state} ctl={ctl} refresh={refresh} />}
          {view === "monitores" && <Monitores state={state} onState={setState} refresh={refresh} />}
          {view === "agentes" && <Agentes state={state} initialQuery={agentesQuery} />}
          {view === "uso" && <Uso key={state.activeSpaceId} />}
          {view === "ajustes" && <Ajustes state={state} onState={setState} />}
        </main>
      </div>
      <CommandPalette open={palette} setOpen={setPalette} state={state} ctl={ctl} setView={setView} onSwitchSpace={switchSpace} openAgentesSearch={(q) => { setAgentesQuery((p) => ({ q, n: (p?.n ?? 0) + 1 })); setView("agentes"); }} />
    </div>
  );
}
