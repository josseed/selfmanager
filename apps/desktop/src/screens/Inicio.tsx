import { useState } from "react";
import { api, type AiChoice, type AppState } from "../api";
import { Button } from "@/components/ui/button";
import { SPACE_COLORS, SpaceFields, type SpaceDraft } from "@/components/SpaceForm";
import { AiSelect, AiLoginHint } from "@/components/AiSelect";
import { T3Status } from "@/components/T3Status";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import { isSubmitShortcut, onSubmitShortcut } from "@/lib/submitShortcut";

/** "Primer inicio": one calm screen — T3 status, first space, and the T3 projects that belong to it. */
export function Inicio({ state, onState }: { state: AppState; onState: (s: AppState) => void }) {
  const [draft, setDraft] = useState<SpaceDraft>({ name: "", letter: "", color: SPACE_COLORS[0]! });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [aiPick, setAiPick] = useState<AiChoice | null>(state.ai.appDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t3 } = state.tools;
  const unassigned = state.agents.unassigned;
  const ready = draft.name.trim() !== "" && draft.letter !== "";

  const run = async (fn: () => Promise<AppState>) => {
    setBusy(true);
    setError(null);
    try { onState(await fn()); } catch { setError("No se pudo completar. Inténtalo de nuevo."); } finally { setBusy(false); }
  };

  const create = () => run(async () => {
    let s = await api.createSpace({ name: draft.name.trim(), letter: draft.letter, color: draft.color });
    for (const id of picked) s = await api.assignProject(id, true);
    const cur = state.ai.appDefault;
    if (aiPick && (aiPick.provider !== cur?.provider || aiPick.account !== cur?.account)) s = await api.setAiChoice("app", aiPick);
    return s;
  });

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[520px] flex-col gap-7 px-6 py-14" onKeyDown={onSubmitShortcut(() => void create(), ready && !busy)}>
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-[-0.01em]">Bienvenido a Self Manager</h1>
          <p className="text-muted-foreground">Empecemos con un espacio: un lugar para lo que atiendes en una parte de tu vida.</p>
        </header>

        <section className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium">T3 Code</h2>
          <div className="rounded-lg border bg-card px-3 py-2.5"><T3Status t3={t3} /></div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium">Tu primer espacio</h2>
          <div className="rounded-lg border bg-card p-3"><SpaceFields autoFocus value={draft} onChange={setDraft} /></div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium">Proyectos de T3 para este espacio</h2>
          {state.agents.error && <p className="text-xs text-urgent">{state.agents.error}</p>}
          <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">
            {unassigned.length === 0 && <p className="px-3 py-2.5 text-muted-foreground">{t3.installed ? "No hay proyectos de T3 sin asignar." : "Aparecerán aquí cuando instales T3 Code."}</p>}
            {unassigned.map((p) => (
              <label key={p.id} className={cn("flex cursor-default items-baseline gap-3 px-3 py-2 hover:bg-accent/50")}>
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} className="translate-y-[2px] accent-[var(--primary)]" />
                <span className="font-medium">{p.name}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{p.path}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Es opcional: puedes cambiarlo después en Ajustes.</p>
        </section>

        {state.ai.providers.some((p) => p.installed) && (
          <section className="flex flex-col gap-2">
            <h2 className="text-[13px] font-medium">IA <span className="font-normal text-muted-foreground">· opcional</span></h2>
            <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
              <AiSelect label="IA por defecto en la app" ai={state.ai} value={aiPick} onChange={setAiPick} />
              <AiLoginHint ai={state.ai} />
            </div>
            <p className="text-xs text-muted-foreground">Usa tu Claude Code o Codex ya instalado. Puedes saltarte este paso y elegirla después en Ajustes.</p>
          </section>
        )}

        {error && <p role="alert" className="text-xs text-urgent">{error}</p>}
        <div className="flex items-center gap-3">
          <Button disabled={!ready || busy} onClick={create}>Crear espacio<Kbd className="ml-1">⌘↵</Kbd></Button>
          <Button variant="ghost" disabled={busy} onClick={() => run(api.loadDemo)}>Probar con datos de ejemplo</Button>
        </div>
      </div>
    </div>
  );
}
