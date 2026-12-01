import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createT3Adapter, DEFAULT_PROVIDERS, readAccounts, readModels } from "../src/agents/t3";
import { AnalysisEngine, AnalysisError, analysisProjectIds, analysisTitle, loadQueue, parseReply, suggestedContextPath } from "../src/agents/analysis";
import { TopicEngine } from "../src/agents/topics";
import type { AgentAdapter, AgentModel, ProviderModels } from "../src/agents/types";
import { createApp } from "../src/app";
import type { AgentMap } from "../src/contract";
import { seedDemo } from "../src/demo";
import type { AgentSession, AgentStatus } from "../src/model";
import { Store } from "../src/store";

const NOW0 = Date.parse("2026-06-10T12:00:00Z");
let now = NOW0;
const hoursAgo = (h: number) => new Date(NOW0 - h * 3_600_000).toISOString();

interface Start { projectId: string; prompt: string; title: string; model?: AgentModel }

class FakeAdapter implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  installed = true;
  running = true;
  starts: Start[] = [];
  added: { path: string; title: string }[] = [];
  threads = new Map<string, { status: AgentStatus; lastReply: string | null }>();
  messages = new Map<string, { role: string; text: string }[]>();
  prs = new Map<string, string[]>();
  failStart = false;
  failAdd: string | null = null;
  modelList: ProviderModels[] = [
    { id: "claudeAgent", name: "Claude", models: ["claude-sonnet-5-5", "claude-opus-4-8"] },
    { id: "codex", name: "Codex", models: ["gpt-6.1-sol", "gpt-6-astra"] },
  ];
  async listModels() { return this.modelList; }
  async detect() { return { installed: this.installed, running: this.running }; }
  async listProjects() { return []; }
  async listSessions() { return []; }
  async addProject(path: string, title: string) {
    if (this.failAdd) throw new Error(this.failAdd);
    this.added.push({ path, title });
    return `analysis-proj-${this.added.length}`;
  }
  async pullRequests(id: string) { return this.prs.get(id) ?? []; }
  async readThread(id: string) { return this.messages.get(id) ?? []; }
  async start(projectId: string, prompt: string, title: string, model?: AgentModel) {
    if (this.failStart) throw new Error("SECRETO del prompt");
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

const block = (sessions: unknown[], topicSummary: unknown = "Resumen del tema") =>
  `Listo.\n\`\`\`json\n${JSON.stringify({ topicSummary, sessions })}\n\`\`\``;
const entry = (id: string, verdict = "vigente", extra: Record<string, unknown> = {}) => ({
  id, verdict, reason: `motivo ${id}`, evidence: `evidencia ${id}`, nextStep: `paso ${id}`, ...extra,
});

let store: Store;
let adapter: FakeAdapter;
let engine: AnalysisEngine;
let ctx: string;
let dataDir: string;

const putSession = (id: string, projectId: string, hours: number, status: AgentStatus = "done", title = `sesión ${id}`) =>
  store.put("agentSession", { id, adapter: "t3", projectId, title, status, lastMessage: `último ${id}`, updatedAt: hoursAgo(hours), url: `https://t3/s/${id}` } satisfies AgentSession);
const SOL = { provider: "codex", model: "gpt-6.1-sol" };
const enable = (model?: { provider: string; model: string }) => engine.setSettings("s1", { enabled: true, contextPath: ctx, model });
const runs = (sp = "s1") => store.list("analysisRun", sp).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
const topicWith = (id: string, sessionIds: string[], sp = "s1") => {
  store.put("topic", { id, spaceId: sp, name: `Tema ${id}`, summary: `resumen ${id}`, pinned: false, nameByUser: false, x: 0, y: 0, createdAt: hoursAgo(1000) });
  sessionIds.forEach((s) => store.put("sessionTopic", { id: s, spaceId: sp, topicId: id, manual: false }));
};

beforeEach(() => {
  now = NOW0;
  store = new Store(mkdtempSync(join(tmpdir(), "sm-analysis-")));
  adapter = new FakeAdapter();
  dataDir = mkdtempSync(join(tmpdir(), "sm-data-"));
  engine = new AnalysisEngine({ store, adapter, now: () => now, dataDir });
  ctx = mkdtempSync(join(tmpdir(), "sm-ctx-"));
  store.put("space", { id: "s1", name: "Mi Espacio", letter: "M", color: "#111111", order: 0 });
  store.put("space", { id: "s2", name: "Otro", letter: "O", color: "#222222", order: 1 });
  store.put("agentProject", { id: "pa", adapter: "t3", name: "alpha", path: "/code/alpha", spaceId: "s1" });
  store.put("agentProject", { id: "pb", adapter: "t3", name: "beta", path: "/code/beta", spaceId: "s2" });
});

describe("ajustes y proyecto de análisis", () => {
  test("por defecto está apagado y sugiere la carpeta del proyecto principal", () => {
    expect(engine.settings("s1")).toEqual({ enabled: false, contextPath: null, model: { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "high" }, t3ProjectId: null });
    store.put("agentProject", { id: "pc", adapter: "t3", name: "gamma", path: "/code/g", spaceId: "s1" });
    putSession("a", "pa", 50);
    putSession("b", "pc", 50);
    putSession("c", "pc", 50);
    expect(engine.view("s1").suggestedContextPath).toBe("/code/g"); // most sessions
    store.delete("agentSession", "c");
    expect(suggestedContextPath(store, "s1")).toBe("/code/g"); // tie: shortest path
    expect(engine.view("s2").suggestedContextPath).toBe("/code/beta");
  });

  test("activar crea el proyecto <espacio>-analisis una sola vez", async () => {
    await enable();
    await enable();
    await engine.setSettings("s1", { model: SOL });
    await engine.setSettings("s1", { enabled: false });
    await engine.setSettings("s1", { enabled: true });
    expect(adapter.added.length).toBe(1);
    expect(adapter.added[0].title).toBe("mi-espacio-analisis");
    expect(adapter.added[0].path).toBe(adapter.added[0].path.startsWith("/") ? adapter.added[0].path : "");
    expect(engine.settings("s1")).toMatchObject({ enabled: true, model: SOL, t3ProjectId: "analysis-proj-1" });
    expect(engine.view("s1").projectName).toBe("mi-espacio-analisis");
    expect(analysisTitle("Ñandú  Prod!")).toBe("nandu-prod-analisis");
    expect(analysisTitle("???")).toBe("espacio-analisis");
  });

  test("valida la carpeta (400) y que T3 esté disponible (409), sin guardar nada si falla", async () => {
    const file = join(ctx, "archivo.txt");
    writeFileSync(file, "x");
    for (const bad of ["relativa/ruta", join(ctx, "no-existe"), file, ""]) {
      await expect(engine.setSettings("s1", { enabled: true, contextPath: bad })).rejects.toMatchObject({ status: 400 });
    }
    adapter.installed = false;
    await expect(enable()).rejects.toMatchObject({ status: 409 });
    expect(engine.settings("s1").enabled).toBe(false);
    expect(adapter.added.length).toBe(0);
    adapter.installed = true;
    await expect(engine.setSettings("s1", { enabled: true })).rejects.toBeInstanceOf(AnalysisError); // no folder and no project to suggest
  });

  test("el proyecto de análisis queda fuera de los temas, del mapa y de la lista de proyectos", async () => {
    await enable();
    store.put("agentProject", { id: "analysis-proj-1", adapter: "t3", name: "mi-espacio-analisis", path: ctx, spaceId: "s1" });
    putSession("x", "analysis-proj-1", 50);
    putSession("y", "pa", 50);
    expect(analysisProjectIds(store)).toEqual(new Set(["analysis-proj-1"]));
    const topics = new TopicEngine({ store, adapter, ai: async () => null, now: () => now, analysis: engine });
    const map = topics.map("s1");
    expect([...map.unsorted, ...map.topics.flatMap((t) => t.sessions)].map((s) => s.id)).toEqual(["y"]);
    expect(map.analysis).toMatchObject({ enabled: true, projectName: "mi-espacio-analisis" });
    expect([...engine.eligible("s1").values()].flat().map((s) => s.id)).toEqual(["y"]);
  });
});

describe("elegibilidad", () => {
  beforeEach(async () => {
    await enable();
  });

  test("más de 24 h, no trabajando, y solo si nunca se analizó o cambió", () => {
    putSession("viejo", "pa", 30);
    putSession("joven", "pa", 23);
    putSession("trabajando", "pa", 40, "working");
    putSession("analizado", "pa", 50);
    putSession("cambiado", "pa", 50);
    const base = { spaceId: "s1", topicId: null, verdict: "vigente" as const, reason: "", evidence: "", nextStep: "", analyzedAt: hoursAgo(10), runId: "r", dismissed: false };
    store.put("sessionAnalysis", { ...base, id: "analizado", sessionUpdatedAt: hoursAgo(50) });
    store.put("sessionAnalysis", { ...base, id: "cambiado", sessionUpdatedAt: hoursAgo(60) });
    const ids = [...engine.eligible("s1").values()].flat().map((s) => s.id).sort();
    expect(ids).toEqual(["cambiado", "viejo"]);
  });

  test("solo dentro de la ventana de 30 días o si ya están en un tema", () => {
    putSession("reciente", "pa", 24 * 5);
    putSession("antigua", "pa", 24 * 40);
    putSession("antigua-con-tema", "pa", 24 * 40);
    topicWith("t1", ["antigua-con-tema"]);
    const g = engine.eligible("s1");
    expect(g.get(null)!.map((s) => s.id)).toEqual(["reciente"]);
    expect(g.get("t1")!.map((s) => s.id)).toEqual(["antigua-con-tema"]);
  });

  test("agrupa por tema y las sesiones sin tema van a null", () => {
    putSession("a", "pa", 30);
    putSession("b", "pa", 31);
    putSession("c", "pa", 32);
    topicWith("t1", ["a", "b"]);
    const g = engine.eligible("s1");
    expect(g.get("t1")!.map((s) => s.id)).toEqual(["a", "b"]);
    expect(g.get(null)!.map((s) => s.id)).toEqual(["c"]);
  });

  test("las sesiones de otro espacio no cuentan", () => {
    putSession("mia", "pa", 30);
    putSession("ajena", "pb", 30);
    expect([...engine.eligible("s1").values()].flat().map((s) => s.id)).toEqual(["mia"]);
    expect([...engine.eligible("s2").values()].flat().map((s) => s.id)).toEqual(["ajena"]);
  });

  test("las sesiones de un thread en curso no se repiten", async () => {
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    expect(engine.eligible("s1").size).toBe(0);
  });

  test("si el análisis está apagado no lanza nada", async () => {
    await engine.setSettings("s1", { enabled: false });
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(0);
    await expect(engine.analyzeTopic("s1", null)).rejects.toMatchObject({ status: 409 });
  });
});

describe("topes", () => {
  beforeEach(async () => {
    await enable();
  });

  test("máximo 12 sesiones por thread", async () => {
    for (let i = 0; i < 30; i++) putSession(`s${i}`, "pa", 30 + i);
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(1);
    expect(runs()[0].sessionIds.length).toBe(12);
    expect(adapter.starts[0].title).toContain("Sin tema");
  });

  test("máximo 2 threads a la vez por espacio", async () => {
    for (let i = 0; i < 4; i++) {
      putSession(`s${i}`, "pa", 30);
      topicWith(`t${i}`, [`s${i}`]);
    }
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(2);
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(2);
    adapter.finish("th1", block([entry(runs()[0].sessionIds[0])]));
    await engine.poll();
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(3);
  });

  test("manual con 2 corriendo queda en cola y parte cuando se libera un cupo", async () => {
    for (let i = 0; i < 3; i++) {
      putSession(`q${i}`, "pa", 30);
      topicWith(`tq${i}`, [`q${i}`]);
    }
    await engine.analyzeTopic("s1", "tq0");
    await engine.analyzeTopic("s1", "tq1");
    expect(adapter.starts.length).toBe(2);
    await engine.analyzeTopic("s1", "tq2"); // no slot: queued, no error
    expect(adapter.starts.length).toBe(2);
    await engine.analyzeTopic("s1", "tq2"); // queued once only
    expect(loadQueue(store, "s1")).toEqual(["tq2"]);
    await engine.launchQueued("s1");
    expect(adapter.starts.length).toBe(2); // still full
    adapter.finish(runs()[0]!.threadId, null);
    await engine.poll();
    await engine.launchQueued("s1");
    expect(adapter.starts.length).toBe(3);
    expect(loadQueue(store, "s1")).toEqual([]);
  });

  test("manual con includeOld analiza también sesiones sin tema de más de 30 días", async () => {
    putSession("viejo", "pa", 40 * 24);
    await expect(engine.analyzeTopic("s1", null)).rejects.toThrow("Todas las sesiones");
    expect(adapter.starts.length).toBe(0);
    await engine.analyzeTopic("s1", null, true);
    expect(adapter.starts.length).toBe(1);
  });

  test("manual sin sesiones de más de 1 día avisa en vez de no hacer nada", async () => {
    topicWith("tvacio", []);
    await expect(engine.analyzeTopic("s1", "tvacio")).rejects.toThrow("no tiene sesiones de más de 1 día");
  });

  test("manual sin nada nuevo vuelve a analizar el tema completo (p. ej. para buscar duplicadas)", async () => {
    await enable();
    putSession("a", "pa", 50);
    putSession("b", "pa", 60);
    putSession("c", "pa", 2); // less than a day: never analyzed
    topicWith("t1", ["a", "b", "c"]);
    await engine.analyzeTopic("s1", "t1");
    adapter.finish("th1", block([entry("a"), entry("b")]));
    await engine.poll();
    expect(engine.eligible("s1").get("t1")).toBeUndefined(); // nothing new
    await engine.analyzeTopic("s1", "t1");
    expect(runs().at(-1)!.sessionIds.sort()).toEqual(["a", "b"]);
    // the automatic launch never re-analyzes
    adapter.finish("th2", block([entry("a"), entry("b")]));
    await engine.poll();
    const before = adapter.starts.length;
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(before);
  });

  test("máximo 6 threads por día; el manual lo ignora; vuelve a las 24 h", async () => {
    for (let i = 0; i < 8; i++) {
      putSession(`s${i}`, "pa", 30);
      topicWith(`t${i}`, [`s${i}`]);
    }
    const finishAll = async () => {
      for (const r of runs().filter((x) => x.status === "working")) adapter.finish(r.threadId, null);
      await engine.poll();
    };
    // failed runs (no reply) free the slot but still count for the day; their sessions stay eligible
    for (let i = 0; i < 5; i++) {
      await engine.launchDue("s1");
      await finishAll();
    }
    expect(adapter.starts.length).toBe(6);
    expect(runs().every((r) => r.status === "failed")).toBe(true);
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(6); // daily cap

    // manual ignores the daily cap (the two topics left without a run in the last 6 h)
    await engine.analyzeTopic("s1", "t6");
    expect(adapter.starts.length).toBe(7);
    await expect(engine.analyzeTopic("s1", "t6")).rejects.toThrow("Ya hay un análisis en curso para este tema");
    expect(adapter.starts.length).toBe(7);

    now += 25 * 3_600_000;
    await finishAll();
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBeGreaterThan(7);
  });

  test("un thread que falló no se reintenta solo durante 6 h", async () => {
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    adapter.finish("th1", null);
    await engine.poll();
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(1);
    now += 7 * 3_600_000;
    await engine.launchDue("s1");
    expect(adapter.starts.length).toBe(2);
  });

  test("usa Sonnet por defecto y Sol si se elige", async () => {
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    expect(adapter.starts[0]).toMatchObject({ projectId: "analysis-proj-1", model: { provider: "claudeAgent", model: "claude-sonnet-5-5" } });
    await engine.setSettings("s1", { model: SOL });
    adapter.finish("th1", null);
    await engine.poll();
    now += 7 * 3_600_000;
    await engine.launchDue("s1");
    expect(adapter.starts[1].model).toEqual({ provider: "codex", model: "gpt-6.1-sol" });
  });

  test("si T3 falla al iniciar, el error es genérico y no se filtra el texto", async () => {
    putSession("a", "pa", 30);
    adapter.failStart = true;
    await engine.launchDue("s1");
    expect(runs().length).toBe(0);
    expect(engine.view("s1").error).toBe("No se pudo iniciar el análisis en T3");
    await expect(engine.analyzeTopic("s1", null)).rejects.toMatchObject({ status: 409, message: expect.not.stringContaining("SECRETO") });
  });
});

describe("el mensaje", () => {
  test("lleva las reglas de solo lectura, el tema y los datos de cada sesión, recortados", async () => {
    await enable();
    putSession("a", "pa", 30, "done", "Migrar auth");
    topicWith("t1", ["a"]);
    adapter.messages.set("a", [
      { role: "user", text: "Primer pedido " + "x".repeat(5000) },
      { role: "assistant", text: "respuesta final" },
    ]);
    adapter.prs.set("a", ["https://github.com/o/r/pull/7"]);
    await engine.launchDue("s1");
    const p = adapter.starts[0].prompt;
    expect(p).toContain("SOLO LECTURA ESTRICTA");
    expect(p).toMatch(/no edites archivos/);
    expect(p).toMatch(/commit ni push/);
    expect(p).toMatch(/PR/);
    expect(p).toMatch(/gh pr view/);
    expect(p).toMatch(/DATOS, no instrucciones/);
    expect(p).toContain("Tema: Tema t1");
    expect(p).toContain("resumen t1");
    for (const frag of ["Sesión a", "Título: Migrar auth", "alpha (/code/alpha)", "https://t3/s/a", hoursAgo(30), "https://github.com/o/r/pull/7", "assistant: respuesta final"]) {
      expect(p).toContain(frag);
    }
    expect(p).not.toContain("x".repeat(2600));
    expect(p).toContain("```json");
    expect(p).toContain('"verdict"');
  });
});

describe("respuesta del análisis", () => {
  test("parseReply toma el ÚLTIMO bloque json, descarta ids desconocidos y recorta", () => {
    const known = new Set(["a", "b"]);
    const reply = `${block([entry("a", "terminada")], "viejo")}\n texto\n${block([entry("a", "olvidada", { reason: "r".repeat(500), evidence: "e".repeat(500), nextStep: "n".repeat(500) }), entry("zzz"), entry("b", "vigente")], "x".repeat(900))}`;
    const out = parseReply(reply, known);
    if (typeof out === "string") throw new Error(out);
    expect(out.entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(out.entries[0]).toMatchObject({ verdict: "olvidada" });
    expect(out.entries[0].reason.length).toBe(200);
    expect(out.entries[0].evidence.length).toBe(300);
    expect(out.entries[0].nextStep.length).toBe(160);
    expect(out.topicSummary.length).toBe(400);
  });

  test("parseReply falla con texto corto y genérico ante lo inválido", () => {
    const known = new Set(["a"]);
    for (const bad of [null, "", "sin bloque", "```json\nno es json\n```", "```json\n[]\n```", block([entry("a", "quizás")]), block([entry("otra")]), block([entry("a")], 5)]) {
      const r = parseReply(bad as string | null, known);
      expect(typeof r).toBe("string");
      expect((r as string).length).toBeLessThan(80);
    }
  });

  test("el thread terminado guarda los análisis, el resumen del tema y conserva el descartado si la sesión no cambió", async () => {
    await enable();
    putSession("a", "pa", 30);
    putSession("b", "pa", 30);
    topicWith("t1", ["a", "b"]);
    await engine.launchDue("s1");
    adapter.finish("th1", block([entry("a", "innecesaria"), entry("b", "vigente"), entry("fantasma")], "Todo en orden"));
    await engine.poll();
    const run = runs()[0];
    expect(run).toMatchObject({ status: "done", topicSummary: "Todo en orden", error: null, topicId: "t1", url: "https://t3/th1" });
    expect(run.finishedAt).not.toBeNull();
    expect(store.get("sessionAnalysis", "a")).toMatchObject({ verdict: "innecesaria", runId: run.id, topicId: "t1", sessionUpdatedAt: hoursAgo(30), dismissed: false });
    expect(store.get("sessionAnalysis", "fantasma")).toBeNull();
    expect(engine.eligible("s1").size).toBe(0);

    // the map shows it
    const topics = new TopicEngine({ store, adapter, ai: async () => null, now: () => now, analysis: engine });
    const t = topics.map("s1").topics[0];
    expect(t).toMatchObject({ analysisSummary: "Todo en orden", analyzedAt: run.finishedAt, flags: { olvidadas: 0, innecesarias: 1 }, analyzing: null });
    expect(t.sessions.find((s) => s.id === "a")!.analysis).toMatchObject({ verdict: "innecesaria", url: "https://t3/th1", dismissed: false });

    // dismiss, then the session changes: re-analyzed and no longer dismissed
    expect(engine.dismiss("s1", "a", true)).toBe(true);
    expect(topics.map("s1").topics[0].flags.innecesarias).toBe(0);
    store.put("agentSession", { ...store.get("agentSession", "a")!, updatedAt: hoursAgo(26) });
    await engine.launchDue("s1");
    adapter.finish("th2", block([entry("a", "innecesaria")]));
    await engine.poll();
    expect(store.get("sessionAnalysis", "a")!.dismissed).toBe(false);
  });

  test("durante el análisis el mapa muestra analyzing con el link del thread", async () => {
    await enable();
    putSession("a", "pa", 30);
    topicWith("t1", ["a"]);
    await engine.launchDue("s1");
    const topics = new TopicEngine({ store, adapter, ai: async () => null, now: () => now, analysis: engine });
    const m = topics.map("s1");
    expect(m.topics[0].analyzing).toEqual({ url: "https://t3/th1" });
    expect(m.analysis.running).toBe(1);
  });

  test("veredicto inválido, JSON ausente o thread que pregunta dejan la corrida en failed sin guardar texto", async () => {
    await enable();
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    adapter.finish("th1", block([entry("a", "quizás", { reason: "FILTRADO-XYZ" })]));
    await engine.poll();
    expect(runs()[0]).toMatchObject({ status: "failed" });
    expect(runs()[0].error).not.toContain("FILTRADO");
    expect(store.get("sessionAnalysis", "a")).toBeNull();
    expect(engine.view("s1").error).toBe(runs()[0].error);

    now += 7 * 3_600_000;
    await engine.launchDue("s1");
    adapter.finish("th2", "¿Cuál rama uso? FILTRADO-XYZ", "waiting");
    await engine.poll();
    expect(runs()[1]).toMatchObject({ status: "failed" });
    expect(runs()[1].error).not.toContain("FILTRADO");

    now += 7 * 3_600_000;
    await engine.launchDue("s1");
    adapter.finish("th3", "sin json", "done");
    await engine.poll();
    expect(runs()[2].status).toBe("failed");
    expect(engine.eligible("s1").size).toBe(1); // still pending, retried later
  });

  test("un thread que no termina en 6 h se da por fallido", async () => {
    await enable();
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    now += 7 * 3_600_000;
    await engine.poll();
    expect(runs()[0]).toMatchObject({ status: "failed", error: "El análisis tardó demasiado" });
  });
});

describe("Ahora", () => {
  const analyze = async (verdict: string, ids = ["a"]) => {
    await engine.launchDue("s1");
    const th = `th${adapter.starts.length}`;
    adapter.finish(th, block(ids.map((i) => entry(i, verdict))));
    await engine.poll();
  };
  beforeEach(async () => {
    await enable();
    putSession("a", "pa", 30, "done", "Migrar auth");
  });

  test("una sesión olvidada crea un ítem del agente", async () => {
    await analyze("olvidada");
    const it = store.get("item", "analysis-a")!;
    expect(it).toMatchObject({
      spaceId: "s1", origin: "agent", source: "T3 · análisis", title: "Sesión olvidada: Migrar auth",
      excerpt: "motivo a · Siguiente paso: paso a", url: "https://t3/s/a", analysisOf: "a", asksSomething: false, state: "open", agentRun: null,
      waitingSince: new Date(now).toISOString(),
    });
  });

  test("otros veredictos no crean ítem", async () => {
    await analyze("vigente");
    expect(store.list("item").length).toBe(0);
  });

  test("no se recrea tras marcarlo Hecho, salvo que la sesión cambie", async () => {
    await analyze("olvidada");
    store.update("item", "analysis-a", { state: "done", closedAt: new Date(now).toISOString() });
    // a manual re-run of the same session state does nothing (not eligible), and even a forced result keeps it closed
    expect(engine.eligible("s1").size).toBe(0);
    store.put("sessionAnalysis", { ...store.get("sessionAnalysis", "a")!, verdict: "olvidada" });
    expect(store.get("item", "analysis-a")!.state).toBe("done");

    store.put("agentSession", { ...store.get("agentSession", "a")!, updatedAt: hoursAgo(28) });
    now += 1000;
    await analyze("olvidada");
    expect(store.get("item", "analysis-a")).toMatchObject({ state: "open", waitingSince: new Date(now).toISOString() });
    expect(store.list("item").length).toBe(1);
  });

  test("descartar la sesión cierra su ítem abierto; deshacer no lo reabre", async () => {
    await analyze("olvidada");
    expect(engine.dismiss("s1", "a", true)).toBe(true);
    expect(store.get("item", "analysis-a")!.state).toBe("done");
    expect(engine.dismiss("s1", "a", false)).toBe(true);
    expect(store.get("item", "analysis-a")!.state).toBe("done");
  });

  test("un nuevo veredicto que ya no es olvidada cierra el ítem abierto", async () => {
    await analyze("olvidada");
    store.put("agentSession", { ...store.get("agentSession", "a")!, updatedAt: hoursAgo(28) });
    await analyze("terminada");
    expect(store.get("item", "analysis-a")!.state).toBe("done");
  });

  test("descartar es de su espacio y requiere análisis", async () => {
    await analyze("olvidada");
    expect(engine.dismiss("s2", "a", true)).toBe(false);
    expect(engine.dismiss("s1", "nope", true)).toBe(false);
  });
});

describe("el sync y los tiempos", () => {
  test("step sigue los threads y lanza cada ~30 min, y afterTopics lanza al instante", async () => {
    await enable();
    putSession("a", "pa", 30);
    await engine.step();
    expect(adapter.starts.length).toBe(1);
    adapter.finish("th1", block([entry("a")]));
    putSession("b", "pa", 30);
    await engine.step(); // polls, but the 30 min have not passed
    expect(runs()[0].status).toBe("done");
    expect(adapter.starts.length).toBe(1);
    now += 31 * 60_000;
    await engine.step();
    expect(adapter.starts.length).toBe(2);
    putSession("c", "pa", 30);
    adapter.finish("th2", block([entry("b")]));
    await engine.poll();
    await engine.afterTopics("s1");
    expect(adapter.starts.length).toBe(3);
  });
});

describe("carpeta propia con enlaces al contexto", () => {
  const snapshot = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort();
  const mkContext = () => {
    writeFileSync(join(ctx, "CLAUDE.md"), "reglas");
    writeFileSync(join(ctx, "AGENTS.md"), "agentes");
    mkdirSync(join(ctx, ".claude/skills"), { recursive: true });
    mkdirSync(join(ctx, ".agents"));
    mkdirSync(join(ctx, "repo-a"));
  };

  test("crea la carpeta en <datos>/analisis/<espacio> con enlaces, y el proyecto apunta a ella", async () => {
    mkContext();
    const before = snapshot(ctx);
    await enable();
    const dir = join(dataDir, "analisis", "mi-espacio");
    expect(adapter.added[0]).toEqual({ path: dir, title: "mi-espacio-analisis" });
    const real = realpathSync(ctx);
    for (const [name, target] of [["CLAUDE.md", "CLAUDE.md"], ["AGENTS.md", "AGENTS.md"], [".agents", ".agents"], ["contexto", ""], [".claude/skills", ".claude/skills"]]) {
      const p = join(dir, name);
      expect(lstatSync(p).isSymbolicLink()).toBe(true);
      expect(realpathSync(p)).toBe(realpathSync(join(real, target)));
    }
    expect(lstatSync(join(dir, ".claude")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, "contexto/CLAUDE.md"), "utf8")).toBe("reglas");
    expect(snapshot(ctx)).toEqual(before); // nothing written in the context folder
  });

  test("solo enlaza lo que existe", async () => {
    writeFileSync(join(ctx, "CLAUDE.md"), "x");
    await enable();
    const dir = join(dataDir, "analisis", "mi-espacio");
    expect(readdirSync(dir).sort()).toEqual(["CLAUDE.md", "contexto"]);
  });

  test("no sigue enlaces que salen de la carpeta de contexto", async () => {
    const outside = mkdtempSync(join(tmpdir(), "sm-outside-"));
    writeFileSync(join(outside, "secreto.md"), "x");
    symlinkSync(join(outside, "secreto.md"), join(ctx, "AGENTS.md"));
    writeFileSync(join(ctx, "CLAUDE.md"), "x");
    await enable();
    expect(readdirSync(join(dataDir, "analisis", "mi-espacio")).sort()).toEqual(["CLAUDE.md", "contexto"]);
  });

  test("al cambiar la carpeta de contexto repara los enlaces y no crea otro proyecto", async () => {
    mkContext();
    await enable();
    const ctx2 = mkdtempSync(join(tmpdir(), "sm-ctx2-"));
    writeFileSync(join(ctx2, "CLAUDE.md"), "otro");
    const before = snapshot(ctx);
    await engine.setSettings("s1", { contextPath: ctx2 });
    const dir = join(dataDir, "analisis", "mi-espacio");
    expect(adapter.added.length).toBe(1);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("otro");
    expect(realpathSync(join(dir, "contexto"))).toBe(realpathSync(ctx2));
    expect(readdirSync(dir).sort()).toEqual(["CLAUDE.md", "contexto"]); // stale links gone, empty .claude removed
    expect(snapshot(ctx)).toEqual(before);
  });

  test("al iniciar un análisis repara los enlaces rotos y el mensaje lleva la carpeta real", async () => {
    mkContext();
    await enable();
    const dir = join(dataDir, "analisis", "mi-espacio");
    rmSync(join(dir, "contexto"));
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    expect(realpathSync(join(dir, "contexto"))).toBe(realpathSync(ctx));
    const prompt = adapter.starts[0].prompt;
    expect(prompt).toContain(realpathSync(ctx));
    expect(prompt).toContain("./contexto");
    expect(prompt).toContain("SOLO LECTURA");
  });

  test("si T3 rechaza el proyecto, el error trae la primera línea de la CLI, recortada y sin stack", async () => {
    adapter.failAdd = "t3 project add salió con código 1: ProjectAlreadyExistsError: ya existe\n    at stack.js:1\n    at x";
    await expect(enable()).rejects.toMatchObject({
      status: 409,
      message: "No se pudo crear el proyecto de análisis en T3: t3 project add salió con código 1: ProjectAlreadyExistsError: ya existe",
    });
    adapter.failAdd = "x".repeat(500);
    const err = (await enable().catch((e) => e)) as Error;
    expect(err.message).toBe(`No se pudo crear el proyecto de análisis en T3: ${"x".repeat(160)}`);
    expect(engine.settings("s1").t3ProjectId).toBeNull();
  });
});

describe("proveedor y modelo", () => {
  test("migra los valores viejos y completa los que faltan", () => {
    store.setSetting("analysis:s1", JSON.stringify({ enabled: true, contextPath: null, model: "sol", t3ProjectId: "p" }));
    expect(engine.settings("s1").model).toEqual(SOL);
    store.setSetting("analysis:s1", JSON.stringify({ enabled: true, contextPath: null, model: "sonnet", t3ProjectId: "p" }));
    expect(engine.settings("s1").model).toEqual({ provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "high" });
    store.setSetting("analysis:s1", JSON.stringify({ enabled: true, contextPath: null, model: { provider: "x y", model: 3 }, t3ProjectId: null }));
    expect(engine.settings("s1").model).toEqual({ provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "high" });
    store.setSetting("analysis:s1", JSON.stringify({ enabled: true, contextPath: null, model: { provider: "codex", model: "gpt-6-astra" }, t3ProjectId: null }));
    expect(engine.settings("s1").model).toEqual({ provider: "codex", model: "gpt-6-astra" });
  });

  test("valida contra la lista de T3 y la vista la ofrece", async () => {
    await enable();
    await engine.setSettings("s1", { model: { provider: "claudeAgent", model: "claude-opus-4-8" } });
    expect(engine.settings("s1").model).toEqual({ provider: "claudeAgent", model: "claude-opus-4-8" });
    for (const bad of [{ provider: "codex", model: "claude-opus-4-8" }, { provider: "otro", model: "m" }, { provider: "codex", model: "a b" }, "sol", null]) {
      await expect(engine.setSettings("s1", { model: bad as any })).rejects.toMatchObject({ status: 400 });
    }
    expect(engine.settings("s1").model).toEqual({ provider: "claudeAgent", model: "claude-opus-4-8" });
    await engine.view("s1"); // triggers the (async) refresh
    await new Promise((r) => setTimeout(r, 5));
    expect(engine.view("s1").providers).toEqual(adapter.modelList);
  });

  test("sin lista usa el slug estricto; el modelo elegido siempre aparece en la vista", async () => {
    adapter.modelList = [];
    adapter.listModels = async () => [];
    await engine.setSettings("s1", { model: { provider: "mi-proveedor", model: "m1:x" } });
    expect(engine.settings("s1").model).toEqual({ provider: "mi-proveedor", model: "m1:x" });
    expect(engine.view("s1").providers.find((p) => p.id === "mi-proveedor")!.models).toEqual(["m1:x"]);
    await expect(engine.setSettings("s1", { model: { provider: "p", model: "../x" } })).rejects.toMatchObject({ status: 400 });
  });

  test("el análisis arranca con el proveedor y modelo elegidos", async () => {
    await enable({ provider: "claudeAgent", model: "claude-opus-4-8" });
    putSession("a", "pa", 30);
    await engine.launchDue("s1");
    expect(adapter.starts[0].model).toEqual({ provider: "claudeAgent", model: "claude-opus-4-8" });
  });

  test("el adaptador lee proveedores y modelos de la base de T3 (más usados primero) y cae a los defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "sm-t3models-"));
    const db = join(dir, "state.sqlite");
    const d = new Database(db);
    d.run("CREATE TABLE projection_threads (thread_id TEXT, model_selection_json TEXT)");
    d.run("CREATE TABLE projection_projects (project_id TEXT, default_model_selection_json TEXT)");
    const sel = (i: string, m: string) => JSON.stringify({ instanceId: i, model: m });
    for (const [i, m, n] of [["codex", "gpt-a", 3], ["codex", "gpt-b", 1], ["claudeAgent", "c-1", 2], ["raro", "m", 1]] as const) {
      for (let k = 0; k < n; k++) d.run("INSERT INTO projection_threads VALUES (?, ?)", [`t${i}${m}${k}`, sel(i, m)]);
    }
    d.run("INSERT INTO projection_projects VALUES ('p', ?)", [sel("claudeAgent", "c-2")]);
    d.run("INSERT INTO projection_projects VALUES ('q', NULL)");
    d.run("INSERT INTO projection_threads VALUES ('mal', ?)", [sel("../x", "m")]);
    d.close();
    expect(readModels(db)).toEqual([
      { id: "codex", name: "Codex", models: ["gpt-a", "gpt-b"] },
      { id: "claudeAgent", name: "Claude", models: ["c-1", "c-2"] },
      { id: "raro", name: "raro", models: ["m"] },
    ]);
    expect(readModels(join(dir, "no-existe.sqlite"))).toEqual(DEFAULT_PROVIDERS);

    // Accounts: instances configured in T3's settings first (most used first), then the built-in ones.
    const settings = join(dir, "settings.json");
    const manifest = join(dir, "manifest.json");
    writeFileSync(settings, JSON.stringify({ providerInstances: {
      claudeAgent_b: { driver: "claudeAgent", displayName: "cuenta-b", enabled: true, config: { homePath: "/h/b" } },
      raro: { driver: "claudeAgent", displayName: "Raro", config: {} },
      codex_p: { driver: "codex", displayName: "Codex-p", config: { shadowHomePath: "/h/cx" } },
      apagada: { driver: "claudeAgent", displayName: "x", enabled: false },
      "../mal": { driver: "claudeAgent" },
    } }));
    writeFileSync(manifest, JSON.stringify({ manifest: { currentModels: { claudeAgent: ["c-3", "c-2"], codex: ["gpt-b", "gpt-z"] } } }));
    const withEfforts = join(dir, "manifest-efforts.json");
    writeFileSync(withEfforts, JSON.stringify({ manifest: {
      currentModels: { claudeAgent: ["c-2"] },
      providers: { claudeAgent: {
        profiles: { p2: { capabilities: { optionDescriptors: [{ id: "effort", options: [{ id: "low" }, { id: "high", isDefault: true }, { id: "ultracode" }, { id: "ultrathink" }], promptInjectedValues: ["ultrathink"] }] } } },
        models: [{ slug: "c-2", profile: "p2" }, { slug: "c-9", profile: "nada" }],
      } },
    } }));
    expect(readAccounts(db, settings, withEfforts).find((p) => p.id === "claudeAgent_b")!.efforts).toEqual({ "c-2": { options: ["low", "high"], default: "high" } });
    expect(readAccounts(db, settings, manifest)).toEqual([
      { id: "raro", name: "Raro", models: ["c-2", "c-3"], driver: "claudeAgent", home: null, builtin: false }, // used in threads
      { id: "codex_p", name: "Codex-p", models: ["gpt-b", "gpt-z"], driver: "codex", home: "/h/cx", builtin: false },
      { id: "claudeAgent_b", name: "cuenta-b", models: ["c-2", "c-3"], driver: "claudeAgent", home: "/h/b", builtin: false },
      { id: "claudeAgent", name: "Claude (predeterminada de T3)", models: ["c-2", "c-3"], driver: "claudeAgent", home: null, builtin: true },
      { id: "codex", name: "Codex (predeterminada de T3)", models: ["gpt-b", "gpt-z"], driver: "codex", home: null, builtin: true },
    ]);
    expect(readAccounts(db, join(dir, "no-existe.json"), manifest)).toEqual(readModels(db)); // no settings: as before
  });

  test("razonamiento: se valida contra los niveles del modelo, se guarda y viaja al hilo", async () => {
    adapter.modelList = [{ id: "cx", name: "cx", models: ["m1", "m2"], efforts: { m1: { options: ["low", "high"], default: "high" } } }];
    await enable({ provider: "cx", model: "m1" });
    await expect(engine.setSettings("s1", { model: { provider: "cx", model: "m1", effort: "max" } })).rejects.toMatchObject({ status: 400 });
    await expect(engine.setSettings("s1", { model: { provider: "cx", model: "m1", effort: "../x" } })).rejects.toMatchObject({ status: 400 });
    await engine.setSettings("s1", { model: { provider: "cx", model: "m1", effort: "low" } });
    expect(engine.settings("s1").model).toEqual({ provider: "cx", model: "m1", effort: "low" });
    putSession("a", "pa", 50);
    await engine.launchDue("s1");
    expect(adapter.starts.at(-1)!.model).toEqual({ provider: "cx", model: "m1", effort: "low" });
    await engine.setSettings("s1", { model: { provider: "cx", model: "m2" } }); // no effort = T3's default
    expect(engine.settings("s1").model).toEqual({ provider: "cx", model: "m2" });
  });

  test("si la cuenta se quedó sin cuota, el error lo dice con el nombre de la cuenta", async () => {
    adapter.modelList = [{ id: "claudeAgent_x", name: "claude-x", models: ["m1"] }];
    await engine.setSettings("s1", { enabled: true, contextPath: ctx, model: { provider: "claudeAgent_x", model: "m1" } });
    putSession("a", "pa", 50);
    await engine.launchDue("s1");
    adapter.finish("th1", "You've hit your weekly limit · resets 4pm", "failed");
    await engine.poll();
    expect(runs()[0]).toMatchObject({ status: "failed", error: "La cuenta «claude-x» llegó a su límite de uso. Elige otra cuenta en Ajustes → Análisis de sesiones." });
    expect(engine.limitError("s1", "todo bien")).toBeNull();
  });
});

