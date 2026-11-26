// Opens links the UI shows in their native app (T3 Code, Slack) with /usr/bin/open.
// Only https links are accepted. Always an argv array, never a shell. Nothing is logged.
import type { Account } from "./model";

export const T3_BUNDLE = "com.t3tools.t3code";
export const SLACK_BUNDLE = "com.tinyspeck.slackmacgap";

const SLACK_HOST = /^([a-z0-9][a-z0-9-]*)\.slack\.com$/;
const CHANNEL = /^[A-Z0-9]{2,20}$/;
const PERMA = /^p(\d{10})(\d{6})$/;
const TS = /^\d{10}\.\d{6}$/;
const TEAM = /^[A-Z0-9]{2,20}$/;

export const parseHttps = (raw: string): URL | null => {
  if (typeof raw !== "string" || raw.length > 4096 || !raw.startsWith("https://")) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
};

/** Slack workspace host (e.g. "magnar-hq.slack.com") of an archives permalink, or null. */
export function slackPermalinkHost(raw: string): string | null {
  const u = parseHttps(raw);
  if (!u || !SLACK_HOST.test(u.hostname) || !/^\/archives\/[^/]+\/p\d+\/?$/.test(u.pathname)) return null;
  return u.hostname;
}

/**
 * argv for /usr/bin/open, or null if the url is not https.
 * `slackTeams` maps a workspace host ("x.slack.com") to its team id.
 */
export function planOpen(raw: string, slackTeams: Record<string, string> = {}): string[] | null {
  const u = parseHttps(raw);
  if (!u) return null;
  if (u.hostname === "app.t3.codes") return ["-b", T3_BUNDLE, raw];
  const host = slackPermalinkHost(raw);
  if (host) {
    const m = u.pathname.split("/"); // ["", "archives", C, "p…"]
    const pm = PERMA.exec(m[3] ?? "");
    const team = Object.hasOwn(slackTeams, host) ? slackTeams[host] : undefined;
    if (team && TEAM.test(team) && CHANNEL.test(m[2]) && pm) {
      const q = new URLSearchParams({ team, id: m[2], message: `${pm[1]}.${pm[2]}` });
      const thread = u.searchParams.get("thread_ts");
      if (thread && TS.test(thread)) q.set("thread_ts", thread);
      return ["-b", SLACK_BUNDLE, `slack://channel?${q}`];
    }
  }
  return [raw];
}

export type OpenRunner = (args: string[]) => Promise<number>;

/** Real runner: spawns /usr/bin/open and resolves with its exit code. */
export const spawnOpen: OpenRunner = async (args) => {
  const p = Bun.spawn(["/usr/bin/open", ...args], { stdout: "ignore", stderr: "ignore" });
  return await p.exited;
};

/** Runs the plan; if the native app is missing (non-zero exit) opens the https url normally. */
export async function runOpen(raw: string, slackTeams: Record<string, string>, run: OpenRunner): Promise<boolean> {
  const plan = planOpen(raw, slackTeams);
  if (!plan) return false;
  let code = 1;
  try {
    code = await run(plan);
  } catch {
    code = 1;
  }
  if (code !== 0 && plan[0] === "-b") await run([raw]);
  return true;
}

export interface OpenDeps {
  accounts: () => Account[];
  save: (a: Account) => void;
  /** Fetches team id/url of a Slack account (one auth.test). */
  workspace: (a: Account) => Promise<{ teamId: string; teamUrl: string } | null>;
  run: OpenRunner;
}

const hostOf = (u?: string) => {
  try {
    return u ? new URL(u).hostname : "";
  } catch {
    return "";
  }
};

/** Handles POST /open: fills teamId/teamUrl lazily for Slack accounts, then opens. False = not https. */
export async function handleOpen(raw: string, d: OpenDeps): Promise<boolean> {
  if (!parseHttps(raw)) return false;
  const host = slackPermalinkHost(raw);
  const slack = d.accounts().filter((a) => a.kind === "slack");
  const teams = () => {
    const t: Record<string, string> = {};
    for (const a of slack) if (a.teamId && a.teamUrl) t[hostOf(a.teamUrl)] = a.teamId;
    return t;
  };
  if (host && !(host in teams())) {
    for (const a of slack.filter((x) => !x.teamId || !x.teamUrl)) {
      try {
        const w = await d.workspace(a);
        if (w?.teamId && w.teamUrl) {
          a.teamId = w.teamId;
          a.teamUrl = w.teamUrl;
          d.save(a);
        }
      } catch {
        /* fall back to the browser */
      }
      if (host in teams()) break;
    }
  }
  return runOpen(raw, teams(), d.run);
}
