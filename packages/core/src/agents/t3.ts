import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import type { AgentProject, AgentSession, AgentStatus, ThreadUsage } from "../model";
import type { AgentAdapter, Detection, AgentModel, EffortOptions, ProviderModels } from "./types";

// T3 adapter. Phase 0 only detects T3; sessions, sending and replies arrive in phase 1
// through T3's public CLI (`t3 thread start/send/show/list --json`).

export const T3_CLI = join(homedir(), ".t3/bin/t3");

export function detectT3(): Detection {
  const apps = existsSync("/Applications") ? readdirSync("/Applications").filter((n) => /^T3 Code.*\.app$/.test(n)) : [];
  const cli = existsSync(T3_CLI);
  let running = false;
  try {
    const rt = JSON.parse(readFileSync(join(homedir(), ".t3/userdata/server-runtime.json"), "utf8")) as { pid?: number };
    if (rt.pid) {
      process.kill(rt.pid, 0); // throws if the process is gone
      running = true;
    }
  } catch {
    running = false;
  }
  return {
    installed: apps.length > 0 || cli,
    running,
    detail: apps[0] ?? (cli ? "CLI en ~/.t3/bin/t3" : undefined),
  };
}

export const T3_DB = join(homedir(), ".t3/userdata/statev2.sqlite");
const TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 60_000;
const MODEL_CACHE_MS = 10 * 60_000;
const MODEL_PROBES = 3;
const OTHER_PROJECTS = 5;

export const NO_MODEL_MESSAGE =
  "T3 necesita un modelo para este proyecto: abre una sesión en T3 una vez o define un modelo por defecto en el proyecto.";

export interface T3Options {
  cli?: string;
  db?: string;
  timeoutMs?: number;
  /** Timeout for `thread start`, which can take a while. */
  startTimeoutMs?: number;
  /** T3's settings.json (provider instances = accounts) and model manifest. */
  settings?: string;
  manifest?: string;
  /** T3's provider event logs (default ~/.t3/userdata/logs/provider). */
  logsDir?: string;
}

type Json = Record<string, unknown>;

export const T3_LOGS = join(homedir(), ".t3/userdata/logs/provider");
const LOG_TAIL_BYTES = 2_000_000;

/** Last `max` bytes of a file as text ("" when unreadable). */
function tail(path: string, max: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

const num = (m: RegExpMatchArray | null): number | null => {
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) ? v : null;
};
/** Matches a JSON key whether the log line is raw JSON or JSON escaped inside a string. */
const key = (k: string, value: string) => new RegExp(`\\\\?"${k}\\\\?":\\s*${value}`, "g");

function last(text: string, re: RegExp): RegExpMatchArray | null {
  let m: RegExpMatchArray | null = null;
  for (const x of text.matchAll(re)) m = x;
  return m;
}

/**
 * Reads the final result event of a T3 provider log: the LAST total_cost_usd, and the duration,
 * turns, usage and model that sit around it. Everything is optional; returns null when no cost
 * line exists at all.
 */
export function parseThreadUsage(text: string): ThreadUsage | null {
  const cost = last(text, key("total_cost_usd", "([0-9.eE+-]+)"));
  if (!cost || cost.index === undefined) return null;
  const before = text.slice(Math.max(0, cost.index - 800), cost.index);
  // The result event can carry a long modelUsage/iterations block: duration_ms may come ~7 KB after the cost.
  const after = text.slice(cost.index, cost.index + 16000);
  // Top-level usage comes before its nested "iterations", so the first match after the cost is the total.
  const first = (re: RegExp) => after.match(new RegExp(re.source));
  const model = /\\?"modelUsage\\?":\s*\{\s*\\?"([^"\\]+)\\?"/.exec(after);
  return {
    costUsd: num(cost),
    durationMs: num(last(before, key("duration_ms", "(\\d+)")) ?? first(key("duration_ms", "(\\d+)"))),
    numTurns: num(last(before, key("num_turns", "(\\d+)")) ?? first(key("num_turns", "(\\d+)"))),
    inputTokens: num(first(key("input_tokens", "(\\d+)"))),
    outputTokens: num(first(key("output_tokens", "(\\d+)"))),
    cacheReadTokens: num(first(key("cache_read_input_tokens", "(\\d+)"))),
    cacheWriteTokens: num(first(key("cache_creation_input_tokens", "(\\d+)"))),
    model: model ? model[1] : null,
    provider: /provider-instance:([A-Za-z0-9._-]+):thread:/.exec(text)?.[1] ?? null,
  };
}