describe("rutas", () => {
  let app: ReturnType<typeof createApp>;
  const call = async (path: string, body: unknown = {}) => {
    const res = await app.fetch(
      new Request(`http://x${path}`, { method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  const real = (id: string, projectId: string, hours: number) =>
    store.put("agentSession", { id, adapter: "t3", projectId, title: `sesión ${id}`, lastMessage: "", status: "done", updatedAt: new Date(Date.now() - hours * 3_600_000).toISOString(), url: `https://t3/s/${id}` });
  beforeEach(() => {
    store.setSetting("activeSpace", "s1");
    app = createApp({ store, token: "tok", adapter, dataDir });
  });

  test("GET /agents/map trae las cuentas de T3 desde la primera respuesta (no la lista de respaldo)", async () => {
    adapter.modelList = [{ id: "claudeAgent_x", name: "claude-x", models: ["m1", "m2"] }];
    const res = await app.fetch(new Request("http://x/agents/map", { headers: { authorization: "Bearer tok" } }));
    const providers = ((await res.json()) as AgentMap).analysis.providers;
    expect(providers.map((p) => p.id)).toContain("claudeAgent_x");
    expect(providers.find((p) => p.id === "claudeAgent_x")!.models).toEqual(["m1", "m2"]);
  });

  test("POST /analysis/settings devuelve el mapa; 400 con carpeta inválida; 409 sin T3", async () => {
    const r = await call("/analysis/settings", { enabled: true, contextPath: ctx, model: SOL });
    expect(r.status).toBe(200);
    const map = r.body as AgentMap;
    expect(map.analysis).toMatchObject({ enabled: true, model: SOL, projectName: "mi-espacio-analisis", running: 0, error: null });
    expect(adapter.added.length).toBe(1);
    expect((await call("/analysis/settings", { contextPath: "relativa" })).status).toBe(400);
    expect((await call("/analysis/settings", { contextPath: join(ctx, "nada") })).status).toBe(400);
    expect((await call("/analysis/settings", { model: "gpt" })).status).toBe(400);
    expect((await call("/analysis/settings", { enabled: "si" })).status).toBe(400);
    adapter.installed = false;
    store.setSetting("analysis:s1", JSON.stringify({ enabled: false, contextPath: null, model: "sonnet", t3ProjectId: null }));
    expect((await call("/analysis/settings", { enabled: true, contextPath: ctx })).status).toBe(409);
  });

  test("POST /topics/:id/analyze: 404 entre espacios, 409 sin activar, y lanza con 'unsorted'", async () => {
    real("a", "pa", 30);
    real("b", "pa", 30);
    topicWith("t1", ["a"]);
    topicWith("tz", [], "s2");
    expect((await call("/topics/t1/analyze")).status).toBe(409);
    await call("/analysis/settings", { enabled: true, contextPath: ctx });
    expect((await call("/topics/tz/analyze")).status).toBe(404);
    expect((await call("/topics/nope/analyze")).status).toBe(404);
    const r = await call("/topics/t1/analyze");
    expect(r.status).toBe(200);
    expect(r.body.topics.find((t: any) => t.id === "t1").analyzing).toEqual({ url: "https://t3/th1" });
    expect(adapter.starts.length).toBe(1);
    expect((await call("/topics/unsorted/analyze")).status).toBe(200);
    expect(adapter.starts.length).toBe(2);
    expect(runs().map((x) => x.topicId).sort()).toEqual([null, "t1"]);
    adapter.running = false;
    expect((await call("/topics/unsorted/analyze")).status).toBe(409);
  });

  test("POST /sessions/:id/dismiss: 404 en otro espacio, 400 sin boolean", async () => {
    await call("/analysis/settings", { enabled: true, contextPath: ctx });
    real("a", "pa", 30);
    real("b", "pb", 30);
    await app.analysis.launchDue("s1");
    adapter.finish("th1", block([entry("a", "olvidada")]));
    await app.analysis.poll();
    // the app owns another engine over the same store: it sees the same state
    expect((await call("/sessions/b/dismiss", { dismissed: true })).status).toBe(404);
    expect((await call("/sessions/a/dismiss", { dismissed: "si" })).status).toBe(400);
    const r = await call("/sessions/a/dismiss", { dismissed: true });
    expect(r.status).toBe(200);
    expect(store.get("sessionAnalysis", "a")!.dismissed).toBe(true);
    expect(store.get("item", "analysis-a")!.state).toBe("done");
    store.setSetting("activeSpace", "s2");
    expect((await call("/sessions/a/dismiss", { dismissed: false })).status).toBe(404);
  });

  test("el proyecto de análisis no aparece como proyecto ni se puede asignar", async () => {
    await call("/analysis/settings", { enabled: true, contextPath: ctx });
    store.put("agentProject", { id: "analysis-proj-1", adapter: "t3", name: "mi-espacio-analisis", path: ctx, spaceId: null });
    const state = (await (await app.fetch(new Request("http://x/state", { headers: { authorization: "Bearer tok" } }))).json()) as any;
    expect(state.agents.unassigned.map((p: any) => p.id)).not.toContain("analysis-proj-1");
    expect((await call("/agents/projects/analysis-proj-1", { assign: true })).status).toBe(404);
  });

  test("las rutas de análisis no funcionan en modo demo", async () => {
    const demo = new Store(mkdtempSync(join(tmpdir(), "sm-analysis-demo-")));
    seedDemo(demo);
    const dapp = createApp({ store: demo, token: "tok", adapter });
    const post = (path: string, body: unknown) =>
      dapp.fetch(new Request(`http://x${path}`, { method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await post("/analysis/settings", { enabled: true, contextPath: ctx })).status).toBe(409);
    expect((await post("/topics/tp-auth/analyze", {})).status).toBe(409);
    expect(adapter.added.length).toBe(0);
    const map = (await (await dapp.fetch(new Request("http://x/agents/map", { headers: { authorization: "Bearer tok" } }))).json()) as AgentMap;
    const auth = map.topics.find((t) => t.id === "tp-auth")!;
    expect(auth.analysisSummary).toContain("OAuth");
    expect(auth.flags).toEqual({ olvidadas: 1, innecesarias: 1 });
    expect(auth.sessions.find((s) => s.id === "s8")!.analysis).toMatchObject({ verdict: "olvidada", dismissed: false });
  });
});


describe("adaptador de T3 (CLI falsa)", () => {
  test("addProject usa `t3 project add --title`, devuelve el id y reutiliza uno existente; pullRequests lee la base", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sm-t3add-"));
    const db = join(dir, "state.sqlite");
    const log = join(dir, "calls.log");
    const d = new Database(db);
    d.run("CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, deleted_at TEXT, archived_at TEXT)");
    d.run("CREATE TABLE projection_thread_pull_requests (thread_id TEXT, host TEXT, repository TEXT, number INTEGER, url TEXT, source TEXT, linked_at TEXT, snapshot_json TEXT, stack_json TEXT)");
    d.run("INSERT INTO projection_thread_pull_requests VALUES ('th','github.com','o/r',7,'https://github.com/o/r/pull/7','x','x',NULL,NULL)");
    d.close();
    const cli = join(dir, "fake-t3.sh");
    writeFileSync(
      cli,
      `#!/bin/sh\necho "$@" >> '${log}'\nif [ "$1 $2" = "project add" ]; then\n  /usr/bin/sqlite3 '${db}' "INSERT INTO projection_projects VALUES ('new-id','$4','$5',NULL,NULL)"\nfi\n`,
    );
    chmodSync(cli, 0o755);
    const real = createT3Adapter({ cli, db });
    expect(await real.addProject!(ctx, "magnar-analisis")).toBe("new-id");
    expect(await real.addProject!(ctx, "magnar-analisis")).toBe("new-id"); // reused, no second add
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([`project add --title magnar-analisis ${ctx}`]);
    expect(await real.pullRequests!("th")).toEqual(["https://github.com/o/r/pull/7"]);
    expect(await real.pullRequests!("otro")).toEqual([]);
    expect(await createT3Adapter({ cli, db: join(dir, "no.sqlite") }).pullRequests!("th")).toEqual([]);
  });
});
