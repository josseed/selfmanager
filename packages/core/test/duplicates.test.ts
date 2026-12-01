import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnalysisEngine, pairId, parseDuplicates } from "../src/agents/analysis";
import { DuplicateEngine, mergePrompt, parseContextReply } from "../src/agents/duplicates";
import { TopicEngine } from "../src/agents/topics";
import type { AgentAdapter, AgentModel } from "../src/agents/types";
import type { AgentSession, AgentStatus } from "../src/model";
import { Store } from "../src/store";

const NOW0 = Date.parse("2026-06-10T12:00:00Z");
const now = NOW0;
const hoursAgo = (h: number) => new Date(NOW0 - h * 3_600_000).toISOString();

class FakeAdapter implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  running = true;
  starts: { projectId: string; prompt: string; title: string; model?: AgentModel }[] = [];
  threads = new Map<string, { status: AgentStatus; lastReply: string | null }>();
  messages = new Map<string, { role: string; text: string }[]>();
  async detect() { return { installed: true, running: this.running }; }
  async listProjects() { return []; }
  async listSessions() { return []; }
  async addProject() { return "analysis-proj"; }
  async readThread(id: string) { return this.messages.get(id) ?? []; }
  async start(projectId: string, prompt: string, title: string, model?: AgentModel) {
    this.starts.push({ projectId, prompt, title, model });
    const id = `th${this.starts.length}`;
    this.threads.set(id, { status: "working", lastReply: null });
    return { id, adapter: "t3", projectId, title, status: "working" as const, lastMessage: "", updatedAt: new Date(now).toISOString(), url: `https://t3/${id}` };
  }
  async get(id: string) {
    return { ...(this.threads.get(id) ?? { status: "failed" as const, lastReply: null }), url: `https://t3/${id}` };
  }
  finish(id: string, reply: string | null, status: AgentStatus = "done") {
    this.threads.set(id, { status, lastReply: reply });
  }
}

let store: Store;
let adapter: FakeAdapter;
let analysis: AnalysisEngine;
let dups: DuplicateEngine;
let topics: TopicEngine;

const putSession = (id: string, projectId: string, hours: number, status: AgentStatus = "done") =>
  store.put("agentSession", { id, adapter: "t3", projectId, title: `sesión ${id}`, status, lastMessage: `último ${id}`, updatedAt: hoursAgo(hours), url: `https://t3/s/${id}` } satisfies AgentSession);

const reply = (duplicates: unknown) =>
  `Listo.\n\`\`\`json\n${JSON.stringify({ topicSummary: "r", sessions: [{ id: "a", verdict: "vigente" }, { id: "b", verdict: "olvidada" }, { id: "c", verdict: "terminada" }], duplicates })}\n\`\`\``;

/** Runs the topic analysis of t1 and answers it with `duplicates`. */
async function analyze(duplicates: unknown) {
  for (const id of ["a", "b", "c"]) store.delete("sessionAnalysis", id);
  await analysis.analyzeTopic("s1", "t1");
  const run = store.list("analysisRun", "s1").find((r) => r.status === "working")!;
  adapter.finish(run.threadId, reply(duplicates));
  await analysis.poll();
}

beforeEach(async () => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-dups-")));
  adapter = new FakeAdapter();
  analysis = new AnalysisEngine({ store, adapter, now: () => now, dataDir: mkdtempSync(join(tmpdir(), "sm-data-")) });
  dups = new DuplicateEngine({ store, adapter, analysis, now: () => now });
  topics = new TopicEngine({ store, adapter, ai: async () => null, now: () => now, analysis });
  store.put("space", { id: "s1", name: "Mi Espacio", letter: "M", color: "#111111", order: 0 });
  store.put("agentProject", { id: "pa", adapter: "t3", name: "alpha", path: "/code/alpha", spaceId: "s1" });
  store.put("agentProject", { id: "pb", adapter: "t3", name: "beta", path: "/code/beta", spaceId: "s1" });
  putSession("a", "pa", 200);
  putSession("b", "pb", 50);
  putSession("c", "pa", 100);
  store.put("topic", { id: "t1", spaceId: "s1", name: "Tema", summary: "", pinned: false, nameByUser: false, x: 0, y: 0, createdAt: hoursAgo(1000) });
  for (const id of ["a", "b", "c"]) store.put("sessionTopic", { id, spaceId: "s1", topicId: "t1", manual: false });
  await analysis.setSettings("s1", { enabled: true, contextPath: mkdtempSync(join(tmpdir(), "sm-ctx-")) });
});