/** Usage of a thread from `events.<id with ":" → "-">.log` (and its rotated copies). Never throws. */
export function readThreadUsage(logsDir: string, threadId: string): ThreadUsage | null {
  try {
    const base = `events.${threadId.replaceAll(":", "-").replace(/[^A-Za-z0-9._-]/g, "_")}.log`;
    for (const suffix of ["", ".1", ".2"]) {
      const file = join(logsDir, base + suffix);
      if (!existsSync(file)) continue;
      const u = parseThreadUsage(tail(file, LOG_TAIL_BYTES));
      if (u) return u;
    }
  } catch {
    /* best effort */
  }
  return null;
}

async function run(cli: string, args: string[], stdin: string | undefined, timeoutMs: number): Promise<string> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([cli, ...args], {
      stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
  } catch (e) {
    throw new Error(`No se pudo ejecutar la CLI de T3 (${cli}): ${(e as Error).message}`);
  }
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    const why = proc.signalCode ? `se agotó el tiempo (${timeoutMs} ms)` : `salió con código ${code}`;
    throw new Error(`t3 ${args.slice(0, 2).join(" ")} ${why}: ${err.trim() || out.trim()}`);
  }
  return out;
}

async function runJson(cli: string, args: string[], stdin: string | undefined, timeoutMs: number): Promise<unknown> {
  const out = await run(cli, args, stdin, timeoutMs);
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`Respuesta inválida de t3 ${args.slice(0, 2).join(" ")}: ${out.slice(0, 200)}`);
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Maps a T3 thread (from `thread show`/`thread list`) to our status. Seen statuses: completed, idle, running, waiting. */
export function mapT3Status(thread: Json): AgentStatus {
  const status = str(thread.status).toLowerCase();
  if (Number(thread.pendingRequestCount ?? 0) > 0 || status === "waiting") return "waiting";
  if (["error", "failed", "failure"].includes(status)) return "failed";
  if (["running", "starting", "in_progress", "in progress", "working", "pending"].includes(status) || thread.activeRunId) {
    return "working";
  }
  return "done"; // completed, idle, interrupted...
}

function toSession(t: Json, fallbackProject = ""): AgentSession {
  return {
    id: str(t.threadId),
    adapter: "t3",
    projectId: str(t.projectId) || fallbackProject,
    title: str(t.title),
    status: mapT3Status(t),
    lastMessage: "",
    updatedAt: str(t.updatedAt) || str(t.createdAt),
    url: str(t.link),
  };
}

