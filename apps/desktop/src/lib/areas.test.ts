import { describe, expect, test } from "bun:test";
import type { AreaView, SessionCard, TopicView } from "@/api";
import { areaStyle, attentionCount, dotStates, groupByArea, isDimmed, panelStats, sizeClass, tintOf } from "./areas";

const NOW = Date.parse("2026-06-30T00:00:00Z");
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const card = (id: string, status: SessionCard["status"], opts: { verdict?: "olvidada" | "vigente"; dismissed?: boolean; at?: string } = {}): SessionCard => ({
  id, title: id, status, summary: "", projectId: "p", projectName: "p", updatedAt: opts.at ?? day(1), url: "https://x", manual: false,
  analysis: opts.verdict ? { verdict: opts.verdict, reason: "", evidence: "", nextStep: "", analyzedAt: day(1), url: "https://a", dismissed: !!opts.dismissed } : null,
});
const topic = (id: string, sessions: SessionCard[] = [], counts: TopicView["counts"] = {}, olvidadas = 0): TopicView => ({
  id, name: id, summary: "", pinned: false, x: 0, y: 0, sessions, counts, analysisSummary: null, analyzedAt: null,
  flags: { olvidadas, innecesarias: 0 }, analyzing: null, queued: false, areaId: null, pulse: 0,
});
const area = (id: string, topicIds: string[]): AreaView => ({ id, name: id, color: "#5e9cf0", pinned: false, topicIds, pulse: 0 });

test("sizeClass thresholds", () => {
  expect([1, 3, 4, 7, 8, 20].map(sizeClass)).toEqual(["small", "small", "mid", "mid", "big", "big"]);
});

describe("dotStates", () => {
  test("working, attention, then idle; dismissed is idle", () => {
    const r = dotStates([card("a", "done"), card("b", "working"), card("c", "done", { verdict: "olvidada" }), card("d", "done", { verdict: "olvidada", dismissed: true }), card("e", "waiting")]);
    expect(r).toEqual(["working", "attention", "attention", "idle", "idle"]);
  });
  test("caps at 10 keeping priority", () => {
    const many = [...Array.from({ length: 12 }, (_, i) => card(`d${i}`, "done")), card("w", "working")];
    const r = dotStates(many);
    expect(r).toHaveLength(10);
    expect(r[0]).toBe("working");
  });
});

describe("isDimmed", () => {
  test("old and quiet is dimmed", () => expect(isDimmed(topic("t", [card("a", "done", { at: day(8) })]), NOW)).toBe(true));
  test("recent is not", () => expect(isDimmed(topic("t", [card("a", "done", { at: day(6) })]), NOW)).toBe(false));
  test("attention or working keep it bright", () => {
    expect(isDimmed(topic("t", [card("a", "done", { at: day(20) })], {}, 1), NOW)).toBe(false);
    expect(isDimmed(topic("t", [card("a", "working", { at: day(20) })], { working: 1 }), NOW)).toBe(false);
  });
  test("no sessions is not dimmed", () => expect(isDimmed(topic("t"), NOW)).toBe(false));
});

describe("groupByArea", () => {
  test("follows area and topicIds order; rest goes to others", () => {
    const ts = [topic("a"), topic("b"), topic("c"), topic("d")];
    const r = groupByArea([area("x", ["c", "a"]), area("y", ["ghost"])], ts);
    expect(r.panels.map((p) => [p.area.id, p.topics.map((t) => t.id)])).toEqual([["x", ["c", "a"]], ["y", []]]);
    expect(r.others.map((t) => t.id)).toEqual(["b", "d"]);
  });
  test("a topic listed in two areas appears once", () => {
    const r = groupByArea([area("x", ["a"]), area("y", ["a"])], [topic("a")]);
    expect(r.panels[1]!.topics).toEqual([]);
  });
});

test("attentionCount and panelStats", () => {
  const t1 = topic("1", [card("a", "waiting"), card("b", "working")], { waiting: 1, working: 1 }, 2);
  const t2 = topic("2", [card("c", "failed")], { failed: 1 });
  expect(attentionCount(t1)).toBe(3);
  expect(panelStats([t1, t2], 4)).toEqual({ sessions: 7, working: 1, review: 4 });
});

describe("tints", () => {
  test("light title is darkened, dark title lightened", () => {
    expect(tintOf("light").title).toContain("black");
    expect(tintOf("dark").title).toContain("white");
  });
  test("areaStyle carries the hex and both modes", () => {
    const s = areaStyle("#123456");
    expect(s["--h"]).toBe("#123456");
    expect(s["--a-title-l"]).toBe(tintOf("light").title);
    expect(s["--a-title-d"]).toBe(tintOf("dark").title);
  });
});
