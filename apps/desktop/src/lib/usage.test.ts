import { describe, expect, test } from "bun:test";
import { accountLabel, barScale, dayLabel, formatDuration, formatTokens, formatUsd, modelLabel } from "./usage";

describe("usage formats", () => {
  test("usd", () => {
    expect(formatUsd(null)).toBe("—");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.00412)).toBe("$0.004");
    expect(formatUsd(12.3456)).toBe("$12.35");
  });
  test("tokens", () => {
    expect(formatTokens(null)).toBe("—");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1500)).toBe("1.5 k");
    expect(formatTokens(2000)).toBe("2 k");
    expect(formatTokens(45_000)).toBe("45 k");
    expect(formatTokens(2_400_000)).toBe("2.4 M");
  });
  test("duration", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(300)).toBe("<1 s");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(95_000)).toBe("1 min 35 s");
    expect(formatDuration(3_900_000)).toBe("1 h 5 min");
  });
  test("labels", () => {
    expect(accountLabel("/Users/x/.claude-trabajo")).toBe("~/.claude-trabajo");
    expect(accountLabel("Claude (trabajo)")).toBe("Claude (trabajo)");
    expect(accountLabel(null)).toBe("—");
    expect(modelLabel("claude-sonnet-5-5")).toBe("sonnet-5-5");
    expect(modelLabel(null)).toBe("—");
    expect(dayLabel("2026-06-09")).toBe("9 jun");
  });
  test("barScale", () => {
    const s = barScale([{ date: "a", costUsd: 2, calls: 1, byGroup: {} }, { date: "b", costUsd: 1, calls: 1, byGroup: {} }]);
    expect(s.ratio(1)).toBe(0.5);
    expect(barScale([]).ratio(5)).toBe(0);
  });
});
