import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedDemo } from "../src/demo";
import type { Item } from "../src/model";
import { buildQueue, isVisible } from "../src/queue";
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
