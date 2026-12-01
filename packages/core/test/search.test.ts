import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fold, queryWords, SessionSearch, snippet } from "../src/agents/search";
import { TopicEngine } from "../src/agents/topics";
import type { AgentAdapter } from "../src/agents/types";
import type { AI, AiHost, FindCandidate } from "../src/ai/types";
import { createApp } from "../src/app";
import type { SessionSearchRes } from "../src/contract";
import type { AgentSession } from "../src/model";
import { Store } from "../src/store";

class FakeAdapter implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  threads = new Map<string, { role: string; text: string }[]>();
  reads: string[] = [];
  down = false;
  async detect() { return { installed: true, running: true }; }
  async listProjects() { return []; }
  async listSessions() { return []; }
  async get() { return { status: "done" as const, lastReply: null, url: "u" }; }
  async readThread(id: string) {
    if (this.down) throw new Error("T3 no responde");
    this.reads.push(id);
    return this.threads.get(id) ?? [];
  }
}

const mkAI = (fn: (q: string, c: FindCandidate[]) => { id: string; reason: string }[]): AI => ({
  ready: async () => true,
  classify: async () => [],
  summarize: async () => [],
  draft: async () => "",
  agentPrompt: async () => "",
  brief: async () => "",
  digest: async () => [],
  cluster: async () => ({ topics: [] }),
  areas: async () => ({ areas: [] }),
  analyze: async () => [],
  findSessions: async (q, c) => {
    seen.push({ q, c });
    return fn(q, c);
  },
});
const seen: { q: string; c: FindCandidate[] }[] = [];
let aiFn: (q: string, c: FindCandidate[]) => { id: string; reason: string }[];
const host: AiHost = {
  providers: async () => [{ provider: "claude", displayName: "Claude Code", installed: true, version: "1", accounts: [{ account: "/h/.claude", label: "x", loggedIn: true }] }],
  forChoice: () => mkAI((q, c) => aiFn(q, c)),
};

let store: Store;
let adapter: FakeAdapter;
let clock: number;
let topics: TopicEngine;
let app: ReturnType<typeof createApp>;

const iso = (d: number) => new Date(Date.parse("2026-06-01T00:00:00Z") - d * 86_400_000).toISOString();
const put = (id: string, projectId: string, title: string, o: Partial<AgentSession> = {}) =>
  store.put("agentSession", { id, adapter: "t3", projectId, title, status: "done", lastMessage: "", updatedAt: iso(1), url: `https://t3/${id}`, ...o });
const thread = (id: string, ...texts: string[]) => adapter.threads.set(id, texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text })));
const mkIndex = (o: Partial<ConstructorParameters<typeof SessionSearch>[0]> = {}) =>
  new SessionSearch({ store, adapter, topics, now: () => clock, ...o });
/** Index everything now, with a private instance (the app's own is throttled). */
const indexAll = async () => {
  const ix = mkIndex({ batch: 1000 });
  await ix.step();
  return ix;
};
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: "Bearer tok", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: (await res.json()) as any };
};
const find = async (qs: string) => (await call("GET", `/agents/search?${qs}`)).body as SessionSearchRes;
const ids = (r: SessionSearchRes) => r.hits.map((h) => h.session.id);

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-search-")));
  adapter = new FakeAdapter();
  clock = 1_000_000;
  seen.length = 0;
  aiFn = () => [];
  store.put("space", { id: "s1", name: "Uno", letter: "U", color: "#111111", order: 0 });
  store.put("space", { id: "s2", name: "Dos", letter: "D", color: "#222222", order: 1 });
  store.put("agentProject", { id: "pa", adapter: "t3", name: "Alpha", path: "/a", spaceId: "s1" });
  store.put("agentProject", { id: "pb", adapter: "t3", name: "Beta", path: "/b", spaceId: "s2" });
  topics = new TopicEngine({ store, adapter, ai: async () => null });
  store.setSetting("ai.default", JSON.stringify({ provider: "claude", account: "/h/.claude" }));
  app = createApp({ store, token: "tok", adapter, ai: host });
});

describe("normalización", () => {
  test("minúsculas y sin acentos, misma longitud", () => {
    expect(fold("Canción ÁÉÍÓÚ Ñandú")).toBe("cancion aeiou nandu");
    expect(fold("café").length).toBe(4); // e + acento combinado se compone primero
    expect(queryWords("  Sesión  SESION búsqueda ")).toEqual(["sesion", "busqueda"]);
  });

  test("busca sin importar acentos ni mayúsculas", async () => {
    put("a", "pa", "Corregir CANCIÓN del módulo");
    expect(ids(await find("q=cancion"))).toEqual(["a"]);
    expect(ids(await find("q=MÓDULO"))).toEqual(["a"]);
    expect(ids(await find("q=zzz"))).toEqual([]);
  });
});

