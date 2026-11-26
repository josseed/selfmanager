import { describe, expect, test } from "bun:test";
import type { AgentMap, SessionCard } from "@selfmanager/core/src/contract";
import { boundsOf, clampK, fitView, isDrag, islandAt, moveCard, patchTopic, unsortedPos, zoomAround } from "./canvas";

const card = (id: string, status: SessionCard["status"] = "done"): SessionCard => ({
  id, title: id, status, summary: "", projectId: "p", projectName: "P", updatedAt: "2026-01-01T00:00:00Z", url: "https://x", manual: false,
});
const map = (): AgentMap => ({
  topics: [
    { id: "a", name: "A", summary: "", pinned: false, x: 0, y: 0, sessions: [card("s1", "working"), card("s2")], counts: { working: 1, done: 1 } },
    { id: "b", name: "B", summary: "", pinned: false, x: 300, y: 10, sessions: [], counts: {} },
  ],
  unsorted: [card("s3")],
  progress: { phase: "idle", done: 0, total: 0, error: null, lastRunAt: null },
});

describe("zoom", () => {
  test("clamps", () => {
    expect(clampK(5)).toBe(1.6);
    expect(clampK(0.1)).toBe(0.4);
  });
  test("keeps the point under the cursor fixed", () => {
    const v = { x: 30, y: 40, k: 1 };
    const n = zoomAround(v, 200, 100, 2);
    expect((200 - n.x) / n.k).toBeCloseTo((200 - v.x) / v.k);
    expect((100 - n.y) / n.k).toBeCloseTo((100 - v.y) / v.k);
    expect(zoomAround(v, 0, 0, 9).k).toBe(1.6);
  });
});

describe("fit", () => {
  test("centers bounds and never zooms past 1", () => {
    const v = fitView({ x: 0, y: 0, w: 100, h: 100 }, 1000, 1000);
    expect(v.k).toBe(1);
    expect(v.x).toBe(450);
    const big = fitView({ x: 0, y: 0, w: 2000, h: 500 }, 1000, 800, 0);
    expect(big.k).toBe(0.5);
  });
  test("empty falls back to default", () => {
    expect(fitView(null, 100, 100).k).toBe(0.64);
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 5, w: 10, h: 10 }])).toEqual({ x: 0, y: 0, w: 30, h: 15 });
  });
});

describe("layout and hit testing", () => {
  test("Sin tema to the right of the rightmost topic", () => {
    expect(unsortedPos([])).toEqual({ x: 20, y: 20 });
    expect(unsortedPos([{ x: 0, y: 40 }, { x: 300, y: 10 }])).toEqual({ x: 580, y: 10 });
  });
  test("click vs drag threshold", () => {
    expect(isDrag(2, 2)).toBe(false);
    expect(isDrag(4, 0)).toBe(true);
  });
  test("topmost island id", () => {
    expect(islandAt([undefined, null, "b", "a"])).toBe("b");
    expect(islandAt([undefined])).toBeNull();
  });
});

describe("optimistic updates", () => {
  test("move between topics recounts and marks manual", () => {
    const m = moveCard(map(), "s1", "b");
    expect(m.topics[0]!.sessions.map((s) => s.id)).toEqual(["s2"]);
    expect(m.topics[0]!.counts).toEqual({ done: 1 });
    expect(m.topics[1]!.sessions[0]).toMatchObject({ id: "s1", manual: true });
    expect(m.topics[1]!.counts).toEqual({ working: 1 });
  });
  test("to and from Sin tema", () => {
    const m = moveCard(map(), "s2", null);
    expect(m.unsorted.map((s) => s.id)).toEqual(["s2", "s3"]);
    expect(moveCard(m, "s3", "a").unsorted.map((s) => s.id)).toEqual(["s2"]);
  });
  test("no-ops return the same map", () => {
    const m = map();
    expect(moveCard(m, "s1", "a")).toBe(m);
    expect(moveCard(m, "s3", null)).toBe(m);
    expect(moveCard(m, "zz", "a")).toBe(m);
    expect(moveCard(m, "s1", "nope")).toBe(m);
  });
  test("patchTopic", () => {
    expect(patchTopic(map(), "b", { x: 1, y: 2 }).topics[1]).toMatchObject({ x: 1, y: 2 });
  });
});
