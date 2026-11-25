import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type AppState, type QueueEntry } from "./api";
import { Ahora } from "./screens/Ahora";
import { Monitores } from "./screens/Monitores";
import { Agentes } from "./screens/Agentes";
import { Ajustes } from "./screens/Ajustes";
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
  const working = state?.queue.some((q) => q.item.agentRun?.status === "working") ?? false;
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
  };

  const switchSpace = async (id: string) => {
    if (!state || id === state.activeSpaceId) return;
    try { setState(await api.switchSpace(id)); setSelected(null); setCursorId(null); setError(false); } catch { setError(true); }
  };

  // Global keyboard: ⌘K palette, ⌘1-4 views, and (in Ahora) J/K/Enter/D/P.
  const latest = useRef({ ctl, view });
  latest.current = { ctl, view };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((o) => !o); return; }
      if (e.metaKey && /^[1-4]$/.test(e.key)) { e.preventDefault(); setView(VIEWS[Number(e.key) - 1]!.id); return; }
      const { ctl: c, view: v } = latest.current;
      if (v !== "ahora" || c.tab !== "pendientes" || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"],[role="menu"]')) return;
      const k = e.key.toLowerCase();
      const ids = c.rest.map(({ q }) => q.item.id);
      const idx = c.cursorId ? ids.indexOf(c.cursorId) : -1;
      if (k === "j" || k === "arrowdown") {
        if (ids.length) { e.preventDefault(); setCursorId(ids[Math.min(ids.length - 1, idx + 1)]!); }
      } else if (k === "k" || k === "arrowup") {
        if (ids.length) { e.preventDefault(); setCursorId(ids[Math.max(0, idx - 1)]!); }
      } else if (k === "enter") {
        const t = e.target as HTMLElement;
        if (c.cursorId && t.tagName !== "BUTTON" && t.tagName !== "A") { e.preventDefault(); c.select(c.cursorId); }
      } else if (k === "d") c.done();
      else if (k === "p" && c.hero) { e.preventDefault(); c.setSnoozeOpen(true); }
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
          {view === "monitores" && <Monitores state={state} onState={setState} />}
          {view === "agentes" && <Agentes state={state} />}
          {view === "ajustes" && <Ajustes state={state} onState={setState} />}
        </main>
      </div>
      <CommandPalette open={palette} setOpen={setPalette} state={state} ctl={ctl} setView={setView} onSwitchSpace={switchSpace} />
    </div>
  );
}