describe("coincidencias y orden", () => {
  test("todas las palabras deben aparecer, aunque en campos distintos", async () => {
    put("a", "pa", "Arreglar login", { lastMessage: "falta el token" });
    put("b", "pa", "Otra cosa");
    thread("b", "hablemos del login", "claro, el token expira");
    put("c", "pa", "Solo login");
    await indexAll();
    expect(ids(await find("q=login+token")).sort()).toEqual(["a", "b"]);
  });

  test("ranking: título > resumen/tema/proyecto > último mensaje > contenido; empate por fecha", async () => {
    put("content", "pa", "x1", { updatedAt: iso(0) });
    thread("content", "algo sobre zafiro en el hilo");
    put("last", "pa", "x2", { lastMessage: "mira el zafiro", updatedAt: iso(0) });
    put("sum", "pa", "x3", { updatedAt: iso(5) });
    store.put("sessionDigest", { id: "sum", spaceId: "s1", projectId: "pa", sessionUpdatedAt: iso(5), summary: "Pulir zafiro", keywords: [], area: "" });
    put("title-old", "pa", "Zafiro viejo", { updatedAt: iso(10) });
    put("title-new", "pa", "Zafiro nuevo", { updatedAt: iso(2) });
    store.put("topic", { id: "t", spaceId: "s1", name: "Zafiro tema", summary: "", pinned: false, nameByUser: false, x: 0, y: 0, createdAt: iso(9), areaId: null } as any);
    put("viaTopic", "pa", "x4", { updatedAt: iso(7) });
    store.put("sessionTopic", { id: "viaTopic", spaceId: "s1", topicId: "t", manual: false });
    await indexAll();
    const r = await find("q=zafiro");
    expect(ids(r)).toEqual(["title-new", "title-old", "sum", "viaTopic", "last", "content"]);
    expect(r.hits.map((h) => h.field)).toEqual(["title", "title", "summary", "topic", "lastMessage", "content"]);
    expect(r.hits[0].snippet).toBeNull();
    expect(r.hits[2].snippet).toBe("Pulir zafiro");
    expect(r.hits[3].topicName).toBe("Zafiro tema");
  });

  test("snippet del contenido con el texto original y puntos suspensivos", async () => {
    const long = `${"relleno ".repeat(40)}Aquí está la CONFIGURACIÓN del túnel SSH y más${" cola".repeat(60)}`;
    put("a", "pa", "Nada");
    thread("a", long);
    await indexAll();
    const h = (await find("q=configuracion")).hits[0];
    expect(h.field).toBe("content");
    expect(h.snippet!.startsWith("…")).toBe(true);
    expect(h.snippet!.endsWith("…")).toBe(true);
    expect(h.snippet).toContain("CONFIGURACIÓN del túnel");
    expect(h.snippet!.length).toBeLessThanOrEqual(163);
    expect(snippet("hola mundo", ["mundo"])).toBe("hola mundo");
  });

  test("filtro de estado, q vacío (más recientes) y límite", async () => {
    put("old", "pa", "Vieja", { updatedAt: iso(400), status: "failed" });
    put("mid", "pa", "Media", { updatedAt: iso(50), status: "working" });
    put("new", "pa", "Nueva", { updatedAt: iso(1), status: "failed" });
    expect(ids(await find("q="))).toEqual(["new", "mid", "old"]); // todas las edades
    expect(ids(await find("q=&status=failed"))).toEqual(["new", "old"]);
    expect(ids(await find("q=&limit=1"))).toEqual(["new"]);
    expect(ids(await find("q=a&status=working"))).toEqual(["mid"]);
    expect((await call("GET", "/agents/search?status=raro")).status).toBe(400);
  });

  test("solo sesiones del espacio activo (y no las de proyectos ocultos de análisis)", async () => {
    put("mine", "pa", "Compartido");
    put("other", "pb", "Compartido");
    thread("other", "Compartido");
    await indexAll();
    expect(ids(await find("q=compartido"))).toEqual(["mine"]);
    expect(ids(await find("q="))).toEqual(["mine"]);
  });
});

