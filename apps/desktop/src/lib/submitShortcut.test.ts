import { describe, expect, test } from "bun:test";
import { isSubmitShortcut, onSubmitShortcut } from "./submitShortcut";

const ev = (o: Record<string, unknown>) => ({ key: "Enter", metaKey: false, ctrlKey: false, ...o }) as never;

describe("isSubmitShortcut", () => {
  test("meta or ctrl + Enter", () => {
    expect(isSubmitShortcut(ev({ metaKey: true }))).toBe(true);
    expect(isSubmitShortcut(ev({ ctrlKey: true }))).toBe(true);
  });
  test("plain Enter and other keys are not", () => {
    expect(isSubmitShortcut(ev({}))).toBe(false);
    expect(isSubmitShortcut(ev({ key: "k", metaKey: true }))).toBe(false);
  });
  test("ignored while composing", () => {
    expect(isSubmitShortcut(ev({ metaKey: true, nativeEvent: { isComposing: true } }))).toBe(false);
    expect(isSubmitShortcut(ev({ metaKey: true, isComposing: true }))).toBe(false);
  });
});

describe("onSubmitShortcut", () => {
  test("calls fn only when enabled, always prevents default", () => {
    let calls = 0, prevented = 0;
    const e = ev({ metaKey: true, preventDefault: () => { prevented++; } });
    onSubmitShortcut(() => { calls++; }, true)(e);
    onSubmitShortcut(() => { calls++; }, false)(e);
    expect(calls).toBe(1);
    expect(prevented).toBe(2);
  });
});
