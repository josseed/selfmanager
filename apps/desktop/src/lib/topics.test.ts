import { describe, expect, test } from "bun:test";
import type { SessionCard, TopicView } from "@/api";
import { liveState, newestUpdate, sectionSessions, splitTopics } from "./topics";

const card = (id: string, status: SessionCard["status"], verdict?: NonNullable<SessionCard["analysis"]>["verdict"], dismissed = false, updatedAt = "2026-01-01T00:00:00Z"): SessionCard => ({
  id, title: id, status, summary: "", projectId: "p", projectName: "p", updatedAt, url: "https://x", manual: false,
  analysis: verdict ? { verdict, reason: "", evidence: "", nextStep: "", analyzedAt: updatedAt, url: "https://a", dismissed } : null,
});
const topic = (id: string, counts: TopicView["counts"], olvidadas = 0, pinned = false): TopicView => ({
  id, name: id, summary: "", pinned, x: 0, y: 0, sessions: [], counts, analysisSummary: null, analyzedAt: null,
  flags: { olvidadas, innecesarias: 0 }, analyzing: null, queued: false,
});

describe("sectionSessions", () => {
  test("orders sections and drops empty ones", () => {
    const r = sectionSessions([
      card("a", "done"), card("b", "done", "olvidada"), card("c", "working"), card("d", "done", "innecesaria"),
      card("e", "done", "vigente"), card("f", "waiting", "olvidada", true),
    ]);
    expect(r.map((s) => [s.key, s.cards.map((c) => c.id)])).toEqual([
      ["atencion", ["b"]], ["innecesarias", ["d"]], ["encurso", ["c", "e"]], ["terminadas", ["a"]], ["descartadas", ["f"]],
    ]);
  });
  test("empty input", () => expect(sectionSessions([])).toEqual([]));
});

describe("splitTopics", () => {
  test("active by status or olvidadas, pinned first", () => {
    const r = splitTopics([topic("q", { done: 2 }), topic("w", { working: 1 }), topic("o", { done: 1 }, 2), topic("p", { waiting: 1 }, 0, true)]);
    expect(r.active.map((t) => t.id)).toEqual(["p", "w", "o"]);
    expect(r.quiet.map((t) => t.id)).toEqual(["q"]);
  });
});

describe("liveState", () => {
  test("priority", () => {
    expect(liveState({ waiting: 1, working: 2 })).toEqual({ label: "1 te espera", tone: "urgent" });
    expect(liveState({ working: 2 })).toEqual({ label: "2 trabajando", tone: "info" });
    expect(liveState({ failed: 1, done: 3 }).label).toBe("1 falló");
    expect(liveState({ done: 3 }).label).toBe("todo terminado");
  });
});

test("newestUpdate", () => {
  expect(newestUpdate([card("a", "done", undefined, false, "2026-01-01T00:00:00Z"), card("b", "done", undefined, false, "2026-02-01T00:00:00Z")])).toBe("2026-02-01T00:00:00Z");
  expect(newestUpdate([])).toBeNull();
});