function readProjects(dbPath: string): Omit<AgentProject, "spaceId">[] {
  const unreadable = (why: string) =>
    new Error(`No se pudo leer la base de proyectos de T3 (${dbPath}): ${why}. Agrega el proyecto a mano por carpeta.`);
  if (!existsSync(dbPath)) throw unreadable("no existe");
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    db.run("PRAGMA busy_timeout = 3000");
    db.run("PRAGMA query_only = ON");
    const cols = new Set((db.query("PRAGMA table_info(projection_projects)").all() as { name: string }[]).map((c) => c.name));
    const idCol = ["project_id", "id"].find((c) => cols.has(c));
    const nameCol = ["title", "name"].find((c) => cols.has(c));
    const pathCol = ["workspace_root", "path"].find((c) => cols.has(c));
    if (!idCol || !nameCol || !pathCol) throw new Error("la tabla projection_projects no tiene las columnas esperadas");
    const where = ["deleted_at", "archived_at"].filter((c) => cols.has(c)).map((c) => `${c} IS NULL`);
    const sql = `SELECT ${idCol} AS id, ${nameCol} AS name, ${pathCol} AS path FROM projection_projects${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
    const rows = db.query(sql).all() as { id: string; name: string; path: string }[];
    return rows.map((r) => ({ id: String(r.id), adapter: "t3", name: String(r.name), path: String(r.path) }));
  } catch (e) {
    const msg = (e as Error).message;
    throw unreadable(/locked|busy/i.test(msg) ? "la base está bloqueada" : msg);
  } finally {
    db?.close();
  }
}

const sameDir = (a: string, b: string): boolean => {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  return a === b || real(a) === real(b);
};

export const DEFAULT_PROVIDERS: ProviderModels[] = [
  { id: "claudeAgent", name: "Claude", models: ["claude-sonnet-5-5"] },
  { id: "codex", name: "Codex", models: ["gpt-6.1-sol"] },
];
const providerName = (id: string) => (id === "claudeAgent" ? "Claude" : id === "codex" ? "Codex" : id);
const SLUG = /^[A-Za-z0-9._:-]{1,80}$/;

/** Provider instances and models seen in threads (most used first) and project defaults. Falls back to the known defaults. */
export function readModels(dbPath: string): ProviderModels[] {
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    db.run("PRAGMA busy_timeout = 3000");
    db.run("PRAGMA query_only = ON");
    const sel = (table: string, col: string) =>
      `SELECT json_extract(${col},'$.instanceId') AS p, json_extract(${col},'$.model') AS m, COUNT(*) AS n FROM ${table} WHERE ${col} IS NOT NULL GROUP BY 1, 2`;
    const rows: { p: unknown; m: unknown; n: number }[] = [];
    for (const [t, c] of [["projection_threads", "model_selection_json"], ["projection_projects", "default_model_selection_json"]]) {
      try {
        rows.push(...(db.query(sel(t, c)).all() as { p: unknown; m: unknown; n: number }[]));
      } catch {
        // table or column missing: skip it
      }
    }
    const byProvider = new Map<string, Map<string, number>>();
    for (const r of rows) {
      if (typeof r.p !== "string" || typeof r.m !== "string" || !SLUG.test(r.p) || !SLUG.test(r.m)) continue;
      const models = byProvider.get(r.p) ?? new Map<string, number>();
      models.set(r.m, (models.get(r.m) ?? 0) + r.n);
      byProvider.set(r.p, models);
    }
    const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    const out = [...byProvider]
      .sort((a, b) => total(b[1]) - total(a[1]))
      .map(([id, models]) => ({ id, name: providerName(id), models: [...models].sort((a, b) => b[1] - a[1]).map(([m]) => m) }));
    return out.length ? out : DEFAULT_PROVIDERS;
  } catch {
    return DEFAULT_PROVIDERS;
  } finally {
    db?.close();
  }
}

export const T3_SETTINGS = join(homedir(), ".t3/userdata/settings.json");
export const T3_MANIFEST = join(homedir(), ".t3/userdata/model-manifest.json");
const DRIVER_NAMES: Record<string, string> = { claudeAgent: "Claude", codex: "Codex", antigravity: "Gemini" };

const readJson = (path: string): Json | null => {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
};

/** Levels that are not a plain reasoning effort (multi-agent orchestration, prompt-injected keywords). */
const SPECIAL_EFFORTS = new Set(["ultracode", "ultrathink"]);

/** Reasoning levels per model slug of a driver, from the manifest's model profiles. */
export function effortsOf(manifest: Json | undefined, driver: string): Record<string, EffortOptions> {
  const prov = ((manifest?.providers ?? {}) as Json)[driver] as Json | undefined;
  const profiles = (prov?.profiles ?? {}) as Record<string, Json>;
  const out: Record<string, EffortOptions> = {};
  for (const m of Array.isArray(prov?.models) ? (prov!.models as Json[]) : []) {
    const slug = str(m?.slug);
    const caps = profiles[str(m?.profile)]?.capabilities as Json | undefined;
    const desc = (Array.isArray(caps?.optionDescriptors) ? (caps!.optionDescriptors as Json[]) : []).find((d) => d?.id === "effort");
    if (!slug || !desc || !Array.isArray(desc.options)) continue;
    const injected = new Set(Array.isArray(desc.promptInjectedValues) ? (desc.promptInjectedValues as unknown[]).map(String) : []);
    const opts = (desc.options as Json[]).filter((o) => SLUG.test(str(o?.id)) && !SPECIAL_EFFORTS.has(str(o.id)) && !injected.has(str(o.id)));
    if (!opts.length) continue;
    out[slug] = { options: opts.map((o) => str(o.id)), default: str(opts.find((o) => o.isDefault === true)?.id) || null };
  }
  return out;
}

/**
 * Accounts T3 can run threads with: the provider instances configured in T3's settings (each with its
 * own account folder) first, then T3's built-in instance of each driver. Models: the driver's current
 * models from T3's manifest, most used first (by that instance, else by the driver).
 * Falls back to readModels (instances seen in threads) when T3's settings are unreadable.
 */
export function readAccounts(dbPath: string, settingsPath = T3_SETTINGS, manifestPath = T3_MANIFEST): ProviderModels[] {
  const seen = readModels(dbPath);
  const seenModels = new Map(seen.filter((p) => p !== DEFAULT_PROVIDERS.find((d) => d.id === p.id)).map((p) => [p.id, p.models]));
  const instances = readJson(settingsPath)?.providerInstances;
  if (!instances || typeof instances !== "object") return seen;
  const manifest = readJson(manifestPath)?.manifest as Json | undefined;
  const current = (manifest?.currentModels ?? {}) as Record<string, unknown>;
  const modelsFor = (id: string, driver: string) => {
    const cur = Array.isArray(current[driver]) ? (current[driver] as unknown[]).filter((m): m is string => typeof m === "string" && SLUG.test(m)) : [];
    const mine = seenModels.get(id) ?? [];
    if (!cur.length) return mine.length ? mine : seenModels.get(driver) ?? DEFAULT_PROVIDERS.find((d) => d.id === driver)?.models ?? [];
    // Usage of this instance first, then of the driver, then the manifest's order.
    const used = [...mine, ...(seenModels.get(driver) ?? [])].filter((m) => cur.includes(m));
    const rank = (m: string) => (used.includes(m) ? used.indexOf(m) : used.length + cur.indexOf(m));
    return [...cur].sort((x, y) => rank(x) - rank(y)); // only T3's current models, most used first
  };
  /** Effort levels of these models; undefined when none of them takes one. */
  const pick = (all: Record<string, EffortOptions>, models: string[]) => {
    const e = Object.fromEntries(models.filter((m) => all[m]).map((m) => [m, all[m]!]));
    return Object.keys(e).length ? e : undefined;
  };
  const withEfforts = (e: Record<string, EffortOptions> | undefined) => (e ? { efforts: e } : {});
  const out: ProviderModels[] = [];
  for (const [id, raw] of Object.entries(instances as Json)) {
    const o = raw as Json;
    if (!SLUG.test(id) || !o || typeof o !== "object" || o.enabled === false || typeof o.driver !== "string" || !SLUG.test(o.driver)) continue;
    const cfg = (o.config && typeof o.config === "object" ? o.config : {}) as Json;
    const home = str(cfg.homePath) || str(cfg.shadowHomePath) || null;
    const models = modelsFor(id, o.driver);
    if (!models.length) continue;
    out.push({ id, name: str(o.displayName) || id, models, driver: o.driver, home, builtin: false, ...withEfforts(pick(effortsOf(manifest, o.driver), models)) });
  }
  const used = (p: ProviderModels) => (seenModels.has(p.id) ? seen.findIndex((x) => x.id === p.id) : Infinity);
  out.sort((a, b) => used(a) - used(b) || a.name.localeCompare(b.name));
  for (const driver of ["claudeAgent", "codex"]) {
    const models = modelsFor(driver, driver);
    if (models.length) out.push({ id: driver, name: `${DRIVER_NAMES[driver]} (predeterminada de T3)`, models, driver, home: null, builtin: true, ...withEfforts(pick(effortsOf(manifest, driver), models)) });
  }
  return out;
}

function readPullRequests(dbPath: string, threadId: string): string[] {
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    db.run("PRAGMA busy_timeout = 3000");
    db.run("PRAGMA query_only = ON");
    const cols = new Set((db.query("PRAGMA table_info(projection_thread_pull_requests)").all() as { name: string }[]).map((c) => c.name));
    if (!cols.has("thread_id") || !cols.has("url")) return [];
    const rows = db.query("SELECT url FROM projection_thread_pull_requests WHERE thread_id = ?1 LIMIT 10").all(threadId) as { url: string }[];
    return rows.map((r) => String(r.url)).filter(Boolean);
  } catch {
    return []; // schema differs or the base is busy: no evidence, not an error
  } finally {
    db?.close();
  }
}

export function createT3Adapter(opts: T3Options = {}): AgentAdapter & { pickModel(projectId: string): Promise<AgentModel | null> } {
  const cli = opts.cli ?? process.env.SM_T3_CLI ?? T3_CLI;
  const dbPath = opts.db ?? process.env.SM_T3_DB ?? T3_DB;
  const ms = opts.timeoutMs ?? TIMEOUT_MS;

  const show = async (id: string): Promise<Json> =>
    (await runJson(cli, ["thread", "show", id, "--json", "--messages", "1"], undefined, ms)) as Json;

  const startMs = opts.startTimeoutMs ?? START_TIMEOUT_MS;
  const modelCache = new Map<string, { model: AgentModel; at: number }>();

  const byRecent = (list: unknown): Json[] =>
    (Array.isArray(list) ? (list as Json[]) : [])
      .filter((t) => str(t.threadId))
      .sort((a, b) => Date.parse(str(b.updatedAt) || str(b.createdAt)) - Date.parse(str(a.updatedAt) || str(a.createdAt)) || 0);

  const modelOf = async (threads: Json[]): Promise<AgentModel | null> => {
    for (const t of threads.slice(0, MODEL_PROBES)) {
      try {
        const thread = (((await runJson(cli, ["thread", "show", str(t.threadId), "--json"], undefined, ms)) as Json).thread ?? {}) as Json;
        const provider = str(thread.providerInstanceId);
        const model = str(thread.model);
        if (provider && model) return { provider, model };
      } catch {
        // try the next thread
      }
    }
    return null;
  };

  /** Provider+model of the project's latest thread; failing that, the latest of the other known projects. */
  async function pickModel(projectId: string): Promise<AgentModel | null> {
    const hit = modelCache.get(projectId);
    if (hit && Date.now() - hit.at < MODEL_CACHE_MS) return hit.model;
    const listOf = async (id: string) => {
      try {
        return byRecent(await runJson(cli, ["thread", "list", "--project", id, "--json"], undefined, ms));
      } catch {
        return [];
      }
    };
    let found = await modelOf(await listOf(projectId));
    if (!found) {
      let others: string[] = [];
      try {
        others = readProjects(dbPath).map((p) => p.id).filter((id) => id !== projectId).slice(0, OTHER_PROJECTS);
      } catch {
        others = [];
      }
      found = await modelOf(byRecent((await Promise.all(others.map(listOf))).flat()));
    }
    if (found) modelCache.set(projectId, { model: found, at: Date.now() });
    return found;
  }

  return {
    pickModel,
    kind: "t3",
    displayName: "T3 Code",
    detect: async () => detectT3(),
    listProjects: async () => readProjects(dbPath),
    async listSessions(projectId) {
      const data = await runJson(cli, ["thread", "list", "--project", projectId, "--json"], undefined, ms);
      if (!Array.isArray(data)) throw new Error("Respuesta inesperada de t3 thread list");
      return (data as Json[]).map((t) => toSession(t, projectId));
    },
    async start(projectId, prompt, title, model) {
      const chosen = model ?? (await pickModel(projectId));
      if (!chosen) throw new Error(NO_MODEL_MESSAGE);
      const effort = chosen.effort && SLUG.test(chosen.effort) ? ["--option", `effort=${chosen.effort}`] : [];
      const data = (await runJson(
        cli,
        ["thread", "start", "--title", title, "--provider", chosen.provider, "--model", chosen.model, ...effort, "--json", projectId, "-"],
        prompt,
        startMs,
      )) as Json;
      const inner = (data.thread ?? data) as Json;
      const id = str(inner.threadId) || str(inner.id) || str(data.threadId);
      if (!id) throw new Error("t3 thread start no devolvió el id de la sesión");
      const shown = await show(id);
      const t = (shown.thread ?? inner) as Json;
      const s = toSession({ ...inner, ...t }, projectId);
      return { ...s, id, title: s.title || title };
    },
    async addProject(path, title) {
      const find = () => readProjects(dbPath).filter((p) => p.name === title && sameDir(p.path, path));
      const existing = find();
      if (existing.length) return existing[0].id;
      await run(cli, ["project", "add", "--title", title, path], undefined, startMs);
      // The projection can lag behind the CLI: look a few times.
      for (let i = 0; i < 10; i++) {
        const now = find();
        if (now.length) return now[0].id;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error("T3 no mostró el proyecto de análisis después de crearlo");
    },
    async listModels() {
      return readAccounts(dbPath, opts.settings ?? T3_SETTINGS, opts.manifest ?? T3_MANIFEST);
    },
    async usage(threadId) {
      return readThreadUsage(opts.logsDir ?? T3_LOGS, threadId);
    },
    async pullRequests(sessionId) {
      return readPullRequests(dbPath, sessionId);
    },
    async send(sessionId, text) {
      await runJson(cli, ["thread", "send", sessionId, "-", "--json"], text, ms);
    },
    async readThread(sessionId, limit) {
      const n = Math.max(1, Math.min(200, Math.floor(limit)));
      const data = (await runJson(cli, ["thread", "show", sessionId, "--json", "--messages", String(n)], undefined, ms)) as Json;
      const msgs = (Array.isArray(data.messages) ? (data.messages as Json[]) : []).filter((m) => m && typeof m === "object");
      const at = (m: Json) => Date.parse(str(m.createdAt) || str(m.at));
      const sorted = msgs.every((m) => !Number.isNaN(at(m))) ? [...msgs].sort((a, b) => at(a) - at(b)) : msgs;
      return sorted.map((m) => ({ role: str(m.role), text: str(m.text) })).slice(-n);
    },
    async get(sessionId) {
      const data = await show(sessionId);
      const thread = (data.thread ?? data) as Json;
      const messages = Array.isArray(data.messages) ? (data.messages as Json[]) : [];
      const reply = [...messages].reverse().find((m) => m.role === "assistant");
      return { status: mapT3Status(thread), lastReply: reply ? str(reply.text) : null, url: str(thread.link) };
    },
  };
}

export const t3Adapter: AgentAdapter = createT3Adapter();

