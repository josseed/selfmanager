import { describe, expect, test } from "bun:test";
import type { Item } from "@/api";
import { agentIdentityMissing, agentReplyOption, hasThread, isReanalyzing, replyLabels, selectionAfterRefresh, staysAfterReply } from "./replyBox";

const it = (o: object) => o as unknown as Item;
const msg = (id: string, threadKey: string) => ({ id, threadKey });
const conv = (kind: string, messages: number, analyzedAt = "2026-01-01T10:00:00Z") => ({ ref: { kind }, messages, analyzedAt });

describe("hasThread / labels", () => {
  test("top-level message without answers creates a thread", () => {
    const i = it({ message: msg("a1:C1:1.1", "C1:1.1"), conversation: conv("thread", 1) });
    expect(hasThread(i)).toBe(false);
    expect(replyLabels(false)).toEqual({ hint: "Crea un hilo", button: "Responder en hilo" });
  });
  test("a message inside a thread, or a root with answers, is a thread", () => {
    expect(hasThread(it({ message: msg("a1:C1:2.2", "C1:1.1"), conversation: conv("thread", 2) }))).toBe(true);
    expect(hasThread(it({ message: msg("a1:C1:1.1", "C1:1.1"), conversation: conv("thread", 3) }))).toBe(true);
    expect(hasThread(it({ message: msg("a1:C1:1.1", "C1:1.1"), conversation: conv("thread", 1) }), 4)).toBe(true);
    expect(replyLabels(true)).toEqual({ hint: "Se envía dentro del hilo", button: "Responder" });
  });
  test("a DM with several messages but no thread still creates one", () => {
    expect(hasThread(it({ message: msg("a1:D1:5.5", "D1:5.5"), conversation: conv("dm", 6) }))).toBe(false);
  });
  test("no message: no thread", () => expect(hasThread(it({}))).toBe(false));
});

describe("isReanalyzing", () => {
  test("from the send until a newer analysis", () => {
    expect(isReanalyzing(it({ repliedAt: "2026-01-01T11:00:00Z", conversation: conv("dm", 2) }))).toBe(true);
    expect(isReanalyzing(it({ repliedAt: "2026-01-01T09:00:00Z", conversation: conv("dm", 2) }))).toBe(false);
  });
  test("never sent, or not a conversation", () => {
    expect(isReanalyzing(it({ repliedAt: null, conversation: conv("dm", 2) }))).toBe(false);
    expect(isReanalyzing(it({ repliedAt: "2026-01-01T11:00:00Z" }))).toBe(false);
  });
  test("staysAfterReply only for conversations", () => {
    expect(staysAfterReply(it({ conversation: conv("dm", 1) }))).toBe(true);
    expect(staysAfterReply(it({}))).toBe(false);
  });
});

describe("selectionAfterRefresh", () => {
  test("keeps the selection while listed", () => expect(selectionAfterRefresh(["a", "b", "c"], ["a", "b", "c"], "b")).toBe("b"));
  test("moves to the next that is still listed, else the previous", () => {
    expect(selectionAfterRefresh(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
    expect(selectionAfterRefresh(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
  });
  test("empty / unknown", () => {
    expect(selectionAfterRefresh([], ["x"], null)).toBe("x");
    expect(selectionAfterRefresh(["a"], [], "a")).toBe(null);
  });
});

describe("agentReplyOption", () => {
  const agent = { name: "Nani", avatarUrl: null, signature: null, byDefault: true };
  const base = {
    activeSpaceId: "sp1",
    spaces: [{ id: "sp1", name: "Trabajo", letter: "T", color: "#000", agent }],
    accounts: [
      { id: "s1", spaceId: "sp1", kind: "slack", name: "Acme" },
      { id: "s2", spaceId: "sp1", kind: "slack", name: "Acme", agentBot: { botId: "B", userId: "U", name: "sm" } },
      { id: "g1", spaceId: "sp1", kind: "google", name: "yo@x.com" },
      { id: "d1", spaceId: "sp1", kind: "discord", name: "Srv" },
    ],
    connectors: [
      { kind: "slack", sendsAs: "you" }, { kind: "google", sendsAs: "you" }, { kind: "discord", sendsAs: "bot" },
    ],
  } as unknown as Parameters<typeof agentReplyOption>[0];
  const item = (accountId: string) => ({ spaceId: "sp1", message: { accountId } }) as unknown as Parameters<typeof agentReplyOption>[1];

  test("sin identidad en el espacio no se ofrece", () => {
    expect(agentReplyOption({ ...base, spaces: [{ ...base.spaces[0]!, agent: null }] }, item("s1"))).toBeNull();
  });
  test("Discord ya responde como bot: no se ofrece", () => {
    expect(agentReplyOption(base, item("d1"))).toBeNull();
  });
  test("Slack con bot sale con su nombre; sin bot y correo van firmados", () => {
    expect(agentReplyOption(base, item("s2"))!.note).toMatch(/^Sale como Nani \(bot\)/);
    expect(agentReplyOption(base, item("s1"))!.note).toMatch(/«Enviado con Self Manager» al pie/);
    expect(agentReplyOption(base, item("g1"))!.note).toMatch(/«Enviado con Self Manager» al final/);
    expect(agentReplyOption(base, item("g1"))!.identity.byDefault).toBe(true);
  });
});

describe("agentIdentityMissing", () => {
  const st = (agent: unknown) => ({
    activeSpaceId: "sp1",
    spaces: [{ id: "sp1", agent }],
    accounts: [{ id: "s1", kind: "slack" }, { id: "d1", kind: "discord" }],
    connectors: [{ kind: "slack", sendsAs: "you" }, { kind: "discord", sendsAs: "bot" }],
  }) as unknown as Parameters<typeof agentIdentityMissing>[0];
  const item = (accountId: string) => ({ spaceId: "sp1", message: { accountId } }) as unknown as Parameters<typeof agentIdentityMissing>[1];
  test("avisa solo si falta la identidad y el conector responde como tú", () => {
    expect(agentIdentityMissing(st(null), item("s1"))).toBe(true);
    expect(agentIdentityMissing(st({ name: "Nani" }), item("s1"))).toBe(false);
    expect(agentIdentityMissing(st(null), item("d1"))).toBe(false);
  });
});
