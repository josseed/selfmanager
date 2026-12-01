import { describe, expect, test } from "bun:test";
import type { Item, MonitorView } from "@/api";
import { discardedItems, fuenteOptions, groupItems, groupOf, healthTotals, ignoreShortcut, moveSelection, scopeItems, selectionAfterDone, teTocaCount } from "./monitorInbox";

const conv = (status: string, extra: object = {}) => ({ ref: { placeId: null }, status, why: "", ...extra });
const it = (id: string, o: Partial<Item> & { conversation?: unknown } = {}): Item =>
  ({ id, state: "open", verdict: null, ...o }) as unknown as Item;
const mon = (id: string, messages: Item[], extra: Partial<MonitorView> = {}): MonitorView =>
  ({ id, name: id.toUpperCase(), messages, sources: [], health: { checkedAt: null, readToday: 0, forYouToday: 0, discardedToday: 0 }, ...extra }) as unknown as MonitorView;

describe("groupOf", () => {
  test("conversation statuses", () => {
    expect(groupOf(it("a", { conversation: conv("te_toca") } as never))).toBe("te_toca");
    expect(groupOf(it("a", { conversation: conv("esperas") } as never))).toBe("esperas");
    expect(groupOf(it("a", { conversation: conv("info") } as never))).toBeNull();
    expect(groupOf(it("a", { conversation: conv("resuelto") } as never))).toBeNull();
  });
  test("legacy verdicts", () => {
    expect(groupOf(it("a", { verdict: "work" }))).toBe("te_toca");
    expect(groupOf(it("a", { verdict: "doubt" }))).toBe("te_toca");
    expect(groupOf(it("a", { verdict: "info" }))).toBeNull();
  });
  test("done and auto-closed are hidden", () => {
    expect(groupOf(it("a", { state: "done", conversation: conv("te_toca") } as never))).toBeNull();
    expect(groupOf(it("a", { conversation: conv("te_toca", { autoClosed: { at: "x", reason: "y" } }) } as never))).toBeNull();
  });
});

describe("scope and grouping", () => {
  const a = it("a", { conversation: conv("te_toca"), message: { placeId: "p1" } } as never);
  const b = it("b", { conversation: conv("esperas"), message: { placeId: "p2" } } as never);
  const c = it("c", { conversation: conv("te_toca"), message: { placeId: "p2" } } as never);
  const ms = [mon("m1", [a, b]), mon("m2", [c])];
  test("monitor filter", () => {
    expect(scopeItems(ms, null).map((x) => x.item.id)).toEqual(["a", "b", "c"]);
    expect(scopeItems(ms, "m2").map((x) => x.item.id)).toEqual(["c"]);
    expect(scopeItems(ms, "m1")[0]!.monitorName).toBe("M1");
  });
  test("fuente filter", () => {
    expect(scopeItems(ms, "m1", "p2").map((x) => x.item.id)).toEqual(["b"]);
  });
  test("groups in order", () => {
    const g = groupItems(scopeItems(ms, null));
    expect(g.map((x) => x.items.map((y) => y.item.id))).toEqual([["a", "c"], ["b"]]);
  });
  test("tab count and fuente options", () => {
    expect(teTocaCount(ms[0]!)).toBe(1);
    expect(fuenteOptions(ms[0])).toEqual([]);
    const m = mon("m", [], { sources: [{ placeId: "p1", name: "#a" }, { placeId: "p2", name: "#b" }] } as never);
    expect(fuenteOptions(m)).toHaveLength(2);
  });
});

describe("discarded", () => {
  const now = Date.parse("2026-12-01T15:00:00");
  const mk = (id: string, at: string) => it(id, { conversation: conv("info", { autoClosed: { at, reason: "r" } }) } as never);
  const scope = scopeItems([mon("m", [mk("old", "2026-11-30T10:00:00"), mk("t1", "2026-12-01T09:00:00"), mk("t2", "2026-12-01T11:00:00"), it("x", { conversation: conv("te_toca") } as never)])], null);
  test("today only by default, newest first", () => {
    expect(discardedItems(scope, false, now).map((x) => x.item.id)).toEqual(["t2", "t1"]);
  });
  test("all", () => {
    expect(discardedItems(scope, true, now).map((x) => x.item.id)).toEqual(["t2", "t1", "old"]);
  });
});

describe("healthTotals", () => {
  test("sums and takes the oldest check", () => {
    const h = (checkedAt: string | null, r: number) => ({ health: { checkedAt, readToday: r, forYouToday: 1, discardedToday: 2 } });
    const t = healthTotals([mon("a", [], h("2026-12-01T10:00:00Z", 5)), mon("b", [], h("2026-12-01T09:00:00Z", 7))]);
    expect(t).toEqual({ checkedAt: "2026-12-01T09:00:00Z", readToday: 12, forYouToday: 2, discardedToday: 4 });
  });
  test("never checked", () => {
    expect(healthTotals([mon("a", [])]).checkedAt).toBeNull();
    expect(healthTotals([]).checkedAt).toBeNull();
  });
});

describe("selection", () => {
  test("after done: next, else previous, else null", () => {
    expect(selectionAfterDone(["a", "b", "c"], "a")).toBe("b");
    expect(selectionAfterDone(["a", "b", "c"], "b")).toBe("c");
    expect(selectionAfterDone(["a", "b", "c"], "c")).toBe("b");
    expect(selectionAfterDone(["a"], "a")).toBeNull();
  });
  test("move clamps", () => {
    expect(moveSelection(["a", "b"], "a", -1)).toBe("a");
    expect(moveSelection(["a", "b"], "a", 1)).toBe("b");
    expect(moveSelection(["a", "b"], "b", 1)).toBe("b");
    expect(moveSelection(["a", "b"], null, 1)).toBe("a");
    expect(moveSelection([], "a", 1)).toBeNull();
  });
});

describe("ignoreShortcut", () => {
  const k = (o: object = {}) => ({ metaKey: false, ctrlKey: false, altKey: false, target: { tagName: "DIV" }, ...o });
  test("plain key passes", () => expect(ignoreShortcut(k(), false)).toBe(false));
  test("modifiers, dialogs, fields", () => {
    expect(ignoreShortcut(k({ metaKey: true }), false)).toBe(true);
    expect(ignoreShortcut(k(), true)).toBe(true);
    expect(ignoreShortcut(k({ target: { tagName: "TEXTAREA" } }), false)).toBe(true);
    expect(ignoreShortcut(k({ target: { tagName: "DIV", isContentEditable: true } }), false)).toBe(true);
  });
});
