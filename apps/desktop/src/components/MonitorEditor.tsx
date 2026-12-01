import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { api, type AppState, type MonitorView, type Place } from "@/api";
import { kindLabel, kindMark } from "@/util";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Mark } from "@/components/Tag";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";

interface Source { id: string; accountId: string; name: string; kind: string; accountKind: string; accountName: string }

const RULE_EXAMPLE = "Es trabajo para mí si alguien reporta una caída o pide que revise un despliegue. Ignora avisos automáticos y conversaciones donde ya respondió otra persona.";

/** Create or edit a monitor. Sources come from the accounts of the active space; a monitor may mix accounts and connectors. */
export function MonitorEditor({ monitor, state, onClose, onState }: {
  monitor: MonitorView | null; state: AppState; onClose: () => void; onState: (s: AppState) => void;
}) {
  const [name, setName] = useState(monitor?.name ?? "");
  const [rule, setRule] = useState(monitor?.rule ?? "");
  const [notify, setNotify] = useState(monitor?.notify ?? true);
  const [sources, setSources] = useState<Source[]>(() =>
    (monitor?.sources ?? []).map((s) => {
      return { id: s.placeId, accountId: s.accountId, name: s.name, kind: s.placeKind, accountKind: s.accountKind, accountName: s.accountName };
    }),
  );
  const [ignored, setIgnored] = useState<string[]>(monitor?.ignoredBots ?? []);
  const [confirmDel, setConfirmDel] = useState(false);
  const botNames = useMemo(() => [...new Set([...(monitor?.botsSeen ?? []), ...(monitor?.ignoredBots ?? [])])].sort((a, b) => a.localeCompare(b)), [monitor]);
  const [loaded, setLoaded] = useState<Record<string, Place[] | "loading" | "error">>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (accountId: string) => {
    setLoaded((l) => ({ ...l, [accountId]: "loading" }));
    try {
      const places = await api.listPlaces(accountId);
      setLoaded((l) => ({ ...l, [accountId]: places }));
    } catch {
      setLoaded((l) => ({ ...l, [accountId]: "error" }));
    }
  };

  // Editing: fetch places of the accounts already used, to keep each place's real kind.
  useEffect(() => {
    for (const id of new Set(sources.map((s) => s.accountId))) if (state.accounts.some((a) => a.id === id)) void load(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = useMemo(() => new Set(sources.map((s) => s.id)), [sources]);
  const toggle = (p: Place, accountKind: string, accountName: string) =>
    setSources((cur) =>
      cur.some((s) => s.id === p.id)
        ? cur.filter((s) => s.id !== p.id)
        : [...cur, { id: p.id, accountId: p.accountId, name: p.name, kind: p.kind, accountKind, accountName }],
    );

  const kindOf = (s: Source) => {
    const l = loaded[s.accountId];
    return Array.isArray(l) ? (l.find((p) => p.id === s.id)?.kind ?? s.kind) : s.kind;
  };

  const q = query.trim().toLowerCase();
  const valid = name.trim() !== "" && rule.trim() !== "" && sources.length > 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      rule: rule.trim(),
      notify,
      ignoredBots: ignored,
      places: sources.map((s) => ({ id: s.id, accountId: s.accountId, name: s.name, kind: kindOf(s) })),
    };
    try {
      onState(monitor ? await api.updateMonitor(monitor.id, body) : await api.createMonitor(body));
      onClose();
    } catch {
      setError("No se pudo guardar el monitor.");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!monitor) return;
    setBusy(true);
    setError(null);
    try { onState(await api.removeMonitor(monitor.id)); onClose(); } catch { setError("No se pudo eliminar el monitor."); setBusy(false); setConfirmDel(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[600px]" onKeyDown={onSubmitShortcut(() => void save(), !busy && valid)}>
        <DialogHeader>
          <DialogTitle>{monitor ? "Editar monitor" : "Nuevo monitor"}</DialogTitle>
          <DialogDescription>La IA lee cada mensaje nuevo de las fuentes y lo clasifica según tu regla. No responde nada.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Nombre
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Incidentes de producción" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Qué es trabajo para ti
            <Textarea value={rule} rows={4} onChange={(e) => setRule(e.target.value)} placeholder={RULE_EXAMPLE} />
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="size-3.5 accent-[var(--primary)]" />
            Avisarme cuando algo genere trabajo
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">Fuentes</span>
            {sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {sources.map((s) => (
                  <span key={s.id} className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-card pr-1 pl-1.5">
                    <Mark>{kindMark(s.accountKind)}</Mark>
                    <span className="font-medium">{s.name}</span>
                    <span className="text-xs text-muted-foreground">{s.accountName}</span>
                    <button type="button" aria-label={`Quitar ${s.name}`} onClick={() => setSources((c) => c.filter((x) => x.id !== s.id))} className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
                  </span>
                ))}
              </div>
            )}
            {state.accounts.length === 0 ? (
              <p className="text-muted-foreground">Conecta una cuenta en Ajustes para elegir fuentes.</p>
            ) : (
              <div className="rounded-md border">
                <Input className="rounded-b-none border-0 border-b" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar canal, bandeja o etiqueta…" aria-label="Buscar fuente" />
                <div className="max-h-48 overflow-y-auto">
                  {state.accounts.map((a) => {
                    const l = loaded[a.id];
                    const places = Array.isArray(l) ? l.filter((p) => q === "" || p.name.toLowerCase().includes(q)) : [];
                    return (
                      <div key={a.id} className="border-b last:border-b-0">
                        <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                          <Mark>{kindMark(a.kind)}</Mark>
                          <span>{kindLabel(a.kind)} · {a.name}</span>
                          {l === undefined && <Button variant="ghost" size="xs" className="ml-auto" onClick={() => void load(a.id)}>Cargar lugares</Button>}
                          {l === "loading" && <span className="ml-auto">Cargando…</span>}
                          {l === "error" && <Button variant="ghost" size="xs" className="ml-auto text-urgent" onClick={() => void load(a.id)}>Error · reintentar</Button>}
                        </div>
                        {Array.isArray(l) && places.length === 0 && <p className="px-2 pb-1.5 pl-9 text-xs text-muted-foreground">{l.length === 0 ? "Sin lugares." : "Sin coincidencias."}</p>}
                        {places.map((p) => (
                          <label key={p.id} className="flex cursor-default items-center gap-2 px-2 py-1 pl-9 text-[13px] hover:bg-accent">
                            <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p, a.kind, a.name)} className="size-3.5 accent-[var(--primary)]" />
                            {p.name}
                          </label>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {botNames.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">Bots ignorados</span>
              <p className="text-xs text-muted-foreground">El monitor lee lo que publican los bots en el canal; marca los que solo meten ruido.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {botNames.map((b) => (
                  <label key={b} className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" checked={ignored.includes(b)} onChange={(e) => setIgnored((cur) => e.target.checked ? [...cur, b] : cur.filter((x) => x !== b))} className="size-3.5 accent-[var(--primary)]" />
                    {b}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <DialogFooter className="sm:items-center">
          {monitor && (confirmDel ? (
            <span className="mr-auto flex items-center gap-1">
              <span className="text-xs text-muted-foreground">¿Eliminar este monitor?</span>
              <Button variant="outline" size="xs" disabled={busy} onClick={remove}>Sí, eliminar</Button>
              <Button variant="ghost" size="xs" onClick={() => setConfirmDel(false)}>No</Button>
            </span>
          ) : (
            <Button variant="ghost" size="xs" className="mr-auto text-muted-foreground" onClick={() => setConfirmDel(true)}>Eliminar monitor</Button>
          ))}
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button disabled={busy || !valid} onClick={save}>{monitor ? "Guardar" : "Crear monitor"}<Kbd className="ml-1">⌘↵</Kbd></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
