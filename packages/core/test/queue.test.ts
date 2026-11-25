import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedDemo } from "../src/demo";
import type { Item } from "../src/model";
import { buildQueue, buildResolved, buildSnoozed, isVisible } from "../src/queue";
import { Store } from "../src/store";

const now = new Date("2026-11-24T15:00:00Z");
const base: Item = {
  id: "x", spaceId: "s", origin: "direct", source: "Slack", title: "t", excerpt: "", url: null,
  waitingSince: now.toISOString(), asksSomething: false, verdict: null, monitorId: null,
  state: "open", snoozedUntil: null, draft: null, agentRun: null,
};

describe("queue", () => {
  test("oldest first, regardless of reasons", () => {
    const at = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    const waiting: Item = { ...base, id: "new", origin: "agent", waitingSince: at(5), agentRun: { adapter: "t3", sessionId: "1", projectName: "p", status: "waiting", reply: null, url: "", startedAt: at(5) } };
    const ask: Item = { ...base, id: "mid", asksSomething: true, waitingSince: at(60) };
    const plain: Item = { ...base, id: "old", waitingSince: at(600) };
    expect(buildQueue([ask, waiting, plain], now).map((e) => e.item.id)).toEqual(["old", "mid", "new"]);
  });

  test("done, snoozed and informational items are hidden", () => {
    expect(isVisible({ ...base, state: "done" }, now)).toBe(false);
    expect(isVisible({ ...base, state: "snoozed", snoozedUntil: "2026-11-25T00:00:00Z" }, now)).toBe(false);
    expect(isVisible({ ...base, state: "snoozed", snoozedUntil: "2026-11-24T00:00:00Z" }, now)).toBe(true);
    expect(isVisible({ ...base, origin: "monitor", verdict: "info" }, now)).toBe(false);
  });
});

describe("demo data", () => {
  test("seeds two spaces and keeps them separate", () => {
    const store = new Store(mkdtempSync(join(tmpdir(), "sm-test-")));
    seedDemo(store, now);
    expect(store.list("space").map((s) => s.letter).sort()).toEqual(["P", "T"]);
    const work = store.list("item", "work");
    const personal = store.list("item", "personal");
    expect(work.length).toBeGreaterThan(0);
    expect(personal.every((i) => i.spaceId === "personal")).toBe(true);
    expect(work.some((i) => i.spaceId === "personal")).toBe(false);
  });
});

describe("snoozed and resolved lists", () => {
  test("snoozed: only future or undated, soonest first, nulls last", () => {
    const items: Item[] = [
      { ...base, id: "none", state: "snoozed", snoozedUntil: null },
      { ...base, id: "late", state: "snoozed", snoozedUntil: "2026-11-26T00:00:00Z" },
      { ...base, id: "soon", state: "snoozed", snoozedUntil: "2026-11-25T00:00:00Z" },
      { ...base, id: "expired", state: "snoozed", snoozedUntil: "2026-11-24T00:00:00Z" },
      { ...base, id: "open" },
    ];
    expect(buildSnoozed(items, now).map((i) => i.id)).toEqual(["soon", "late", "none"]);
  });

  test("resolved: done only, newest closedAt first with waitingSince fallback, max 50", () => {
    const items: Item[] = [
      { ...base, id: "a", state: "done", closedAt: "2026-11-24T10:00:00Z" },
      { ...base, id: "b", state: "done", closedAt: "2026-11-24T12:00:00Z" },
      { ...base, id: "c", state: "done", waitingSince: "2026-11-24T11:00:00Z" },
      { ...base, id: "auto", state: "done", origin: "monitor", verdict: "info" },
      { ...base, id: "open" },
    ];
    expect(buildResolved(items).map((i) => i.id)).toEqual(["b", "c", "a"]);
    const many = Array.from({ length: 60 }, (_, n) => ({ ...base, id: `m${n}`, state: "done" as const }));
    expect(buildResolved(many)).toHaveLength(50);
  });

  test("demo has snoozed and done items in every space and state stays scoped", () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "sm-q-")), "db.sqlite"));
    seedDemo(store, now);
    for (const space of ["work", "personal"]) {
      const items = store.list("item", space);
      expect(buildSnoozed(items, now).length).toBeGreaterThan(0);
      expect(buildResolved(items).length).toBeGreaterThan(0);
      expect([...buildSnoozed(items, now), ...buildResolved(items)].every((i) => i.spaceId === space)).toBe(true);
    }
  });
});
