// HTTP routes of the core (see contract.ts). main.ts only wires this to Bun.serve.
import type { AgentAdapter } from "./agents/types";
import type { AppState, MonitorView, SpaceView } from "./contract";
import { seedDemo } from "./demo";
import type { Item } from "./model";
import { buildQueue } from "./queue";
import type { Store } from "./store";
import { Sync } from "./sync";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
const bad = (m: string) => new HttpError(400, m);
const notFound = () => new HttpError(404, "not found");

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });

type Body = Record<string, unknown>;

/** A string field of 1..max chars (or empty when `optional`). */
function str(b: Body, key: string, max: number, optional = false): string | undefined {
  const v = b[key];
  if (v === undefined && optional) return undefined;
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max) throw bad(`invalid ${key}`);
  return v;
}

const spaceFields = (b: Body, partial: boolean) => {
  const o = partial ? true : false;
  const name = str(b, "name", 60, o)?.trim();
  const letter = str(b, "letter", 8, o);
  if (letter !== undefined && [...letter].length !== 1) throw bad("invalid letter");
  const color = str(b, "color", 32, o);
  return { name, letter, color };
};

export interface AppOptions {
  store: Store;
  token: string;
  adapter: AgentAdapter;
  /** Poll intervals of the sync loop (ms). Tests pass small values. */
  intervals?: { fast: number; slow: number };
}

