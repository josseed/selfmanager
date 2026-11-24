import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Detection } from "./types";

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

// Wave 1 stub: replaced by the real CLI-backed adapter.
import type { AgentAdapter } from "./types";
const notYet = () => Promise.reject(new Error("t3Adapter: no implementado"));
export const t3Adapter: AgentAdapter = {
  kind: "t3",
  displayName: "T3 Code",
  detect: async () => detectT3(),
  listProjects: notYet,
  listSessions: notYet,
  start: notYet,
  send: notYet,
  get: notYet,
};
