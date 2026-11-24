import type { AppState } from "../api";
import { kindLabel, kindMark } from "../util";
import { PageHeader } from "@/components/PageHeader";
import { Mark, Tag } from "@/components/Tag";

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card [&>*]:border-b [&>*:last-child]:border-b-0">{children}</div>
    </section>
  );
}

export function Ajustes({ state, space }: { state: AppState; space: string }) {
  const t3 = state.tools.t3;
  const empty = (t: string) => <p className="px-3 py-2.5 text-muted-foreground">{t}</p>;
  return (
    <>
      <PageHeader title={`Ajustes del espacio ${space}`} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-6">
          <Section title="Cuentas conectadas" hint="Las usas en Ahora y en tus monitores.">
            {state.accounts.length === 0 && empty("No hay cuentas conectadas.")}
            {state.accounts.map((a) => (
              <div key={a.id} className="flex items-center gap-2.5 px-3 py-2">
                <Mark>{kindMark(a.kind)}</Mark>
                <span className="font-medium">{kindLabel(a.kind)}</span>
                <span className="text-muted-foreground">{a.name}</span>
              </div>
            ))}
          </Section>

          <Section title="Proyectos de T3 en este espacio" hint="Solo estos aparecen en Agentes.">
            {state.agents.projects.length === 0 && empty("Ninguno.")}
            {state.agents.projects.map((p) => (
              <div key={p.id} className="flex items-baseline gap-3 px-3 py-2">
                <span className="font-medium">{p.name}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{p.path}</span>
              </div>
            ))}
          </Section>

          <Section title="En tu Mac" hint="Común a todos los espacios">
            <Row k="T3 Code">
              {t3.installed ? <Tag tone="ok">{t3.running ? "Detectado" : "Instalado"}</Tag> : <Tag tone="muted">No detectado</Tag>}
              <span className="text-muted-foreground">
                {t3.running ? "servidor local respondiendo" : "sin servidor local"}
                {t3.version ? ` · v${t3.version}` : ""}{t3.detail ? ` · ${t3.detail}` : ""}
              </span>
            </Row>
            <Row k="API key de Claude"><span>Se configura en la fase 2</span></Row>
            <Row k="Enviar mensajes"><span>Solo cuando tú aprietas «Enviar». Nunca responde solo.</span></Row>
          </Section>
          <div className="px-1 text-xs text-muted-foreground">Open source · MIT</div>
        </div>
      </div>
    </>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <span className="w-36 shrink-0 text-muted-foreground">{k}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
