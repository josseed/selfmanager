import { useEffect, useState } from "react";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { api, type UsageView } from "../api";
import { PageHeader } from "@/components/PageHeader";
import { openExternal } from "@/lib/open";
import { accountLabel, barScale, dayLabel, formatDuration, formatTokens, formatUsd, modelLabel, providerLabel } from "@/lib/usage";
import { cn } from "@/lib/utils";

const PERIODS = [7, 30, 90] as const;
const PERIOD_KEY = "sm.uso.days";

// Mid-tone hues that read on both the light and the dark background.
const GROUPS: { id: string; label: string; color: string }[] = [
  { id: "analisis", label: "Análisis", color: "#5e6ad2" },
  { id: "temas", label: "Temas", color: "#2a9d8f" },
  { id: "mensajes", label: "Mensajes", color: "#d89b2b" },
  { id: "borradores", label: "Borradores", color: "#d9627d" },
  { id: "busqueda", label: "Búsqueda", color: "#3b9ad9" },
];
const groupColor = (id: string) => GROUPS.find((g) => g.id === id)?.color ?? "#8a8f98";

function loadDays(): number {
  try {
    const v = Number(localStorage.getItem(PERIOD_KEY));
    return (PERIODS as readonly number[]).includes(v) ? v : 30;
  } catch { return 30; }
}

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function Uso() {
  const [days, setDays] = useState<number>(loadDays);
  const [view, setView] = useState<UsageView | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setError(false);
    api.usage(days).then((v) => { if (live) setView(v); }, () => { if (live) setError(true); });
    return () => { live = false; };
  }, [days]);

  const pick = (d: number) => {
    setDays(d);
    try { localStorage.setItem(PERIOD_KEY, String(d)); } catch { /* storage unavailable */ }
  };

  return (
    <>
      <PageHeader title="Uso" meta="Lo que consume la IA de Self Manager">
        <div role="group" aria-label="Periodo" className="flex rounded-md border bg-card p-0.5">
          {PERIODS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => pick(d)}
              className={cn("rounded-[5px] px-2 py-0.5 text-xs transition-colors", days === d ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {d} días
            </button>
          ))}
        </div>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-6 py-6">
          {error && <p role="alert" className="text-xs text-urgent">No se pudo cargar el uso.</p>}
          {!view && !error && <p className="flex items-center gap-2 text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />Cargando…</p>}
          {view && view.totals.calls === 0 && view.userSessions.calls === 0 && <Empty days={days} />}
          {view && view.totals.calls > 0 && <Body view={view} />}
          {view && view.totals.calls === 0 && view.userSessions.calls > 0 && <UserSessions view={view} />}
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            Con una suscripción este costo no se cobra aparte: es el equivalente en API que reportan Claude Code y T3. Codex no informa costo, así que sus llamadas aparecen sin monto.
            Solo se guardan cifras (fecha, operación, modelo, tokens, tiempo), nunca el texto de los mensajes ni de las respuestas, y se borran pasados 90 días.
          </p>
        </div>
      </div>
    </>
  );
}

function Empty({ days }: { days: number }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-10 text-center">
      <p className="font-medium">Todavía no hay uso registrado</p>
      <p className="mt-1 text-muted-foreground">Aquí verás cuánta IA gasta Self Manager a medida que clasifique mensajes, agrupe sesiones o analice temas (últimos {days} días).</p>
    </div>
  );
}

function UserSessions({ view }: { view: UsageView }) {
  const u = view.userSessions;
  if (u.calls === 0) return null;
  return (
    <p className="px-1 text-xs text-muted-foreground">
      Además, creaste {u.calls} {u.calls === 1 ? "sesión nueva" : "sesiones nuevas"} al unir sesiones{u.costUsd > 0 ? ` (${formatUsd(u.costUsd)} hasta ahora)` : ""}. Es trabajo tuyo y no cuenta en estos totales.
    </p>
  );
}

