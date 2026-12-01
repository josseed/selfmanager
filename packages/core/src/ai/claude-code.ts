// AI through the user's own Claude Code login (subscription, no API key).
// Hardening against prompt injection: no tools, no MCP, no settings/hooks/CLAUDE.md, no saved
// session, and a replaced system prompt. Verified: with these flags neither the user's nor the
// project's CLAUDE.md reaches the model.
import { homedir } from "node:os";
import { accountEnv, AIError, findBinary, runCli, type Runner } from "./cli";
import type { Backend, BackendRequest, CliUsage } from "./shared";

export const CLAUDE_FAST_MODEL = "haiku";
export const CLAUDE_SMART_MODEL = "sonnet";

export interface ClaudeBackendOpts {
  /** Config folder (CLAUDE_CONFIG_DIR). */
  account: string;
  runner?: Runner;
  /** Path of the claude binary; default: looked up in the common install dirs. */
  binary?: () => string | null;
  home?: string;
  /** Provided by the host: is this account installed and logged in? */
  ready?: () => Promise<boolean>;
}

export function claudeArgv(bin: string, req: BackendRequest): string[] {
  return [
    bin,
    "-p",
    "--model",
    req.tier === "fast" ? CLAUDE_FAST_MODEL : CLAUDE_SMART_MODEL,
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--system-prompt",
    req.system,
    "--output-format",
    "json",
    ...(req.schema ? ["--json-schema", JSON.stringify(req.schema)] : []),
  ];
}

function errorText(account: string, result: string): string {
  if (/login|log in|logged|credential|expired|unauthor|401|invalid api key/i.test(result)) {
    return `Sesión de Claude Code vencida o ausente en ${account}`;
  }
  if (/limit|quota|usage|rate|overloaded|529|429/i.test(result)) return "Claude Code alcanzó su límite de uso; inténtalo más tarde";
  return "Claude Code devolvió un error";
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Usage block of `claude -p --output-format json` (total_cost_usd, duration_ms, usage, modelUsage). Never throws. */
export function parseClaudeUsage(out: unknown): CliUsage | null {
  if (!out || typeof out !== "object") return null;
  const o = out as Record<string, unknown>;
  const u = (o.usage && typeof o.usage === "object" ? o.usage : {}) as Record<string, unknown>;
  const mu = o.modelUsage && typeof o.modelUsage === "object" ? (o.modelUsage as Record<string, { costUSD?: unknown }>) : {};
  // The model that cost the most (a run can touch more than one).
  const model = Object.keys(mu).sort((a, b) => (numOrNull(mu[b]?.costUSD) ?? 0) - (numOrNull(mu[a]?.costUSD) ?? 0))[0] ?? null;
  const usage: CliUsage = {
    model,
    durationMs: numOrNull(o.duration_ms),
    inputTokens: numOrNull(u.input_tokens),
    outputTokens: numOrNull(u.output_tokens),
    cacheReadTokens: numOrNull(u.cache_read_input_tokens),
    cacheWriteTokens: numOrNull(u.cache_creation_input_tokens),
    costUsd: numOrNull(o.total_cost_usd),
  };
  return Object.values(usage).every((v) => v === null) ? null : usage;
}

export function createClaudeBackend(o: ClaudeBackendOpts): Backend {
  const runner = o.runner ?? runCli;
  const home = o.home ?? homedir();
  const binary = o.binary ?? (() => findBinary("claude", { home }));
  return {
    ready: o.ready ?? (async () => binary() !== null),
    async run(req) {
      const bin = binary();
      if (!bin) throw new AIError("Claude Code no está instalado");
      const r = await runner({
        key: `claude:${o.account}`,
        argv: claudeArgv(bin, req),
        stdin: req.user,
        env: accountEnv("claude", o.account, home),
        timeoutMs: req.timeoutMs,
      });
      if (r.timedOut) throw new AIError("Claude Code tardó demasiado en responder");
      let out: { is_error?: boolean; result?: unknown; structured_output?: unknown };
      try {
        out = JSON.parse(r.stdout);
      } catch {
        throw new AIError(r.code === 0 ? "Respuesta ilegible de Claude Code" : "No se pudo ejecutar Claude Code");
      }
      if (!out || typeof out !== "object") throw new AIError("Respuesta ilegible de Claude Code");
      const usage = parseClaudeUsage(out);
      if (usage) req.onUsage?.(usage);
      const result = typeof out.result === "string" ? out.result : "";
      if (out.is_error || r.code !== 0) throw new AIError(errorText(o.account, result));
      if (req.schema) {
        if (out.structured_output && typeof out.structured_output === "object") return JSON.stringify(out.structured_output);
        // Some versions put the JSON in `result` instead.
        if (result.trim()) return result;
        throw new AIError("Claude Code devolvió una respuesta vacía");
      }
      if (!result.trim()) throw new AIError("Claude Code devolvió una respuesta vacía");
      return result;
    },
  };
}
