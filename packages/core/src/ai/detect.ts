// Detects the installed CLIs, their config folders ("accounts") and whether each is logged in,
// without spending tokens: `claude auth status` and `codex login status` only read local state.
// Never reads or prints credentials. Cached ~60 s.
import { homedir } from "node:os";
import type { AiProviderView } from "../contract";
import { accountEnv, findBinary, listAccountDirs, runCli, type Provider, type Runner } from "./cli";

export const DETECT_TTL_MS = 60_000;
const DETECT_TIMEOUT_MS = 10_000;

export interface DetectorOpts {
  home?: string;
  runner?: Runner;
  /** Binary lookup (tests). */
  findBinary?: (name: string) => string | null;
  /** Account folders (tests). */
  listAccounts?: (provider: Provider) => { account: string; label: string }[];
  now?: () => number;
  ttlMs?: number;
}

const DISPLAY: Record<Provider, string> = { claude: "Claude Code", codex: "Codex" };

export const parseVersion = (s: string): string | null => /\d+\.\d+\.\d+(?:[-+.\w]*)?/.exec(s)?.[0] ?? null;

/** `claude auth status` prints JSON with `loggedIn`. */
export function parseClaudeLoggedIn(stdout: string): boolean {
  try {
    return (JSON.parse(stdout) as { loggedIn?: unknown }).loggedIn === true;
  } catch {
    return false;
  }
}

/** `codex login status` prints "Logged in using …" and exits 0 when logged in. */
export function parseCodexLoggedIn(code: number | null, out: string): boolean {
  return code === 0 && /logged in/i.test(out) && !/not logged in/i.test(out);
}

export function createDetector(o: DetectorOpts = {}) {
  const home = o.home ?? homedir();
  const runner = o.runner ?? runCli;
  const find = o.findBinary ?? ((n: string) => findBinary(n, { home }));
  const accounts = o.listAccounts ?? ((p: Provider) => listAccountDirs(p, home));
  const now = o.now ?? Date.now;
  const ttl = o.ttlMs ?? DETECT_TTL_MS;
  let cache: { at: number; value: AiProviderView[] } | null = null;
  let inflight: Promise<AiProviderView[]> | null = null;
  let n = 0;

  const exec = (bin: string, args: string[], env: Record<string, string>) =>
    runner({ key: `detect:${n++}`, argv: [bin, ...args], stdin: "", env, timeoutMs: DETECT_TIMEOUT_MS }).catch(() => ({
      code: -1 as number | null,
      stdout: "",
      stderr: "",
      timedOut: true,
      files: {},
    }));

  async function detectOne(provider: Provider): Promise<AiProviderView> {
    const bin = find(provider);
    if (!bin) return { provider, displayName: DISPLAY[provider], installed: false, version: null, accounts: [] };
    const v = await exec(bin, ["--version"], {});
    const accts = await Promise.all(
      accounts(provider).map(async ({ account, label }) => {
        const env = accountEnv(provider, account, home);
        const r =
          provider === "claude"
            ? await exec(bin, ["auth", "status"], env)
            : await exec(bin, ["login", "status"], env);
        const loggedIn =
          provider === "claude" ? parseClaudeLoggedIn(r.stdout) : parseCodexLoggedIn(r.code, `${r.stdout}\n${r.stderr}`);
        return { account, label, loggedIn };
      }),
    );
    return { provider, displayName: DISPLAY[provider], installed: true, version: parseVersion(v.stdout), accounts: accts };
  }

  async function providers(force = false): Promise<AiProviderView[]> {
    if (!force && cache && now() - cache.at < ttl) return cache.value;
    if (inflight) return inflight;
    inflight = Promise.all((["claude", "codex"] as const).map(detectOne))
      .then((value) => {
        cache = { at: now(), value };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return { providers, invalidate: () => void (cache = null) };
}

export type Detector = ReturnType<typeof createDetector>;
