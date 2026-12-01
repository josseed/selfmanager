import type { AreaView, DuplicateView, SessionCard, TopicView } from "@/api";

/** Where a session goes in the "Lista" view. */
export type WorkKind = "waiting" | "failed" | "olvidada" | "working" | "vigente" | "pending" | "done" | "dismissed" | "merged";

export function workKind(c: SessionCard): WorkKind {
  const a = c.analysis;
  if (c.status === "working") return "working";
  if (c.mergedInto) return "merged";
  if (a?.dismissed) return "dismissed";
  if (c.status === "waiting") return "waiting";
  if (c.status === "failed") return "failed";
  if (a?.verdict === "olvidada") return "olvidada";
  if (a?.verdict === "vigente") return "vigente";
  // Sessions younger than a day are not analyzed yet: keep them visible as pending work.
  if (!a) return "pending";
  return "done";
}

export interface WorkItem {
  card: SessionCard;
  topic: TopicView;
  area: AreaView | null;
  kind: WorkKind;
}

export interface TopicGroup { topic: TopicView; area: AreaView | null; items: WorkItem[] }

/** A pair of duplicate sessions, older first. */
export interface DuplicatePair { dup: DuplicateView; older: WorkItem; newer: WorkItem }

export interface WorkList {
  review: { waiting: WorkItem[]; duplicates: DuplicatePair[]; failed: WorkItem[]; olvidadas: WorkItem[] };
  working: WorkItem[];
  /** Vigente or not analyzed yet, grouped by topic (most recently moved topic first). */
  ongoing: TopicGroup[];
  /** Finished, unneeded or joined into another session; newest first. */
  done: WorkItem[];
}

const time = (i: WorkItem) => {
  const t = Date.parse(i.card.updatedAt);
  return Number.isNaN(t) ? 0 : t;
};
const oldestFirst = (a: WorkItem, b: WorkItem) => time(a) - time(b);
const newestFirst = (a: WorkItem, b: WorkItem) => time(b) - time(a);

/**
 * Flattens every topic (plus the optional "Sin tema" pseudo topic) into the list view groups.
 * Sessions of an open duplicate pair show only in that pair (pairs with a hidden session are left out).
 * `areaFilter`: undefined = all, null = only topics without area ("Otros"), id = that area.
 */
export function buildWorkList(topics: TopicView[], areas: AreaView[], sin: TopicView | null, duplicates: DuplicateView[] = [], areaFilter?: string | null): WorkList {
  const areaOf = new Map<string, AreaView>();
  for (const a of areas) for (const id of a.topicIds) if (!areaOf.has(id)) areaOf.set(id, a);

  const all: WorkItem[] = [];
  for (const topic of sin ? [...topics, sin] : topics) {
    const area = areaOf.get(topic.id) ?? null;
    if (areaFilter !== undefined && (area?.id ?? null) !== areaFilter) continue;
    for (const card of topic.sessions) all.push({ card, topic, area, kind: workKind(card) });
  }

  const byId = new Map(all.map((i) => [i.card.id, i]));
  const pairs: DuplicatePair[] = [];
  const paired = new Set<string>();
  for (const dup of duplicates) {
    const x = byId.get(dup.a), y = byId.get(dup.b);
    if (!x || !y || paired.has(dup.a) || paired.has(dup.b)) continue;
    const [older, newer] = time(x) <= time(y) ? [x, y] : [y, x];
    pairs.push({ dup, older, newer });
    paired.add(dup.a).add(dup.b);
  }
  const items = all.filter((i) => !paired.has(i.card.id));

  const of = (k: WorkKind) => items.filter((i) => i.kind === k);
  const ongoingItems = items.filter((i) => i.kind === "vigente" || i.kind === "pending").sort(newestFirst);
  const byTopic = new Map<string, TopicGroup>();
  for (const i of ongoingItems) {
    const g = byTopic.get(i.topic.id) ?? { topic: i.topic, area: i.area, items: [] };
    g.items.push(i);
    byTopic.set(i.topic.id, g);
  }

  return {
    review: {
      waiting: of("waiting").sort(oldestFirst),
      duplicates: pairs,
      failed: of("failed").sort(oldestFirst),
      olvidadas: of("olvidada").sort(oldestFirst),
    },
    working: of("working").sort(newestFirst),
    ongoing: [...byTopic.values()],
    done: [...of("done"), ...of("merged")].sort(newestFirst),
  };
}

export const reviewCount = (l: WorkList) =>
  l.review.waiting.length + l.review.duplicates.length + l.review.failed.length + l.review.olvidadas.length;
