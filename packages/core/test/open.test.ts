import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import { createApp } from "../src/app";
import type { MessageConnector } from "../src/connectors/types";
import { planOpen, runOpen } from "../src/open";
import { Store } from "../src/store";

const TEAMS = { "magnar-hq.slack.com": "T012ABC" };
const PERMA = "https://magnar-hq.slack.com/archives/C0123ABCD/p1795552831135269";

describe("planOpen", () => {
  test("T3 va a la app T3 Code", () => {
    const u = "https://app.t3.codes/threads/env1/th1";
    expect(planOpen(u)).toEqual(["-b", "com.t3tools.t3code", u]);
  });
  test("Slack con team id arma el deep link", () => {
    expect(planOpen(PERMA, TEAMS)).toEqual([
      "-b", "com.tinyspeck.slackmacgap",
      "slack://channel?team=T012ABC&id=C0123ABCD&message=1795552831.135269",
    ]);
  });
  test("thread_ts se agrega si es valido", () => {
    const u = `${PERMA}?thread_ts=1795552000.000100&cid=C0123ABCD`;
    expect(planOpen(u, TEAMS)![2]).toBe("slack://channel?team=T012ABC&id=C0123ABCD&message=1795552831.135269&thread_ts=1795552000.000100");
    expect(planOpen(`${PERMA}?thread_ts=evil&x=1`, TEAMS)![2]).not.toContain("thread_ts");
  });
  test("Slack sin team id abre el https en el navegador", () => {
    expect(planOpen(PERMA, {})).toEqual([PERMA]);
    expect(planOpen(PERMA, { "otro.slack.com": "T999" })).toEqual([PERMA]);
  });
  test("ids mal formados no arman deep link", () => {
    expect(planOpen("https://magnar-hq.slack.com/archives/c01&x=1/p1795552831135269", TEAMS)).toHaveLength(1);
    expect(planOpen("https://magnar-hq.slack.com/archives/C0123ABCD/p12345", TEAMS)).toHaveLength(1);
    expect(planOpen(PERMA, { "magnar-hq.slack.com": "T1&evil=1" })).toEqual([PERMA]);
    expect(planOpen("https://magnar-hq.slack.com/archives/C0123ABCD/p1795552831135269x", TEAMS)).toEqual(["https://magnar-hq.slack.com/archives/C0123ABCD/p1795552831135269x"]);
  });
  test("no-https se rechaza", () => {
    for (const u of ["http://app.t3.codes/x", "slack://channel?team=T1", "file:///etc/passwd", "javascript:alert(1)", "-a Calculator", "", "https://"]) {
      expect(planOpen(u, TEAMS)).toBeNull();
    }
  });
  test("otros hosts van al navegador", () => {
    expect(planOpen("https://example.com/a?b=1")).toEqual(["https://example.com/a?b=1"]);
    expect(planOpen("https://evilslack.com/archives/C0123ABCD/p1795552831135269", TEAMS)).toHaveLength(1);
    expect(planOpen("https://app.t3.codes.evil.com/x")).toEqual(["https://app.t3.codes.evil.com/x"]);
  });
});

describe("runOpen", () => {
  test("si la app no esta instalada cae al https", async () => {
    const calls: string[][] = [];
    await runOpen(PERMA, TEAMS, async (a) => { calls.push(a); return a[0] === "-b" ? 1 : 0; });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual([PERMA]);
  });
});

class NoAgents implements AgentAdapter {
  kind = "t3"; displayName = "x";
  async detect() { return { installed: false, running: false }; }
  async listProjects() { return []; }
  async listSessions() { return []; }
  async start(): Promise<never> { throw new Error("no"); }
  async send() {}
  async get(): Promise<never> { throw new Error("no"); }
}

describe("POST /open", () => {
  const setup = () => {
    const store = new Store(mkdtempSync(join(tmpdir(), "sm-open-")));
    store.put("space", { id: "s1", name: "S", letter: "S", color: "#111111", order: 0 });
    store.setSetting("activeSpace", "s1");
    store.put("account", { id: "a1", spaceId: "s1", kind: "slack", name: "Magnar" });
    const runs: string[][] = [];
    let auth = 0;
    const slack = {
      info: { kind: "slack", displayName: "Slack", auth: "token", fields: [], sendsAs: "you" },
      workspace: async () => { auth++; return { teamId: "T012ABC", teamUrl: "https://magnar-hq.slack.com/" }; },
    } as unknown as MessageConnector;
    const app = createApp({ store, token: "tok", adapter: new NoAgents(), connectors: [slack], openRunner: async (a) => { runs.push(a); return 0; } });
    const post = async (body: unknown, token = "tok") => {
      const res = await app.fetch(new Request("http://x/open", {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      return { status: res.status, body: (await res.json()) as any };
    };
    return { store, runs, post, auths: () => auth };
  };

  test("T3 y no-https", async () => {
    const { runs, post } = setup();
    expect((await post({ url: "https://app.t3.codes/threads/e/t" })).body).toEqual({ ok: true });
    expect(runs[0].slice(0, 2)).toEqual(["-b", "com.t3tools.t3code"]);
    expect((await post({ url: "http://example.com" })).status).toBe(400);
    expect((await post({ url: 5 })).status).toBe(400);
    expect((await post({ url: "https://example.com" }, "bad")).status).toBe(401);
    expect(runs).toHaveLength(1);
  });

  test("Slack llena teamId una sola vez y abre la app", async () => {
    const { store, runs, post, auths } = setup();
    expect((await post({ url: PERMA })).status).toBe(200);
    expect(runs[0][2]).toContain("slack://channel?team=T012ABC");
    expect(store.get("account", "a1")?.teamId).toBe("T012ABC");
    await post({ url: PERMA });
    expect(auths()).toBe(1);
  });
});
