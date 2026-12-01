import { beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnalysisEngine } from "../src/agents/analysis";
import { DuplicateEngine } from "../src/agents/duplicates";
import { createT3Adapter, parseThreadUsage, readThreadUsage } from "../src/agents/t3";
import type { AgentAdapter } from "../src/agents/types";
import { createClaudeBackend, parseClaudeUsage } from "../src/ai/claude-code";
import { createCodexBackend } from "../src/ai/codex";
import type { RunResult, RunSpec } from "../src/ai/cli";
import { createAI, type CliCall } from "../src/ai/shared";
import { createApp } from "../src/app";
import type { UsageView } from "../src/contract";
import type { UsageEvent } from "../src/model";
import { Store } from "../src/store";
import { aggregateUsage, backfillUsage, BACKFILL_KEY, pruneUsage, recordUsage, type ThreadUsage } from "../src/usage";

const NOW = Date.parse("2026-06-10T15:00:00");
const DAY = 86_400_000;
const ev = (o: Partial<UsageEvent>): UsageEvent => ({
  id: crypto.randomUUID(), spaceId: "s1", at: new Date(NOW - 3_600_000).toISOString(), source: "cli", operation: "classify", provider: "claude", account: "/h/.claude", model: "haiku",
  effort: null, tier: "fast", durationMs: 1000, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 20, costUsd: 0.01, ok: true, error: null, threadId: null, url: null, ...o,
});

describe("aggregateUsage", () => {
  test("totals, groups, days, models and the user's own sessions apart", () => {
    const v = aggregateUsage(
      [
        ev({ operation: "classify" }),
        ev({ operation: "classify", ok: false, costUsd: null, error: "x" }),
        ev({ operation: "analysis", source: "t3", provider: "claudeAgent", account: "Claude", model: "sonnet", effort: "high", costUsd: 0.5, durationMs: 9000, url: "https://t3/x" }),
        ev({ operation: "mergeSession", costUsd: 2 }),
        ev({ operation: "draft", at: new Date(NOW - 2 * DAY).toISOString(), costUsd: 0.2 }),
        ev({ operation: "draft", at: new Date(NOW - 40 * DAY).toISOString(), costUsd: 9 }), // outside 7 days
      ],
      7,
      NOW,
    );
    expect(v.totals.calls).toBe(4);
    expect(v.totals.failed).toBe(1);
    expect(v.totals.costUsd).toBeCloseTo(0.01 + 0.5 + 0.2, 6);
    expect(v.totals.inputTokens).toBe(4 * 130);
    expect(v.totals.durationMs).toBe(1000 + 1000 + 9000 + 1000);
    expect(v.userSessions).toEqual({ calls: 1, costUsd: 2 });
    expect(v.byDay).toHaveLength(7);
    expect(v.byDay[6]!.date).toBe("2026-06-10");
    expect(v.byDay[6]!.byGroup.analisis).toBeCloseTo(0.5, 6);
    expect(v.byDay[6]!.calls).toBe(3);
    expect(v.byDay[4]!.byGroup.borradores).toBeCloseTo(0.2, 6);
    expect(v.byOperation[0]).toMatchObject({ operation: "analysis", group: "analisis", label: "Análisis de sesiones", calls: 1 });
    expect(v.byOperation.find((o) => o.operation === "classify")).toMatchObject({ calls: 2, failed: 1 });
    expect(v.byModel.find((m) => m.provider === "claudeAgent")).toMatchObject({ account: "Claude", model: "sonnet", effort: "high", calls: 1 });
    expect(v.recent.map((r) => r.operation)).not.toContain("mergeSession");
    expect(v.recent.find((r) => r.operation === "analysis")!.url).toBe("https://t3/x");
  });

  test("empty input gives zeroed days; unknown operations still show", () => {
    const v = aggregateUsage([], 30, NOW);
    expect(v.totals.calls).toBe(0);
    expect(v.byDay).toHaveLength(30);
    expect(aggregateUsage([ev({ operation: "nueva" })], 7, NOW).byOperation[0]!.label).toBe("nueva");
  });
});