function Body({ view }: { view: UsageView }) {
  const t = view.totals;
  const noCost = t.costUsd === 0;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Costo (equivalente API)" value={noCost ? "—" : formatUsd(t.costUsd)} sub={noCost ? "Sin costo informado" : `Últimos ${view.days} días`} />
        <Tile label="Llamadas" value={String(t.calls)} sub={t.failed > 0 ? `${t.failed} ${t.failed === 1 ? "fallida" : "fallidas"}` : "Sin fallos"} tone={t.failed > 0 ? "urgent" : undefined} />
        <Tile label="Tokens" value={formatTokens(t.inputTokens + t.outputTokens)} sub={`${formatTokens(t.inputTokens)} entrada · ${formatTokens(t.outputTokens)} salida`} />
        <Tile label="Tiempo" value={formatDuration(t.durationMs)} sub="Suma de las llamadas" />
      </div>

      <Chart view={view} />

      <Section title="Por operación">
        <Table
          head={["Operación", "Llamadas", "Tokens", "Tiempo", "Costo"]}
          rows={view.byOperation.map((o) => [
            <span key="n" className="flex items-center gap-2"><Swatch color={groupColor(o.group)} />{o.label}</span>,
            <>{o.calls}{o.failed > 0 && <span className="ml-1 text-urgent">({o.failed} fallidas)</span>}</>,
            `${formatTokens(o.tokens.input)} / ${formatTokens(o.tokens.output)}`,
            formatDuration(o.durationMs),
            formatUsd(o.costUsd),
          ])}
        />
      </Section>

      <Section title="Por cuenta y modelo">
        <Table
          head={["Cuenta", "Modelo", "Razonamiento", "Llamadas", "Tokens", "Costo"]}
          rows={view.byModel.map((m) => [
            <span key="a" className="min-w-0"><span className="truncate">{accountLabel(m.account)}</span> <span className="text-muted-foreground">· {providerLabel(m.provider)}</span></span>,
            modelLabel(m.model),
            m.effort ?? "—",
            String(m.calls),
            m.tokens.input + m.tokens.output > 0 ? `${formatTokens(m.tokens.input)} / ${formatTokens(m.tokens.output)}` : "—",
            m.provider === "codex" ? "No informa" : formatUsd(m.costUsd),
          ])}
        />
      </Section>

      <Section title="Llamadas recientes" hint="Las últimas 50">
        <div className="overflow-x-auto rounded-lg border bg-card">
          <div className="min-w-[680px] [&>*]:border-b [&>*:last-child]:border-b-0">
            {view.recent.map((r) => (
              <div key={r.id} className="grid grid-cols-[96px_minmax(0,1.5fr)_minmax(0,1fr)_64px_104px_64px_72px] items-baseline gap-3 px-3 py-1.5 text-xs">
                <span className="text-muted-foreground">{dateTime(r.at)}</span>
                <span className="truncate" title={r.label}>{r.label}</span>
                <span className="truncate text-muted-foreground" title={r.model ?? ""}>{modelLabel(r.model)}{r.effort ? ` · ${r.effort}` : ""}</span>
                <span className="tabular-nums text-muted-foreground">{formatDuration(r.durationMs)}</span>
                <span className="tabular-nums text-muted-foreground">{r.inputTokens === null && r.outputTokens === null ? "—" : `${formatTokens(r.inputTokens)} / ${formatTokens(r.outputTokens)}`}</span>
                <span className="text-right tabular-nums">{r.provider === "codex" ? "—" : formatUsd(r.costUsd)}</span>
                <span className="flex items-center justify-end gap-1.5">
                  {r.ok ? <span className="text-success">Ok</span> : <span className="text-urgent" title={r.error ?? ""}>Falló</span>}
                  {r.url && (
                    <button type="button" title="Ver en T3" aria-label="Ver en T3" onClick={() => void openExternal(r.url!)} className="text-muted-foreground hover:text-foreground">
                      <ExternalLink className="size-3.5" />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Section>

      <UserSessions view={view} />
    </>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "urgent" }) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2.5">
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xl font-semibold tabular-nums">{value}</div>
      <div className={cn("truncate text-xs", tone === "urgent" ? "text-urgent" : "text-muted-foreground")}>{sub}</div>
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <span className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-medium">{title}</h2>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  const cols = `minmax(0,2fr) ${head.slice(1).map(() => "minmax(0,1fr)").join(" ")}`;
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <div className="min-w-[620px]">
        <div className="grid gap-3 border-b px-3 py-1.5 text-xs text-muted-foreground" style={{ gridTemplateColumns: cols }}>
          {head.map((h, i) => <span key={h} className={cn(i === head.length - 1 && "text-right")}>{h}</span>)}
        </div>
        <div className="[&>*]:border-b [&>*:last-child]:border-b-0">
          {rows.map((r, i) => (
            <div key={i} className="grid items-baseline gap-3 px-3 py-1.5 text-xs" style={{ gridTemplateColumns: cols }}>
              {r.map((c, j) => <span key={j} className={cn("min-w-0 truncate tabular-nums", j === r.length - 1 && "text-right", j > 0 && j < r.length - 1 && "text-muted-foreground")}>{c}</span>)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Chart({ view }: { view: UsageView }) {
  const { max, ratio } = barScale(view.byDay);
  const used = GROUPS.filter((g) => view.byDay.some((d) => (d.byGroup[g.id] ?? 0) > 0));
  const every = view.byDay.length > 31 ? 10 : view.byDay.length > 7 ? 5 : 1;
  return (
    <Section title="Costo por día" hint={max > 0 ? `Máximo ${formatUsd(max)}` : "Sin costo informado en este periodo"}>
      <div className="rounded-lg border bg-card px-3 pb-2 pt-3">
        <div className="flex h-[140px] items-end gap-[3px]" role="img" aria-label="Costo por día, apilado por tipo de operación">
          {view.byDay.map((d) => {
            const h = ratio(d.costUsd) * 100;
            const tip = `${dayLabel(d.date)}: ${formatUsd(d.costUsd)} · ${d.calls} ${d.calls === 1 ? "llamada" : "llamadas"}`;
            return (
              <div key={d.date} title={tip} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                {d.calls > 0 && h === 0 && <div className="h-[2px] w-full rounded-[1px] bg-muted-foreground/40" />}
                <div className="flex w-full flex-col-reverse overflow-hidden rounded-t-[2px]" style={{ height: `${h}%` }}>
                  {GROUPS.map((g) => {
                    const c = d.byGroup[g.id] ?? 0;
                    return c > 0 ? <div key={g.id} style={{ background: g.color, height: `${(c / d.costUsd) * 100}%` }} /> : null;
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-1 flex gap-[3px] text-[10px] text-muted-foreground">
          {view.byDay.map((d, i) => (
            <span key={d.date} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">{i % every === 0 ? dayLabel(d.date) : ""}</span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
          {used.length === 0 && <span>Sin costos para mostrar</span>}
          {used.map((g) => <span key={g.id} className="flex items-center gap-1.5"><Swatch color={g.color} />{g.label}</span>)}
        </div>
      </div>
    </Section>
  );
}
