import { describe, expect, test } from "bun:test";
import { cleanReason, convMeta, correctionLabel, isAutoClosed, splitAutoClosed } from "./triage";
import type { Item } from "@/api";

const now = Date.parse("2026-11-27T12:00:00Z");
const mk = (kind: "dm" | "group" | "thread", extra: Partial<Item> = {}, messages = 3): Item =>
  ({
    id: "i", source: "#general", ...extra,
    conversation: { ref: { kind }, who: "Daniel", messages, lastMessageAt: "2026-11-27T10:00:00Z", status: "te_toca", why: "" },
  }) as unknown as Item;

describe("convMeta", () => {
  test("dm", () => expect(convMeta(mk("dm"), now)).toBe("Daniel · DM · 3 mensajes · último hace 2 h"));
  test("group, singular", () => expect(convMeta(mk("group", {}, 1), now)).toBe("Daniel · grupo · 1 mensaje · último hace 2 h"));
  test("thread in channel", () => expect(convMeta(mk("thread"), now)).toContain("#general (hilo)"));
  test("thread without channel", () => expect(convMeta(mk("thread", { source: "Slack" }), now)).toContain("· hilo ·"));
  test("no conversation", () => expect(convMeta({ id: "x" } as Item, now)).toBe(""));
});

describe("splitAutoClosed", () => {
  const xs = [1, 2, 3, 4, 5, 6];
  test("collapsed", () => expect(splitAutoClosed(xs, false)).toEqual({ visible: [1, 2, 3, 4], hidden: 2 }));
  test("expanded", () => expect(splitAutoClosed(xs, true)).toEqual({ visible: xs, hidden: 0 }));
  test("short list", () => expect(splitAutoClosed([1, 2], false)).toEqual({ visible: [1, 2], hidden: 0 }));
});

describe("misc", () => {
  test("cleanReason", () => {
    expect(cleanReason("  ")).toBeUndefined();
    expect(cleanReason(" hola ")).toBe("hola");
    expect(cleanReason("a".repeat(400))?.length).toBe(300);
  });
  test("labels", () => {
    expect(correctionLabel("not_mine")).toBe("No era para mí");
    expect(correctionLabel("was_mine")).toBe("Sí era trabajo");
  });
  test("isAutoClosed", () => {
    expect(isAutoClosed(mk("dm"))).toBe(false);
    expect(isAutoClosed({ conversation: { autoClosed: { at: "x", reason: "y" } } } as unknown as Item)).toBe(true);
  });
});