export function createApp({ store, token, adapter, intervals }: AppOptions) {
  const sync = new Sync(store, adapter, intervals);

  function activeSpaceId(): string {
    const saved = store.getSetting("activeSpace");
    return saved && store.get("space", saved) ? saved : (store.list("space").sort((a, b) => a.order - b.order)[0]?.id ?? "");
  }

  /** Everything the UI needs, scoped to the active space only. */
  function state(): AppState {
    const spaceId = activeSpaceId();
    const spaces = store.list("space").sort((a, b) => a.order - b.order);
    const items = spaceId ? store.list("item", spaceId) : [];
    const accounts = spaceId ? store.list("account", spaceId) : [];
    const places = store.list("place").filter((p) => accounts.some((a) => a.id === p.accountId));
    const monitors: MonitorView[] = (spaceId ? store.list("monitor", spaceId) : []).map((m) => {
      const mine = items.filter((i) => i.monitorId === m.id && i.state !== "done");
      return {
        ...m,
        sources: m.placeIds.flatMap((id) => {
          const p = places.find((x) => x.id === id);
          const a = p && accounts.find((x) => x.id === p.accountId);
          return p && a ? [{ placeId: p.id, name: p.name, accountKind: a.kind, accountName: a.name }] : [];
        }),
        counts: {
          work: mine.filter((i) => i.verdict === "work").length,
          doubt: mine.filter((i) => i.verdict === "doubt").length,
        },
        messages: mine,
      };
    });
    const all = store.list("agentProject");
    const projects = spaceId ? all.filter((p) => p.spaceId === spaceId) : [];
    const sessions = store
      .list("agentSession")
      .filter((s) => projects.some((p) => p.id === s.projectId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      demo: store.getSetting("demo") === "1",
      needsSetup: spaces.length === 0,
      spaces: spaces.map(({ id, name, letter, color }): SpaceView => ({ id, name, letter, color })),
      activeSpaceId: spaceId,
      queue: buildQueue(items),
      monitors,
      accounts,
      agents: { projects, sessions, unassigned: all.filter((p) => p.spaceId === null), error: sync.error },
      tools: { t3: sync.detection },
      connectors: [], // wave 2: filled by the connector registry
      ai: { configured: false, monthCostUsd: 0, monthLimitUsd: null },
    };
  }

  /** An item of the active space, or 404 (also when it belongs to another space). */
  function activeItem(id: string): Item {
    const item = store.get("item", id);
    if (!item || item.spaceId !== activeSpaceId()) throw notFound();
    return item;
  }

  async function agentCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw new HttpError(502, e instanceof Error ? e.message : "agent error");
    }
  }

  async function route(req: Request, url: URL): Promise<Response> {
    const { pathname } = url;
    const post = req.method === "POST";
    if (req.method === "GET" && pathname === "/state") return json(state());
    if (!post) throw notFound();

    const readBody = async (): Promise<Body> => {
      const b = await req.json().catch(() => null);
      if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("invalid body");
      return b as Body;
    };
    const seg = pathname.split("/").filter(Boolean).map(decodeURIComponent);

    if (pathname === "/space") {
      const id = str(await readBody(), "id", 200)!;
      if (!store.get("space", id)) throw notFound();
      store.setSetting("activeSpace", id);
      return json(state());
    }

    if (pathname === "/spaces") {
      const { name, letter, color } = spaceFields(await readBody(), false);
      const id = `sp-${crypto.randomUUID().slice(0, 8)}`;
      const order = Math.max(-1, ...store.list("space").map((s) => s.order)) + 1;
      store.put("space", { id, name: name!, letter: letter!, color: color!, order });
      store.setSetting("activeSpace", id);
      return json(state());
    }

    if (seg[0] === "spaces" && seg.length === 2) {
      const cur = store.get("space", seg[1]);
      if (!cur) throw notFound();
      const { name, letter, color } = spaceFields(await readBody(), true);
      store.update("space", cur.id, {
        ...(name !== undefined && { name }),
        ...(letter !== undefined && { letter }),
        ...(color !== undefined && { color }),
      });
      return json(state());
    }

    if (pathname === "/demo") {
      if (state().needsSetup) seedDemo(store);
      else throw new HttpError(409, "demo is only available on first run");
      return json(state());
    }

    if (pathname === "/agents/refresh") {
      await sync.tick();
      return json(state());
    }

    if (seg[0] === "agents" && seg[1] === "projects" && seg.length === 3) {
      const b = await readBody();
      if (typeof b.assign !== "boolean") throw bad("invalid assign");
      const space = activeSpaceId();
      const p = store.get("agentProject", seg[2]);
      // Projects of another space are invisible here, exactly like missing ones.
      if (!space || !p || (p.spaceId !== null && p.spaceId !== space)) throw notFound();
      if (b.assign) store.update("agentProject", p.id, { spaceId: space });
      else if (p.spaceId === space) store.update("agentProject", p.id, { spaceId: null });
      else throw notFound();
      return json(state());
    }

    if (seg[0] === "items" && seg.length === 2) {
      const item = activeItem(seg[1]);
      const b = await readBody();
      const action = b.action;
      switch (action) {
        case "done": return json(store.update("item", item.id, { state: "done" }));
        case "reopen": return json(store.update("item", item.id, { state: "open", snoozedUntil: null }));
        case "snooze": {
          const until = str(b, "until", 40, true) ?? null;
          if (until !== null && Number.isNaN(Date.parse(until))) throw bad("invalid until");
          return json(store.update("item", item.id, { state: "snoozed", snoozedUntil: until }));
        }
        case "draft": {
          const d = b.draft;
          if (d !== undefined && d !== null && (typeof d !== "string" || d.length > 20_000)) throw bad("invalid draft");
          return json(store.update("item", item.id, { draft: (d as string | null | undefined) ?? null }));
        }
        default: throw bad("invalid action");
      }
    }

    if (seg[0] === "items" && seg[2] === "agent" && (seg.length === 3 || (seg.length === 4 && seg[3] === "reply"))) {
      const item = activeItem(seg[1]);
      const b = await readBody();
      if (item.agentRun?.status === "working") throw new HttpError(409, "agent is already working");

      if (seg.length === 3) {
        const projectId = str(b, "projectId", 200)!;
        const prompt = str(b, "prompt", 50_000)!;
        const title = str(b, "title", 200, true) ?? item.title;
        const project = store.get("agentProject", projectId);
        if (!project || project.spaceId !== item.spaceId) throw notFound();
        if (!adapter.start) throw bad("adapter cannot start sessions");
        const session = await agentCall(() => adapter.start!(project.id, prompt, title));
        const now = new Date().toISOString();
        const updated = store.update("item", item.id, {
          agentRun: { adapter: adapter.kind, sessionId: session.id, projectName: project.name, status: "working", reply: null, url: session.url, startedAt: now },
        });
        sync.poke();
        return json(updated);
      }

      const text = str(b, "text", 50_000)!;
      const run = item.agentRun;
      if (!run) throw bad("item has no agent session");
      if (!adapter.send) throw bad("adapter cannot send messages");
      await agentCall(() => adapter.send!(run.sessionId, text));
      const updated = store.update("item", item.id, { agentRun: { ...run, status: "working", reply: null } });
      sync.poke();
      return json(updated);
    }

    throw notFound();
  }

  async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-allow-methods": "GET, POST",
        },
      });
    }
    if (url.pathname === "/health") return json({ ok: true });
    if (req.headers.get("authorization") !== `Bearer ${token}`) return json({ error: "unauthorized" }, 401);
    try {
      return await route(req, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "internal" }, 500);
    }
  }

  return { fetch, state, sync };
}
