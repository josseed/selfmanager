import { describe, expect, test } from "bun:test";
import { OTHERS_ID, enclose, fitLabel, layoutBubbles, packCircles, topicRadius, MIN_TOPIC_R } from "./bubbles";
import type { BubbleGroupIn } from "./bubbles";

const grp = (id: string, ...sessions: number[]): BubbleGroupIn => ({ id, label: id, topics: sessions.map((s, i) => ({ id: `${id}-${i}`, sessions: s })) });
const sample = [grp("a", 12, 5, 3, 1, 1, 2), grp("b", 4, 4, 1), grp("c", 30, 1), grp(OTHERS_ID, 1, 2, 1)];

describe("topicRadius", () => {
  test("min radius and sqrt growth", () => {
    expect(topicRadius(1)).toBe(MIN_TOPIC_R);
    expect(topicRadius(0)).toBe(MIN_TOPIC_R);
    expect(topicRadius(16)).toBeCloseTo(36);
    expect(topicRadius(25)).toBeGreaterThan(topicRadius(16));
  });
});

describe("packCircles", () => {
  test("no overlaps", () => {
    const radii = [30, 14, 14, 22, 18, 14, 14, 40, 14, 25];
    const p = packCircles(radii);
    for (let i = 0; i < radii.length; i++)
      for (let j = i + 1; j < radii.length; j++)
        expect(Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y)).toBeGreaterThanOrEqual(radii[i] + radii[j]);
  });
  test("deterministic", () => {
    expect(packCircles([20, 14, 30])).toEqual(packCircles([20, 14, 30]));
  });
  test("empty and single", () => {
    expect(packCircles([])).toEqual([]);
    expect(packCircles([20])).toEqual([{ x: 0, y: 0 }]);
  });
});

describe("enclose", () => {
  test("contains every circle", () => {
    const radii = [30, 14, 22, 14];
    const pts = packCircles(radii);
    const c = enclose(pts, radii);
    pts.forEach((p, i) => expect(Math.hypot(p.x - c.x, p.y - c.y) + radii[i]).toBeLessThanOrEqual(c.r + 1e-6));
  });
});

describe("layoutBubbles", () => {
  test("topics lie inside their area and do not overlap", () => {
    const l = layoutBubbles(sample, 900);
    for (const g of l.groups) {
      for (const t of g.topics) expect(Math.hypot(t.cx - g.cx, t.cy - g.cy) + t.r).toBeLessThanOrEqual(g.r + 1e-6);
      for (let i = 0; i < g.topics.length; i++)
        for (let j = i + 1; j < g.topics.length; j++) {
          const a = g.topics[i], b = g.topics[j];
          expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeGreaterThanOrEqual(a.r + b.r);
        }
    }
  });
  test("areas do not overlap and stay inside the width and height", () => {
    for (const w of [300, 600, 1200]) {
      const l = layoutBubbles(sample, w);
      for (const g of l.groups) {
        expect(g.cx - g.r).toBeGreaterThanOrEqual(-1e-6);
        expect(g.cx + g.r).toBeLessThanOrEqual(w + 1e-6);
        expect(g.cy + g.r).toBeLessThanOrEqual(l.height + 1e-6);
        expect(g.labelY).toBeGreaterThanOrEqual(-1e-6);
      }
      for (let i = 0; i < l.groups.length; i++)
        for (let j = i + 1; j < l.groups.length; j++) {
          const a = l.groups[i], b = l.groups[j];
          expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeGreaterThan(a.r + b.r);
        }
    }
  });
  test("deterministic", () => {
    expect(layoutBubbles(sample, 800)).toEqual(layoutBubbles(sample, 800));
  });
  test("busier area is bigger", () => {
    const l = layoutBubbles([grp("small", 2, 1), grp("mid", 8, 5, 3), grp("big", 30, 20, 10, 6)], 1000);
    const r = (id: string) => l.groups.find((g) => g.id === id)!.r;
    expect(r("mid")).toBeGreaterThan(r("small"));
    expect(r("big")).toBeGreaterThan(r("mid"));
  });
  test("keeps order, Otros last and with its sessions", () => {
    const l = layoutBubbles(sample, 1000);
    expect(l.groups.map((g) => g.id)).toEqual(["a", "b", "c", OTHERS_ID]);
    expect(l.groups[3].sessions).toBe(4);
    expect(l.groups[3].topics).toHaveLength(3);
  });
  test("empty group gets a minimum circle; no groups gives zero height", () => {
    expect(layoutBubbles([grp("e")], 500).groups[0].r).toBeGreaterThan(0);
    expect(layoutBubbles([], 500).height).toBe(0);
  });
});

describe("fitLabel", () => {
  test("fits, ellipsizes or gives up", () => {
    expect(fitLabel("Hola", 11, 100)).toBe("Hola");
    expect(fitLabel("Un nombre bastante largo", 11, 50)?.endsWith("…")).toBe(true);
    expect(fitLabel("Un nombre bastante largo", 11, 12)).toBeNull();
  });
});
