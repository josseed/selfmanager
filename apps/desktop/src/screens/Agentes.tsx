import { ExternalLink } from "lucide-react";
import type { AgentSession, AppState } from "../api";
import { ago } from "../util";
import { PageHeader } from "@/components/PageHeader";
import { StatusIcon } from "@/components/StatusIcon";

const COLS: { status: AgentSession["status"]; title: string }[] = [
  { status: "waiting", title: "Te esperan" },
  { status: "working", title: "Trabajando" },
  { status: "done", title: "Terminaron" },
  { status: "failed", title: "Fallaron" },
];

export function Agentes({ state }: { state: AppState }) {
  const { projects, sessions } = state.agents;
  const projName = (id: string) => projects.find((p) => p.id === id)?.name ?? "";
  return (
    <>
      <PageHeader title="Agentes" meta={sessions.length > 0 ? sessions.length : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-4 px-6 py-5">
          <p className="text-muted-foreground">
            {projects.length > 0
              ? <>Sesiones de T3 de los proyectos de este espacio: {projects.map((p) => p.name).join(", ")}.</>
              : "No hay proyectos de T3 en este espacio."}
          </p>
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
            {COLS.map((c) => {
              const list = sessions.filter((s) => s.status === c.status).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
              return (
                <section key={c.status} className="flex min-w-0 flex-col gap-2">
                  <h2 className="flex items-center gap-2 px-1 text-xs font-medium">
                    <StatusIcon status={c.status} />
                    {c.title}
                    <span className="text-muted-foreground tabular-nums">{list.length}</span>
                  </h2>
                  {list.length === 0 && <div className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">Nada por aquí</div>}
                  {list.map((s) => (
                    <article key={s.id} className="flex flex-col gap-1.5 rounded-lg border bg-card p-3 transition-colors hover:bg-accent">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate font-medium">{projName(s.projectId)}</span>
                        <span className="ml-auto shrink-0">{ago(s.updatedAt)}</span>
                      </div>
                      <div className="font-medium">{s.title}</div>
                      <div className="line-clamp-3 text-muted-foreground">{s.lastMessage}</div>
                      <a href={s.url} className="inline-flex w-fit items-center gap-1 text-xs text-info hover:underline">Abrir en T3<ExternalLink className="size-3" /></a>
                    </article>
                  ))}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
