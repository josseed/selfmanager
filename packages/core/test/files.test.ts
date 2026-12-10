// Images of messages: shown through the core (it holds the token) and given to T3 as local files.
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "../src/agents/types";
import { createApp } from "../src/app";
import type { Cursor, MessageConnector } from "../src/connectors/types";
import type { Account, AgentSession, Item, Message, MessageFile, Place } from "../src/model";
import { Store } from "../src/store";

class FakeT3 implements AgentAdapter {
  kind = "t3";
  displayName = "Fake";
  projects = [{ id: "p1", adapter: "t3", name: "alpha", path: "/a" }];
  prompts: string[] = [];
  async detect() { return { installed: true, running: true }; }
  async listProjects() { return this.projects; }
  async listSessions() { return []; }
  async start(projectId: string, prompt: string, title: string): Promise<AgentSession> {
    this.prompts.push(prompt);
    return { id: "th1", adapter: "t3", projectId, title, status: "working", lastMessage: "", updatedAt: new Date().toISOString(), url: "t3://th1" };
  }
  async get() { return { status: "working" as const, lastReply: null, url: "t3://th1" }; }
}

const img: MessageFile = { id: "F1", name: "captura.png", mimetype: "image/png", url: "https://files.slack.com/F1", thumb: "https://files.slack.com/F1t" };

class FakeConnector implements MessageConnector {
  info = { kind: "fake", displayName: "Fake", auth: "token" as const, fields: [], sendsAs: "you" as const };
  queue: Message[] = [];
  downloads: { id: string; thumb: boolean }[] = [];
  fail: string | null = null;
  async connect(): Promise<Account> { return { id: "x", spaceId: "x", kind: "x", name: "ws", me: "U1" }; }
  async disconnect() {}
  async listPlaces(account: Account): Promise<Place[]> { return [{ id: `${account.id}:C1`, accountId: account.id, name: "#infra", kind: "channel" }]; }
  async fetchNew(_a: Account, _p: Place[], _c: Cursor) { const messages = this.queue; this.queue = []; return { messages, cursor: { value: "c" } }; }
  async directToMe() { return { messages: [], cursor: { value: "d" } }; }
  async thread(_a: Account, m: Message) { return [m]; }
  async downloadFile(_a: Account, file: MessageFile, thumb: boolean) {
    if (this.fail) throw new Error(this.fail);
    this.downloads.push({ id: file.id, thumb });
    return { bytes: new Uint8Array(thumb ? [1] : [1, 2, 3]), mimetype: file.mimetype };
  }
}

const TOKEN = "tok";
let store: Store;
let dataDir: string;
let t3: FakeT3;
let conn: FakeConnector;
let app: ReturnType<typeof createApp>;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x${path}`, {
    method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return res;
};

async function setup(): Promise<Item> {
  await call("POST", "/spaces", { name: "A", letter: "A", color: "#123456" });
  await app.sync.tick();
  await call("POST", "/agents/projects/p1", { assign: true });
  const acc = ((await (await call("POST", "/accounts", { kind: "fake", fields: {} })).json()) as any).accounts[0] as Account;
  const place = ((await (await call("GET", `/accounts/${acc.id}/places`)).json()) as Place[])[0];
  const message: Message = { id: `${acc.id}:C1:1`, accountId: acc.id, placeId: place.id, author: "Ana", text: "mira esto", at: new Date().toISOString(), url: "u", threadKey: "C1:1", files: [img] };
  const it = store.put("item", {
    id: "it1", spaceId: acc.spaceId, origin: "direct", source: "Fake · #infra", title: "Ana", excerpt: "", url: null, waitingSince: message.at,
    asksSomething: true, verdict: null, monitorId: null, state: "open", snoozedUntil: null, draft: null, agentRun: null, message, repliedAt: null,
  } as Item);
  return it;
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "sm-files-"));
  store = new Store(mkdtempSync(join(tmpdir(), "sm-files-db-")));
  t3 = new FakeT3();
  conn = new FakeConnector();
  app = createApp({ store, token: TOKEN, adapter: t3, connectors: [conn], dataDir, conversations: { quietMs: 0, tickMs: 0 } });
});

describe("message images", () => {
  test("the UI reads an image through the core; it is cached on disk", async () => {
    const it = await setup();
    const r = await call("GET", `/items/${encodeURIComponent(it.id)}/files/F1?thumb=1`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1]);
    await call("GET", `/items/${encodeURIComponent(it.id)}/files/F1?thumb=1`);
    expect(conn.downloads).toEqual([{ id: "F1", thumb: true }]); // second read from disk
    expect((await call("GET", `/items/${encodeURIComponent(it.id)}/files/F9`)).status).toBe(404);
  });

  test("a failed download says why", async () => {
    const it = await setup();
    conn.fail = "Falta el permiso files:read";
    const r = await call("GET", `/items/${encodeURIComponent(it.id)}/files/F1`);
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error).toBe("Falta el permiso files:read");
  });

  test("Enviar a T3 with images: downloaded and listed by path at the end of the prompt", async () => {
    const it = await setup();
    expect((await call("POST", `/items/${encodeURIComponent(it.id)}/agent`, { projectId: "p1", prompt: "x", files: ["nope"] })).status).toBe(404);
    expect((await call("POST", `/items/${encodeURIComponent(it.id)}/agent`, { projectId: "p1", prompt: "x", files: "F1" })).status).toBe(400);
    expect(t3.prompts).toHaveLength(0);
    const r = await call("POST", `/items/${encodeURIComponent(it.id)}/agent`, { projectId: "p1", prompt: "investiga", files: ["F1"] });
    expect(r.status).toBe(200);
    const p = t3.prompts[0];
    expect(p.startsWith("investiga\n\nImágenes de la conversación")).toBe(true);
    const path = p.match(/- (\/\S+\.png) \(captura\.png\)/)?.[1];
    expect(path).toBeTruthy();
    expect(path!.startsWith(dataDir)).toBe(true);
    expect([...readFileSync(path!)]).toEqual([1, 2, 3]);

    expect(existsSync(join(dataDir, "files"))).toBe(true);
  });
});