describe("parseo", () => {
  test("parseDuplicates descarta entradas malas y normaliza el par", () => {
    const known = new Set(["a", "b", "c"]);
    expect(parseDuplicates(undefined, known)).toEqual([]);
    expect(parseDuplicates([
      { ids: ["b", "a"], reason: "lo mismo", keep: "nueva" },
      { ids: ["a", "b"], reason: "otra vez", keep: "b" }, // same pair: last wins
      { ids: ["a", "a"] }, { ids: ["a", "x"] }, { ids: ["a"] }, null, "x",
      { ids: ["c", "a"], keep: "zzz" },
    ], known)).toEqual([
      { a: "a", b: "b", reason: "otra vez", keep: "b" },
      { a: "a", b: "c", reason: "", keep: null },
    ]);
  });

  test("parseContextReply y mergePrompt", () => {
    expect(parseContextReply(null)).toBeString();
    expect(parseContextReply("sin json")).toBeString();
    expect(parseContextReply('```json\n{"title":"x"}\n```')).toBeString();
    expect(parseContextReply('```json\n{"title":" T ","context":" ## Objetivo "}\n```')).toEqual({ title: "T", text: "## Objetivo" });
    const p = mergePrompt([{ title: "A", url: "u1" }, { title: "B", url: "" }], "CTX", "wait");
    expect(p).toContain("- «A» (u1)\n- «B»");
    expect(p).toContain("CTX");
    expect(p).toContain("espera mis instrucciones");
    expect(mergePrompt([], "x", "go")).toContain("sigue con lo pendiente");
  });
});

describe("detección", () => {
  test("el análisis guarda pares abiertos; el mapa los muestra salvo si una sesión trabaja", async () => {
    await analyze([{ ids: ["a", "b"], reason: "mismo trabajo", keep: "nueva" }]);
    expect(analysis.view("s1").error).toBeNull();
    const m = topics.map("s1");
    expect(m.duplicates).toEqual([{ id: "a|b", topicId: "t1", a: "a", b: "b", reason: "mismo trabajo", keep: null, detectedAt: expect.any(String), context: null }]);
    putSession("b", "pb", 0, "working");
    expect(topics.map("s1").duplicates).toEqual([]);
  });

  test("un par rechazado no vuelve a proponerse; deshacer lo reabre", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: "a" }]);
    expect(dups.reject("s1", "a|b", true)).toBe(true);
    expect(topics.map("s1").duplicates).toEqual([]);
    await analyze([{ ids: ["a", "b"], reason: "de nuevo", keep: "a" }]);
    expect(topics.map("s1").duplicates).toEqual([]);
    dups.reject("s1", "a|b", false);
    expect(topics.map("s1").duplicates.map((d) => d.id)).toEqual(["a|b"]);
    expect(dups.reject("s1", "zz", true)).toBe(false);
  });
});