describe("índice de contenido", () => {
  test("incremental: lee 5 por tick, throttle por reloj, y solo las sesiones que cambiaron", async () => {
    for (let i = 0; i < 12; i++) put(`n${i}`, "pa", `S${i}`, { updatedAt: iso(i) });
    const ix = mkIndex();
    await ix.step();
    expect(adapter.reads).toEqual(["n0", "n1", "n2", "n3", "n4"]); // más recientes primero
    expect(ix.progress("s1")).toEqual({ indexed: 5, total: 12, running: true });
    await ix.step(); // aún no pasaron 10 s
    expect(adapter.reads.length).toBe(5);
    clock += 10_000;
    await ix.step();
    expect(adapter.reads.length).toBe(10);
    clock += 10_000;
    await ix.step();
    expect(adapter.reads.length).toBe(12);
    expect(ix.progress("s1")).toEqual({ indexed: 12, total: 12, running: false });
    clock += 10_000;
    await ix.step();
    expect(adapter.reads.length).toBe(12); // nada cambió
    put("n3", "pa", "S3", { updatedAt: iso(-1) });
    clock += 10_000;
    await ix.step();
    expect(adapter.reads.slice(12)).toEqual(["n3"]);
  });

  test("error de T3: se detiene sin lanzar, reintenta más tarde", async () => {
    put("a", "pa", "A");
    put("b", "pa", "B");
    adapter.down = true;
    const ix = mkIndex();
    await ix.step();
    expect(ix.error).toBe("T3 no responde");
    expect(ix.progress("s1")).toEqual({ indexed: 0, total: 2, running: false });
    adapter.down = false;
    clock += 10_000;
    await ix.step(); // aún en espera de reintento
    expect(adapter.reads).toEqual([]);
    clock += 60_000;
    await ix.step();
    expect(ix.error).toBeNull();
    expect(adapter.reads.length).toBe(2);
  });

  test("se borran las filas de sesiones eliminadas y de espacios quitados", async () => {
    put("a", "pa", "A");
    put("b", "pb", "B");
    const ix = await indexAll();
    const count = () => (store.db.query("SELECT COUNT(*) AS n FROM session_index").get() as { n: number }).n;
    expect(count()).toBe(2);
    store.delete("agentSession", "a");
    clock += 10_000;
    await ix.step();
    expect(count()).toBe(1);
    store.delete("space", "s2");
    ix.prune();
    expect(count()).toBe(0);
  });

  test("tope de tamaño por sesión", async () => {
    put("a", "pa", "A");
    thread("a", "x".repeat(400_000));
    await indexAll();
    const r = store.db.query("SELECT length(text) AS n FROM session_index WHERE session_id = 'a'").get() as { n: number };
    expect(r.n).toBe(300_000);
  });

  test("la respuesta trae el progreso del índice", async () => {
    put("a", "pa", "A");
    expect((await find("q=")).index).toEqual({ indexed: 0, total: 1, running: true });
    await indexAll();
    expect((await find("q=")).index).toEqual({ indexed: 1, total: 1, running: false });
  });
});

describe("POST /agents/search/ai", () => {
  test("devuelve el orden y los motivos de la IA, ignora ids desconocidos y repetidos", async () => {
    put("a", "pa", "Uno", { updatedAt: iso(3) });
    put("b", "pa", "Dos", { updatedAt: iso(2) });
    put("c", "pa", "Tres", { updatedAt: iso(1) });
    put("x", "pb", "Ajena");
    aiFn = () => [{ id: "b", reason: "mejor" }, { id: "x", reason: "ajena" }, { id: "nope", reason: "?" }, { id: "a", reason: "segunda" }, { id: "b", reason: "dup" }];
    const r = await call("POST", "/agents/search/ai", { q: "algo vago" });
    expect(r.status).toBe(200);
    expect(r.body.hits.map((h: any) => [h.session.id, h.reason])).toEqual([["b", "mejor"], ["a", "segunda"]]);
    expect(seen[0].q).toBe("algo vago");
    expect(seen[0].c.map((c) => c.id).sort()).toEqual(["a", "b", "c"]); // sin sesiones de otros espacios
  });

  test("candidatos: coincidencias de texto primero y máximo 25, completando con las más recientes", async () => {
    for (let i = 0; i < 40; i++) put(`n${i}`, "pa", `Sesión ${i}`, { updatedAt: iso(40 - i) });
    put("hit", "pa", "Hallada rara", { updatedAt: iso(300) });
    thread("hit", "contexto con palabra rara");
    await indexAll();
    await call("POST", "/agents/search/ai", { q: "rara" });
    const c = seen[0].c;
    expect(c.length).toBe(25);
    expect(c[0].id).toBe("hit");
    expect(c.slice(1).map((x) => x.id)).toEqual(Array.from({ length: 24 }, (_, i) => `n${39 - i}`));
  });

  test("409 sin IA, 400 sin q, y filtra por estado", async () => {
    put("a", "pa", "Uno", { status: "failed" });
    put("b", "pa", "Dos", { status: "done" });
    aiFn = (_q, c) => c.map((x) => ({ id: x.id, reason: "r" }));
    const r = await call("POST", "/agents/search/ai", { q: "x", status: "failed" });
    expect(r.body.hits.map((h: any) => h.session.id)).toEqual(["a"]);
    expect((await call("POST", "/agents/search/ai", { q: " " })).status).toBe(400);
    store.setSetting("ai.default", "");
    expect((await call("POST", "/agents/search/ai", { q: "x" })).status).toBe(409);
  });
});