describe("retention", () => {
  test("events older than 90 days are dropped on prune", () => {
    const store = new Store(mkdtempSync(join(tmpdir(), "sm-usage-")));
    store.put("usageEvent", ev({ id: "old", at: new Date(NOW - 91 * DAY).toISOString() }));
    store.put("usageEvent", ev({ id: "new" }));
    pruneUsage(store, NOW, true);
    expect(store.list("usageEvent").map((e) => e.id)).toEqual(["new"]);
  });
});

describe("T3 log reader", () => {
  const dir = mkdtempSync(join(tmpdir(), "sm-t3logs-"));
  copyFileSync(join(import.meta.dir, "fixtures/usage/events.mcp-abc.log"), join(dir, "events.mcp-abc.log"));

  test("takes the LAST result event", () => {
    expect(readThreadUsage(dir, "mcp:abc")).toEqual({
      costUsd: 0.0985724, durationMs: 95000, numTurns: 7, inputTokens: 4, outputTokens: 847, cacheReadTokens: 78944, cacheWriteTokens: 20550, model: "claude-sonnet-5-5", provider: null,
    });
  });
  test("missing file or fields give null, never throw", () => {
    expect(readThreadUsage(dir, "mcp:nope")).toBeNull();
    expect(readThreadUsage("/no/such/dir", "mcp:abc")).toBeNull();
    expect(parseThreadUsage("nothing here")).toBeNull();
    expect(parseThreadUsage('{"total_cost_usd":1.5}')).toEqual({ costUsd: 1.5, durationMs: null, numTurns: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, model: null, provider: null });
    // The account the thread ran with comes from the provider session id; the far-away duration is found too.
    const far = `"providerSessionId":"provider-session:provider-instance:claudeAgent_x:thread:mcp%3Aq:1","total_cost_usd":2,"usage":{"input_tokens":1}${" ".repeat(9000)},"duration_ms":40127`;
    expect(parseThreadUsage(far)).toMatchObject({ costUsd: 2, durationMs: 40127, provider: "claudeAgent_x" });
  });
  test("handles escaped JSON inside a string and the adapter wires logsDir", async () => {
    const esc = JSON.stringify({ line: '{"duration_ms":10,"total_cost_usd":0.25,"usage":{"input_tokens":3,"output_tokens":4}}' });
    expect(parseThreadUsage(esc)).toMatchObject({ costUsd: 0.25, inputTokens: 3, outputTokens: 4, durationMs: 10 });
    const adapter = createT3Adapter({ logsDir: dir });
    expect((await adapter.usage!("mcp:abc"))?.costUsd).toBe(0.0985724);
  });
});

describe("CLI usage", () => {
  const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false, files: {} });
  const claudeOut = JSON.stringify({
    is_error: false, result: "hola", total_cost_usd: 0.0123, duration_ms: 3400,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 },
    modelUsage: { "claude-haiku-4-5": { costUSD: 0.001 }, "claude-sonnet-5-5": { costUSD: 0.01 } },
  });

  test("parseClaudeUsage", () => {
    expect(parseClaudeUsage(JSON.parse(claudeOut))).toEqual({ model: "claude-sonnet-5-5", durationMs: 3400, inputTokens: 10, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 40, costUsd: 0.0123 });
    expect(parseClaudeUsage({})).toBeNull();
    expect(parseClaudeUsage(null)).toBeNull();
  });

  test("createAI records operation, usage and success; failures are recorded too", async () => {
    const calls: CliCall[] = [];
    let out = claudeOut;
    const backend = createClaudeBackend({ account: "/h/.claude", runner: async (_s: RunSpec) => ok(out), binary: () => "/b/claude", home: "/h" });
    const ai = createAI(backend, { record: (c) => calls.push(c) });
    await ai.draft({ id: "i", spaceId: "s", origin: "direct", source: "x", title: "t", excerpt: "", url: null, waitingSince: "", asksSomething: false, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null }, [], "yo");
    expect(calls[0]).toMatchObject({ operation: "draft", tier: "smart", ok: true, error: null, usage: { costUsd: 0.0123, inputTokens: 10 } });
    out = JSON.stringify({ is_error: true, result: "rate limit", total_cost_usd: 0.002 });
    await expect(ai.brief({ name: "p", files: [] })).rejects.toThrow();
    expect(calls[1]).toMatchObject({ operation: "brief", ok: false, error: "Claude Code alcanzó su límite de uso; inténtalo más tarde", usage: { costUsd: 0.002 } });
    expect(JSON.stringify(calls)).not.toContain("hola");
  });

  test("codex records the call without tokens", async () => {
    const calls: CliCall[] = [];
    const runner = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, files: { "out.txt": "borrador" } }) as RunResult;
    const ai = createAI(createCodexBackend({ account: "/h/.codex", runner, binary: () => "/b/codex", home: "/h" }), { record: (c) => calls.push(c) });
    await ai.agentPrompt({ id: "i", spaceId: "s", origin: "direct", source: "x", title: "t", excerpt: "", url: null, waitingSince: "", asksSomething: false, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null }, []);
    expect(calls[0]).toMatchObject({ operation: "agentPrompt", ok: true, usage: null });
    expect(calls[0]!.wallMs).toBeGreaterThanOrEqual(0);
  });
});

