// Runs the user's own logged-in CLIs (Claude Code, Codex) as short-lived child processes.
// - argv array, never a shell; the prompt goes through stdin (never argv, so `ps` shows no messages).
// - cwd = a fresh empty temp dir, deleted afterwards.
// - minimal env: HOME, PATH and the config-folder variable; API keys are never passed so the
//   subscription login of the CLI is the one used.
// - one run at a time per provider/account, with a timeout.
// Nothing here logs prompts or outputs.
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export class AIError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIError";
  }
}

export type Provider = "claude" | "codex";

export interface RunSpec {
  /** Concurrency key: runs with the same key are serialized. */
  key: string;
  /** argv[0] is the binary. Any `{dir}` inside an argument is replaced by the temp working dir. */
  argv: string[];
  stdin: string;
  /** Extra env vars (the config folder); merged on top of the minimal env. */
  env: Record<string, string>;
  timeoutMs: number;
  /** Files to create inside the temp dir before running (name → content). */
  files?: Record<string, string>;
  /** Files (names inside the temp dir) to read back after running. */
  readFiles?: string[];
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  files: Record<string, string>;
}

export type Runner = (spec: RunSpec) => Promise<RunResult>;

const MAX_OUTPUT = 4_000_000;

export const COMMON_BIN_DIRS = (home: string) => [
  join(home, ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(home, ".claude/local"),
  join(home, ".bun/bin"),
  join(home, ".npm-global/bin"),
];

/** First executable `name` in the common install dirs, then in $PATH. Null when not installed. */
export function findBinary(
  name: string,
  opts: { home?: string; path?: string; exists?: (p: string) => boolean } = {},
): string | null {
  const home = opts.home ?? homedir();
  const exists = opts.exists ?? ((p: string) => existsSync(p) && statSync(p).isFile());
  const dirs = [...COMMON_BIN_DIRS(home), ...(opts.path ?? process.env.PATH ?? "").split(":").filter(Boolean)];
  for (const d of dirs) {
    const p = join(d, name);
    if (exists(p)) return p;
  }
  return null;
}

/** PATH for the child: GUI apps start with a minimal one, so add the usual install dirs. */
export function childPath(home: string, base = process.env.PATH ?? ""): string {
  return [...new Set([...COMMON_BIN_DIRS(home), ...base.split(":").filter(Boolean), "/usr/bin", "/bin"])].join(":");
}

const PASSTHROUGH = ["LANG", "LC_ALL", "USER", "LOGNAME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE"];

// Bun's os.userInfo() falls back to "unknown" when USER is unset (as in a GUI app), so ask the system.
let user: string | null | undefined;
function currentUser(): string | null {
  if (user !== undefined) return user;
  const r = Bun.spawnSync(["/usr/bin/id", "-un"]);
  user = r.exitCode === 0 ? r.stdout.toString().trim() || null : null;
  return user;
}

export function minimalEnv(extra: Record<string, string>, home = homedir(), src: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { HOME: home, PATH: childPath(home, src.PATH) };
  for (const k of PASSTHROUGH) if (src[k]) env[k] = src[k] as string;
  // Claude Code finds its login in the macOS Keychain by USER: without it every account looks logged out.
  if (!env.USER) {
    const user = currentUser();
    if (user) env.USER = user;
  }
  // The login of the CLI is what we want, never a key from the environment.
  return { ...env, ...extra };
}

/** Per-key FIFO so a provider/account never runs two CLI processes at once. */
const tails = new Map<string, Promise<unknown>>();
function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  tails.set(key, tail);
  tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return next;
}

/** Collects a stream into `sink.chunks` as it arrives, so partial output survives a kill. */
async function collect(stream: ReadableStream<Uint8Array> | null | undefined, sink: { chunks: Uint8Array[]; n: number }) {
  if (!stream) return;
  try {
    for await (const c of stream) {
      if (sink.n < MAX_OUTPUT) sink.chunks.push(c);
      sink.n += c.length;
    }
  } catch {
    /* stream closed by the kill */
  }
}
const text = (sink: { chunks: Uint8Array[] }) => Buffer.concat(sink.chunks).toString("utf8");

/** The real runner (Bun.spawn). */
export const runCli: Runner = (spec) =>
  serialize(spec.key, async () => {
    const dir = await mkdtemp(join(tmpdir(), "sm-ai-"));
    try {
      for (const [name, content] of Object.entries(spec.files ?? {})) await writeFile(join(dir, name), content, { mode: 0o600 });
      const argv = spec.argv.map((a) => a.replaceAll("{dir}", dir));
      let proc: ReturnType<typeof Bun.spawn>;
      try {
        proc = Bun.spawn(argv, {
          cwd: dir,
          env: minimalEnv(spec.env),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });
      } catch {
        throw new AIError("No se pudo iniciar la herramienta de IA");
      }
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill("SIGKILL");
      }, spec.timeoutMs);
      try {
        const sink = proc.stdin as import("bun").FileSink;
        try {
          sink.write(spec.stdin);
          await sink.end();
        } catch {
          /* the process may have exited before reading stdin; its exit code tells */
        }
        const out = { chunks: [] as Uint8Array[], n: 0 };
        const err = { chunks: [] as Uint8Array[], n: 0 };
        const reading = Promise.all([
          collect(proc.stdout as ReadableStream<Uint8Array>, out),
          collect(proc.stderr as ReadableStream<Uint8Array>, err),
        ]);
        const code = await proc.exited;
        // A killed process can leave grandchildren holding the pipes open: don't wait for them.
        await Promise.race([reading, new Promise((r) => setTimeout(r, timedOut ? 300 : 5000))]);
        const stdout = text(out);
        const stderr = text(err);
        const files: Record<string, string> = {};
        for (const f of spec.readFiles ?? []) files[f] = await readFile(join(dir, f), "utf8").catch(() => "");
        return { code: timedOut ? null : code, stdout, stderr, timedOut, files };
      } finally {
        clearTimeout(timer);
        proc.kill("SIGKILL"); // no-op when already exited; stops stragglers otherwise
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

/** Config-folder env var for each provider. The default folder (~/.claude, ~/.codex) works best with the variable unset for Claude. */
export function accountEnv(provider: Provider, account: string, home = homedir()): Record<string, string> {
  const dir = account.replace(/\/+$/, ""); // a trailing slash changes the keychain entry Claude Code looks up
  if (provider === "claude") return dir === join(home, ".claude") ? {} : { CLAUDE_CONFIG_DIR: dir };
  return { CODEX_HOME: dir };
}

/** Subdirectories of `home` whose name matches the provider's config-folder pattern. */
export function listAccountDirs(provider: Provider, home = homedir()): { account: string; label: string }[] {
  const re = provider === "claude" ? /^\.claude(-.+)?$/ : /^\.codex(-.+)?$/;
  let names: string[] = [];
  try {
    names = readdirSync(home);
  } catch {
    return [];
  }
  return names
    .map((n) => ({ n, m: re.exec(n) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => x.m !== null)
    .filter(({ n }) => {
      try {
        return statSync(join(home, n)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.n.localeCompare(b.n))
    .map(({ n, m }) => ({ account: join(home, n), label: m[1] ? m[1].slice(1) : "por defecto" }));
}
