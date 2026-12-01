import { expect, test } from "bun:test";
import type { AreaView, DuplicateView, SessionCard, TopicView } from "@/api";
import { buildWorkList, reviewCount, workKind } from "./workList";

const NOW = Date.parse("2026-06-30T00:00:00Z");
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

type Verdict = NonNullable<SessionCard["analysis"]>["verdict"];
const card = (id: string, status: SessionCard["status"], opts: { verdict?: Verdict; dismissed?: boolean; at?: string; into?: string } = {}): SessionCard => ({
  id, title: id, status, summary: "", projectId: "p", projectName: "p", updatedAt: opts.at ?? day(1), url: "https://x", manual: false,
  mergedInto: opts.into ? { id: opts.into, title: opts.into } : null,
  analysis: opts.verdict ? { verdict: opts.verdict, reason: "", evidence: "", nextStep: "", analyzedAt: day(1), url: "https://a", dismissed: !!opts.dismissed } : null,
});
const topic = (id: string, sessions: SessionCard[]): TopicView => ({
  id, name: id, summary: "", pinned: false, x: 0, y: 0, sessions, counts: {}, analysisSummary: null, analyzedAt: null,
  flags: { olvidadas: 0, innecesarias: 0 }, analyzing: null, queued: false, areaId: null, pulse: 0,
});
const area = (id: string, topicIds: string[]): AreaView => ({ id, name: id, color: "#5e9cf0", pinned: false, topicIds, pulse: 0 });

test("workKind", () => {
  expect(workKind(card("a", "working", { verdict: "olvidada", dismissed: true }))).toBe("working");
  expect(workKind(card("a", "waiting"))).toBe("waiting");
  expect(workKind(card("a", "waiting", { verdict: "vigente", dismissed: true }))).toBe("dismissed");
  expect(workKind(card("a", "failed"))).toBe("failed");
  expect(workKind(card("a", "done", { verdict: "olvidada" }))).toBe("olvidada");
  expect(workKind(card("a", "done", { verdict: "vigente" }))).toBe("vigente");
  expect(workKind(card("a", "done"))).toBe("pending");
  expect(workKind(card("a", "done", { verdict: "terminada" }))).toBe("done");
  expect(workKind(card("a", "done", { verdict: "innecesaria" }))).toBe("done");
  expect(workKind(card("a", "waiting", { into: "z" }))).toBe("merged");
  expect(workKind(card("a", "working", { into: "z" }))).toBe("working");
});

const dup = (a: string, b: string): DuplicateView => ({ id: `${a}|${b}`, topicId: "t1", a, b, reason: "", keep: null, detectedAt: day(0), context: null });

test("duplicate pairs: older first, their sessions leave the other groups, merged go to done", () => {
  const t1 = topic("t1", [
    card("x", "done", { verdict: "olvidada", at: day(2) }),
    card("y", "waiting", { at: day(9) }),
    card("z", "waiting", { at: day(1) }),
    card("m", "done", { into: "z", at: day(3) }),
  ]);
  const l = buildWorkList([t1], [], null, [dup("x", "y"), dup("y", "z"), dup("x", "gone")]);
  expect(l.review.duplicates.map((p) => [p.older.card.id, p.newer.card.id])).toEqual([["y", "x"]]);
  expect(l.review.waiting.map((i) => i.card.id)).toEqual(["z"]);
  expect(l.review.olvidadas).toEqual([]);
  expect(l.done.map((i) => i.card.id)).toEqual(["m"]);
  expect(reviewCount(l)).toBe(2);
});

test("buildWorkList groups, sorts and attaches topic and area", () => {
  const t1 = topic("t1", [
    card("w-new", "waiting", { at: day(1) }),
    card("w-old", "waiting", { at: day(5) }),
    card("k-old", "working", { at: day(2) }),
    card("k-new", "working", { at: day(0) }),
    card("v", "done", { verdict: "vigente", at: day(3) }),
  ]);
  const t2 = topic("t2", [card("p", "done", { at: day(0) }), card("d", "done", { verdict: "terminada" })]);
  const sin = topic("unsorted", [card("o", "done", { verdict: "olvidada", at: day(40) }), card("f", "failed")]);
  const l = buildWorkList([t1, t2], [area("A", ["t1"])], sin);

  expect(l.review.waiting.map((i) => i.card.id)).toEqual(["w-old", "w-new"]);
  expect(l.review.failed.map((i) => i.card.id)).toEqual(["f"]);
  expect(l.review.olvidadas.map((i) => i.card.id)).toEqual(["o"]);
  expect(l.working.map((i) => i.card.id)).toEqual(["k-new", "k-old"]);
  expect(l.ongoing.map((g) => [g.topic.id, g.items.map((i) => i.card.id)])).toEqual([["t2", ["p"]], ["t1", ["v"]]]);
  expect(l.done.map((i) => i.card.id)).toEqual(["d"]);
  expect(l.working[0]!.area?.id).toBe("A");
  expect(l.review.failed[0]!.area).toBeNull();
  expect(reviewCount(l)).toBe(4);
});

test("buildWorkList filters by area", () => {
  const t1 = topic("t1", [card("a", "waiting")]);
  const t2 = topic("t2", [card("b", "waiting")]);
  const areas = [area("A", ["t1"])];
  expect(buildWorkList([t1, t2], areas, null, [], "A").review.waiting.map((i) => i.card.id)).toEqual(["a"]);
  expect(buildWorkList([t1, t2], areas, null, [], null).review.waiting.map((i) => i.card.id)).toEqual(["b"]);
  expect(buildWorkList([t1, t2], areas, null).review.waiting).toHaveLength(2);
});
