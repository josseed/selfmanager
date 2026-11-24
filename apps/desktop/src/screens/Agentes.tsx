import { ExternalLink } from "lucide-react";
import type { AppState } from "../api";
import { ago } from "../util";
import { openExternal } from "@/lib/open";
import { PageHeader } from "@/components/PageHeader";
import { StatusIcon } from "@/components/StatusIcon";
import { Button } from "@/components/ui/button";

const STATUS_LABEL = { working: "Trabajando", waiting: "Te espera", done: "Terminó", failed: "Falló" } as const;

export function Agentes({ state }: { state: AppState }) {
  const { projects, sessions } = state.agents;
  const byProject = projects.map((p) => ({
    p,
    list: sessions.filter((s) => s.projectId === p.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  }));
  return (
    <>
      <PageHeader title="Agentes" meta={sessions.length > 0 ? sessions.length : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6 px-6 py-5">
          {state.agents.error && <p className="text-xs text-urgent">{state.agents.error}</p>}
          {projects.length === 0 && (
            <p className="text-muted-foreground">Este espacio no tiene proyectos de T3. Agrégalos en Ajustes.</p>
          )}
          {byProject.map(({ p, list }) => (
            <section key={p.id} className="flex flex-col gap-1.5">
              <h2 className="flex items-baseline gap-2 px-1 text-xs font-medium">
                {p.name}
                <span className="text-muted-foreground tabular-nums">{list.length}</span>
              </h2>
              <div className="overflow-hidden rounded-lg border bg-card">
                {list.length === 0 && <p className="px-3 py-3 text-center text-xs text-muted-foreground">Sin sesiones</p>}
                {list.map((s) => (
                  <article key={s.id} className="flex items-start gap-3 border-b px-3 py-2.5 last:border-b-0">
                    <span title={STATUS_LABEL[s.status]} className="mt-[3px]"><StatusIcon status={s.status} /></span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate font-medium">{s.title}</span>
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{ago(s.updatedAt)}</span>
                      </div>
                      {s.lastMessage && <div className="line-clamp-2 text-muted-foreground">{s.lastMessage}</div>}
                    </div>
                    <Button variant="ghost" size="xs" onClick={() => openExternal(s.url)}>Abrir en T3<ExternalLink /></Button>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
