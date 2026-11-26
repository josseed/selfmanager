import { describe, expect, test } from "bun:test";
import { avatarColor, avatarInitial, businessHoursBetween, elapsed, elapsedTitle, filterWaiting, waitCounts, whoLabel } from "./waiting";
import type { Item } from "@/api";

const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00`).getTime();
// 2026-11-23 is a Monday.
const mk = (id: string, extra: Partial<Item>): Item => ({ id, ...extra }) as Item;

describe("businessHoursBetween", () => {
  test("same day", () => expect(businessHoursBetween(at("2026-11-23", 10), at("2026-11-23", 13))).toBe(3));
  test("clamps to 9-18", () => expect(businessHoursBetween(at("2026-11-23", 6), at("2026-11-23", 22))).toBe(9));
  test("skips weekend", () => expect(businessHoursBetween(at("2026-11-27", 17), at("2026-11-30", 10))).toBe(2));
  test("empty", () => expect(businessHoursBetween(5, 5)).toBe(0));
});

describe("elapsed", () => {
  test("fraction and title", () => {
    const e = elapsed(new Date(at("2026-11-23", 9)).toISOString(), new Date(at("2026-11-25", 9)).toISOString(), at("2026-11-23", 12));
    expect(e.total).toBe(18);
    expect(e.fraction).toBeCloseTo(3 / 18);
    expect(elapsedTitle(e)).toBe("3 h de 18 h hábiles");
  });
  test("caps at 1", () => {
    expect(elapsed(new Date(at("2026-11-23", 9)).toISOString(), new Date(at("2026-11-23", 10)).toISOString(), at("2026-11-24", 12)).fraction).toBe(1);
  });
});

describe("filters", () => {
  const items = [
    mk("a", { followUp: { kind: "dm", who: "Lucas" } as Item["followUp"] }),
    mk("b", { agentRun: { status: "working" } as Item["agentRun"] }),
  ];
  test("counts", () => expect(waitCounts(items)).toEqual({ todos: 2, personas: 1, t3: 1 }));
  test("filter", () => {
    expect(filterWaiting(items, "t3").map((i) => i.id)).toEqual(["b"]);
    expect(filterWaiting(items, "personas").map((i) => i.id)).toEqual(["a"]);
    expect(filterWaiting(items, "todos")).toHaveLength(2);
  });
});

test("labels and avatars", () => {
  expect(whoLabel({ who: "Javier, Ana", kind: "mpim" })).toBe("Javier, Ana · DM de grupo");
  expect(avatarInitial("#scrapers")).toBe("S");
  expect(avatarInitial("lucas")).toBe("L");
  expect(avatarColor("Lucas")).toBe(avatarColor("Lucas"));
  expect(avatarColor("Lucas")).toMatch(/^#/);
});