class Fake implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  threads = new Map<string, { status: "working" | "done" | "failed"; lastReply: string | null }>();
  usages = new Map<string, ThreadUsage>();
  async detect() { return { installed: true, running: true }; }
  async listProjects() { return []; }
  async listSessions() { return []; }
  async addProject() { return "proj"; }
  async listModels() { return [{ id: "claudeAgent", name: "Claude (trabajo)", models: [] }]; }
  async usage(id: string) { return this.usages.get(id) ?? null; }
  async start(projectId: string, _p: string, title: string) {
    return { id: "mcp:new", adapter: "t3", projectId, title, status: "working" as const, lastMessage: "", updatedAt: new Date(NOW).toISOString(), url: "https://t3/new" };
  }
  async get(id: string) { return { ...(this.threads.get(id) ?? { status: "failed" as const, lastReply: null }), url: `https://t3/${id}` }; }
}
const TU: ThreadUsage = { costUsd: 0.4, durationMs: 60000, numTurns: 5, inputTokens: 3, outputTokens: 900, cacheReadTokens: 5000, cacheWriteTokens: 700, model: "claude-sonnet-5-5" };
const reply = `\`\`\`json\n${JSON.stringify({ topicSummary: "r", sessions: [{ id: "a", verdict: "vigente", reason: "r", evidence: "e", nextStep: "n" }] })}\n\`\`\``;

let store: Store;
let adapter: Fake;
let engine: AnalysisEngine;
const putRun = (id: string, threadId: string, status: "working" | "done" | "failed" = "working") =>
  store.put("analysisRun", { id, spaceId: "s1", topicId: null, threadId, url: `https://t3/${threadId}`, status, sessionIds: ["a"], startedAt: new Date(NOW - 3_600_000).toISOString(), finishedAt: status === "working" ? null : new Date(NOW - 1_800_000).toISOString(), error: status === "failed" ? "falló" : null, topicSummary: null });

beforeEach(() => {
  store = new Store(mkdtempSync(join(tmpdir(), "sm-usage-")));
  adapter = new Fake();
  engine = new AnalysisEngine({ store, adapter, now: () => NOW, dataDir: mkdtempSync(join(tmpdir(), "sm-data-")) });
  store.put("space", { id: "s1", name: "E", letter: "E", color: "#111111", order: 0 });
});

