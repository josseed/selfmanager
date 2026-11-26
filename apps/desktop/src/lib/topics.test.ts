import { describe, expect, test } from "bun:test";
import type { AgentMap, SessionCard, TopicView } from "@/api";
import { liveState, newestUpdate, recentOnly, sectionSessions } from "./topics";

const card = (id: string, status: SessionCard["status"], verdict?: NonNullable<SessionCard["analysis"]>["verdict"], dismissed = false, updatedAt = "2026-01-01T00:00:00Z"): SessionCard => ({
  id, title: id, status, summary: "", projectId: "p", projectName: "p", updatedAt, url: "https://x", manual: false,
  analysis: verdict ? { verdict, reason: "", evidence: "", nextStep: "", analyzedAt: updatedAt, url: "https://a", dismissed } : null,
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

describe("recentOnly", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  const day = 86_400_000;
  const c = (id: string, daysAgo: number, verdict?: "olvidada" | "innecesaria") => ({
    id, title: id, status: "done", summary: "", projectId: "p", projectName: "p", url: "", manual: false,
    updatedAt: new Date(now - daysAgo * day).toISOString(),
    analysis: verdict ? { verdict, reason: "", evidence: "", nextStep: "", analyzedAt: "", url: "", dismissed: false } : null,
  }) as SessionCard;
  const t = (id: string, sessions: SessionCard[], pinned = false) => ({
    id, name: id, summary: "", pinned, x: 0, y: 0, sessions, counts: {}, analysisSummary: null, analyzedAt: null,
    flags: { olvidadas: 1, innecesarias: 0 }, analyzing: null, queued: false, areaId: "x", pulse: 0,
  }) as TopicView;
  const map = {
    topics: [t("a", [c("a1", 2), c("a2", 40, "olvidada")]), t("b", [c("b1", 45)]), t("p", [c("p1", 60)], true)],
    areas: [{ id: "x", name: "X", color: "#000", pinned: false, topicIds: ["a", "b", "p"], pulse: 0 }],
    unsorted: [c("u1", 1), c("u2", 90)],
  } as unknown as AgentMap;

  test("drops old sessions, empty topics (not pinned) and recomputes flags", () => {
    const r = recentOnly(map, now);
    expect(r.topics.map((x) => x.id)).toEqual(["a", "p"]);
    expect(r.topics[0]!.sessions.map((s) => s.id)).toEqual(["a1"]);
    expect(r.topics[0]!.flags.olvidadas).toBe(0);
    expect(r.areas[0]!.topicIds).toEqual(["a", "p"]);
    expect(r.unsorted.map((s) => s.id)).toEqual(["u1"]);
  });
});
