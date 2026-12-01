import type { AgentMap, SessionCard, TopicView } from "@/api";

export type SectionKey = "atencion" | "innecesarias" | "encurso" | "terminadas" | "descartadas";

export const SECTION_TITLES: Record<SectionKey, string> = {
  atencion: "Necesitan atención",
  innecesarias: "Probablemente no necesarias",
  encurso: "En curso",
  terminadas: "Terminadas",
  descartadas: "Descartadas",
};

const ORDER: SectionKey[] = ["atencion", "innecesarias", "encurso", "terminadas", "descartadas"];

export function sectionOf(c: SessionCard): SectionKey {
  const a = c.analysis;
  if (c.mergedInto) return "terminadas";
  if (a?.dismissed) return "descartadas";
  if (a?.verdict === "olvidada") return "atencion";
  if (a?.verdict === "innecesaria") return "innecesarias";
  if (c.status === "working" || c.status === "waiting" || a?.verdict === "vigente") return "encurso";
  return "terminadas";
}

/** Sessions grouped in display order; empty sections are left out. Order inside a section is kept. */
export function sectionSessions(cards: SessionCard[]): { key: SectionKey; title: string; cards: SessionCard[] }[] {
  const by = new Map<SectionKey, SessionCard[]>();
  for (const c of cards) {
    const k = sectionOf(c);
    by.set(k, [...(by.get(k) ?? []), c]);
  }
  return ORDER.filter((k) => by.has(k)).map((k) => ({ key: k, title: SECTION_TITLES[k], cards: by.get(k)! }));
}

type Counts = Partial<Record<SessionCard["status"], number>>;

export function needsAttention(t: Pick<TopicView, "counts" | "flags">): boolean {
  return (t.counts.waiting ?? 0) > 0 || (t.counts.failed ?? 0) > 0 || t.flags.olvidadas > 0;
}

export type LiveTone = "urgent" | "info" | "muted";

/** Most relevant live state of a topic, for the tile footer. */
export function liveState(counts: Counts): { label: string; tone: LiveTone } {
  const w = counts.waiting ?? 0, k = counts.working ?? 0, f = counts.failed ?? 0;
  if (w > 0) return { label: w === 1 ? "1 te espera" : `${w} te esperan`, tone: "urgent" };
  if (k > 0) return { label: `${k} trabajando`, tone: "info" };
  if (f > 0) return { label: f === 1 ? "1 falló" : `${f} fallaron`, tone: "muted" };
  return { label: "todo terminado", tone: "muted" };
}

/** Count per status; sessions joined into another one ("unida en …") no longer count. */
export function countsOf(cards: SessionCard[]): Counts {
  const c: Counts = {};
  for (const s of cards) if (!s.mergedInto) c[s.status] = (c[s.status] ?? 0) + 1;
  return c;
}

export function newestUpdate(cards: SessionCard[]): string | null {
  let best: string | null = null;
  for (const c of cards) if (best === null || Date.parse(c.updatedAt) > Date.parse(best)) best = c.updatedAt;
  return best;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const RECENT_DAYS = 30;

/**
 * The map without sessions older than `days` (by updatedAt). Counts and flags are recomputed,
 * topics left empty disappear (pinned ones stay) and areas keep only the remaining topics.
 */
export function recentOnly(map: AgentMap, now: number, days = RECENT_DAYS): AgentMap {
  const since = now - days * 86_400_000;
  const keep = (cards: SessionCard[]) => cards.filter((c) => {
    const t = Date.parse(c.updatedAt);
    return Number.isNaN(t) || t >= since;
  });
  const live = (cards: SessionCard[], v: "olvidada" | "innecesaria") =>
    cards.filter((c) => c.analysis?.verdict === v && !c.analysis.dismissed && !c.mergedInto).length;
  const topics = map.topics
    .map((t) => {
      const sessions = keep(t.sessions);
      return { ...t, sessions, counts: countsOf(sessions), flags: { olvidadas: live(sessions, "olvidada"), innecesarias: live(sessions, "innecesaria") } };
    })
    .filter((t) => t.sessions.length > 0 || t.pinned);
  const ids = new Set(topics.map((t) => t.id));
  return {
    ...map,
    topics,
    areas: map.areas.map((a) => ({ ...a, topicIds: a.topicIds.filter((id) => ids.has(id)) })),
    unsorted: keep(map.unsorted),
  };
}