describe("recording on completion", () => {
  test("a finished analysis writes one event with the thread's usage; failed runs too; polling twice does not double", async () => {
    putRun("r1", "mcp:t1");
    putRun("r2", "mcp:t2");
    adapter.usages.set("mcp:t1", TU);
    adapter.threads.set("mcp:t1", { status: "done", lastReply: reply });
    adapter.threads.set("mcp:t2", { status: "failed", lastReply: "boom" });
    await engine.poll();
    await engine.poll();
    const events = store.list("usageEvent");
    expect(events).toHaveLength(2);
    const a = events.find((e) => e.id === "analysis:r1")!;
    expect(a).toMatchObject({ source: "t3", operation: "analysis", spaceId: "s1", ok: true, costUsd: 0.4, inputTokens: 3, cacheReadTokens: 5000, model: "claude-sonnet-5-5", account: "Claude (trabajo)", threadId: "mcp:t1", url: "https://t3/mcp:t1", effort: "high" });
    expect(events.find((e) => e.id === "analysis:r2")).toMatchObject({ ok: false, costUsd: null, error: "El thread de análisis falló en T3" });
  });

  test("context threads record mergeContext; a new merged session records mergeSession with null usage", async () => {
    const dups = new DuplicateEngine({ store, adapter, analysis: engine, now: () => NOW });
    store.put("agentProject", { id: "p", adapter: "t3", name: "p", path: "/p", spaceId: "s1" });
    for (const id of ["a", "b"]) store.put("agentSession", { id, adapter: "t3", projectId: "p", title: id, status: "done", lastMessage: "", updatedAt: new Date(NOW).toISOString(), url: "u" });
    store.put("sessionDuplicate", { id: "a|b", spaceId: "s1", topicId: null, a: "a", b: "b", reason: "r", keep: null, runId: "r", detectedAt: new Date(NOW).toISOString(), status: "open", context: { mode: "ai", status: "working", threadId: "mcp:c1", url: "https://t3/c", startedAt: new Date(NOW).toISOString(), title: "", text: "", error: null } } as never);
    adapter.usages.set("mcp:c1", TU);
    adapter.threads.set("mcp:c1", { status: "done", lastReply: `\`\`\`json\n${JSON.stringify({ title: "T", context: "C" })}\n\`\`\`` });
    await dups.poll();
    expect(store.get("usageEvent", "mergeContext:mcp:c1")).toMatchObject({ operation: "mergeContext", ok: true, costUsd: 0.4 });
    expect(await dups.mergeNew("s1", "a|b", { title: "U", context: "x", start: "wait" })).toBe(true);
    expect(store.get("usageEvent", "mergeSession:mcp:new")).toMatchObject({ operation: "mergeSession", costUsd: null, inputTokens: null, threadId: "mcp:new" });
  });
});

describe("backfill", () => {
  test("creates events for finished runs once, idempotently, and skips old and running ones", async () => {
    putRun("r1", "mcp:t1", "done");
    putRun("r2", "mcp:t2", "failed");
    putRun("r3", "mcp:t3", "working");
    store.put("analysisRun", { ...store.get("analysisRun", "r1")!, id: "old", threadId: "mcp:old", finishedAt: new Date(NOW - 100 * DAY).toISOString() });
    adapter.usages.set("mcp:t1", TU);
    const modelOf = () => ({ provider: "claudeAgent", effort: "high" });
    await backfillUsage(store, adapter, modelOf, NOW);
    expect(store.list("usageEvent").map((e) => e.id).sort()).toEqual(["analysis:r1", "analysis:r2"]);
    expect(store.getSetting(BACKFILL_KEY)).toBe("1");
    const before = JSON.stringify(store.get("usageEvent", "analysis:r1"));
    // Even if the guard is cleared, nothing doubles or changes.
    store.setSetting(BACKFILL_KEY, "");
    store.db.query("DELETE FROM settings WHERE key = ?1").run(BACKFILL_KEY);
    await backfillUsage(store, adapter, modelOf, NOW);
    expect(store.list("usageEvent")).toHaveLength(2);
    expect(JSON.stringify(store.get("usageEvent", "analysis:r1"))).toBe(before);
  });
});

describe("GET /usage", () => {
  test("scopes to the active space plus global events and validates days", async () => {
    const app = createApp({ store, token: "tok", adapter, intervals: { agents: 1e9, messages: 1e9 } } as never);
    store.put("space", { id: "s2", name: "O", letter: "O", color: "#222222", order: 1 });
    store.setSetting("activeSpace", "s1");
    const at = new Date().toISOString();
    recordUsage(store, { ...ev({ spaceId: "s1", costUsd: 1 }), at });
    recordUsage(store, { ...ev({ spaceId: null, costUsd: 2 }), at });
    recordUsage(store, { ...ev({ spaceId: "s2", costUsd: 4 }), at });
    const get = async (path: string, token = "tok") => app.fetch(new Request(`http://x${path}`, { headers: { authorization: `Bearer ${token}` } }));
    const r = await get("/usage?days=7");
    expect(r.status).toBe(200);
    const v = (await r.json()) as UsageView;
    expect(v.days).toBe(7);
    expect(v.totals.calls).toBe(2);
    expect(v.totals.costUsd).toBe(3);
    expect(((await (await get("/usage?days=5")).json()) as UsageView).days).toBe(30);
    expect(((await (await get("/usage")).json()) as UsageView).days).toBe(30);
    expect((await get("/usage", "bad")).status).toBe(401);
  });
});