describe("unir", () => {
  test("quedarse con una: la otra queda unida, sale de los contadores, y se puede deshacer", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: "a" }]);
    store.put("item", { id: "analysis-b", spaceId: "s1", state: "open" } as never);
    expect(dups.keep("s1", "a|b", "c")).toBe(false);
    expect(dups.keep("s1", "a|b", "a")).toBe(true);
    const m = topics.map("s1");
    const b = m.topics[0]!.sessions.find((s) => s.id === "b")!;
    expect(b.mergedInto).toEqual({ id: "a", title: "sesión a" });
    expect(m.topics[0]!.flags.olvidadas).toBe(0); // b was "olvidada"
    expect(m.duplicates).toEqual([]);
    expect(store.get("item", "analysis-b")?.state).toBe("done");
    expect(() => dups.keep("s1", "a|b", "a")).toThrow("Este par ya se resolvió");
    expect(dups.undo("s1", "a|b")).toBe(true);
    expect(topics.map("s1").topics[0]!.sessions.find((s) => s.id === "b")!.mergedInto).toBeNull();
    expect(topics.map("s1").duplicates.map((d) => d.id)).toEqual(["a|b"]);
  });

  test("contexto rápido: sin IA, con lo de ambas sesiones, la más antigua primero", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: null }]);
    adapter.messages.set("b", [{ role: "user", text: "haz B" }, { role: "assistant", text: "hice B" }]);
    expect(await dups.context("s1", "a|b", "raw")).toBe(true);
    const c = topics.map("s1").duplicates[0]!.context!;
    expect(c).toMatchObject({ mode: "raw", status: "done", title: "sesión b", error: null });
    expect(c.text.indexOf("«sesión a»")).toBeLessThan(c.text.indexOf("«sesión b»"));
    expect(c.text).toContain("haz B");
    expect(c.text).toContain("assistant: último a"); // no thread: falls back to the last message
  });

  test("contexto con IA: lanza un hilo de solo lectura en el proyecto de análisis y lo sigue", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: null }]);
    const before = adapter.starts.length;
    await dups.context("s1", "a|b", "ai");
    const st = adapter.starts[before]!;
    expect(st.projectId).toBe("analysis-proj");
    expect(st.prompt).toContain("SOLO LECTURA");
    expect(st.prompt).toContain("### Sesión a");
    expect(topics.map("s1").duplicates[0]!.context).toMatchObject({ mode: "ai", status: "working" });
    await expect(dups.context("s1", "a|b", "ai")).rejects.toMatchObject({ status: 409 });
    adapter.finish(`th${before + 1}`, 'ok\n```json\n{"title":"Nuevo","context":"## Objetivo\\nX"}\n```');
    await dups.poll();
    expect(topics.map("s1").duplicates[0]!.context).toMatchObject({ status: "done", title: "Nuevo", text: "## Objetivo\nX" });
  });

  test("contexto con IA falla con texto fijo si la respuesta no sirve o si el análisis está apagado", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: null }]);
    await dups.context("s1", "a|b", "ai");
    adapter.finish(`th${adapter.starts.length}`, "nada útil");
    await dups.poll();
    expect(topics.map("s1").duplicates[0]!.context).toMatchObject({ status: "failed", error: "La respuesta no trae el bloque JSON" });
    await analysis.setSettings("s1", { enabled: false });
    await expect(dups.context("s1", "a|b", "ai")).rejects.toMatchObject({ status: 409 });
  });

  test("sesión nueva: se crea en el proyecto de la más reciente, en el mismo tema, y ambas quedan unidas", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: null }]);
    const n = adapter.starts.length;
    expect(await dups.mergeNew("s1", "a|b", { title: "Unida", context: "## Objetivo\nX", start: "wait" })).toBe(true);
    const st = adapter.starts[n]!;
    expect(st).toMatchObject({ projectId: "pb", title: "Unida", model: undefined });
    expect(st.prompt).toContain("- «sesión a» (https://t3/s/a)\n- «sesión b» (https://t3/s/b)");
    expect(st.prompt).toContain("espera mis instrucciones");
    const id = `th${n + 1}`;
    const t = topics.map("s1").topics[0]!;
    expect(t.sessions.find((s) => s.id === id)).toMatchObject({ title: "Unida", manual: true, mergedInto: null });
    expect(t.sessions.filter((s) => s.mergedInto?.id === id).map((s) => s.id).sort()).toEqual(["a", "b"]);
    expect(() => dups.undo("s1", "a|b")).toThrow("no se puede deshacer");
  });

  test("sesión nueva: T3 apagado da 409 y no cambia nada", async () => {
    await analyze([{ ids: ["a", "b"], reason: "x", keep: null }]);
    adapter.running = false;
    await expect(dups.mergeNew("s1", "a|b", { title: "U", context: "x", start: "go" })).rejects.toMatchObject({ status: 409 });
    expect(store.list("sessionMerge", "s1")).toEqual([]);
    expect(topics.map("s1").duplicates.map((d) => d.id)).toEqual([pairId("b", "a")]);
  });
});
