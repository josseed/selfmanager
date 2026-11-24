// Self Manager core: a local HTTP API on 127.0.0.1 used by the desktop UI.
// Started by the Tauri shell as a sidecar. Prints "SM_READY <port> <token>" when ready.
import { homedir } from "node:os";
import { join } from "node:path";
import { detectT3 } from "./agents/t3";
import { seedDemo } from "./demo";
import type { Item } from "./model";
import { buildQueue } from "./queue";
import { Store } from "./store";

const dataDir = process.env.SM_DATA_DIR ?? join(homedir(), "Library/Application Support/dev.selfmanager.app");
const token = process.env.SM_TOKEN ?? crypto.randomUUID();
const store = new Store(dataDir);
if (store.isEmpty()) seedDemo(store); // phase 0: no real connectors yet

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });

function activeSpaceId(): string {
  return store.getSetting("activeSpace") ?? store.list("space")[0]?.id ?? "";
}

/** Everything the UI needs, scoped to the active space only. */
function state() {
  const spaceId = activeSpaceId();
  const items = store.list("item", spaceId);
  const accounts = store.list("account", spaceId);
  const places = store.list("place").filter((p) => accounts.some((a) => a.id === p.accountId));
  const monitors = store.list("monitor", spaceId).map((m) => {
    const mine = items.filter((i) => i.monitorId === m.id && i.state !== "done");
    return {
      ...m,
      sources: m.placeIds.map((id) => {
        const p = places.find((x) => x.id === id);
        const a = p && accounts.find((x) => x.id === p.accountId);
        return p && a ? { placeId: p.id, name: p.name, accountKind: a.kind, accountName: a.name } : null;
      }).filter(Boolean),
      counts: {
        work: mine.filter((i) => i.verdict === "work").length,
        doubt: mine.filter((i) => i.verdict === "doubt").length,
      },
      messages: mine,
    };
  });
  const projects = store.list("agentProject").filter((p) => p.spaceId === spaceId);
  const sessions = store.list("agentSession").filter((s) => projects.some((p) => p.id === s.projectId));
  return {
    demo: store.getSetting("demo") === "1",
    spaces: store.list("space").sort((a, b) => a.order - b.order).map(({ id, name, letter, color }) => ({ id, name, letter, color })),
    activeSpaceId: spaceId,
    queue: buildQueue(items),
    monitors,
    accounts,
    agents: { projects, sessions },
    tools: { t3: detectT3() },
  };
}

type ItemAction = { action: "done" | "snooze" | "reopen" | "draft"; until?: string; draft?: string };

function applyItemAction(id: string, body: ItemAction): Item | null {
  const item = store.get("item", id);
  if (!item || item.spaceId !== activeSpaceId()) return null;
  switch (body.action) {
    case "done": return store.update("item", id, { state: "done" });
    case "reopen": return store.update("item", id, { state: "open", snoozedUntil: null });
    case "snooze": return store.update("item", id, { state: "snoozed", snoozedUntil: body.until ?? null });
    case "draft": return store.update("item", id, { draft: body.draft ?? null });
  }
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.SM_PORT ?? 0),
  async fetch(req) {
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
      if (req.method === "GET" && url.pathname === "/state") return json(state());
      if (req.method === "POST" && url.pathname === "/space") {
        const { id } = (await req.json()) as { id: string };
        if (!store.get("space", id)) return json({ error: "no such space" }, 404);
        store.setSetting("activeSpace", id);
        return json(state());
      }
      const m = url.pathname.match(/^\/items\/([^/]+)$/);
      if (req.method === "POST" && m) {
        const item = applyItemAction(decodeURIComponent(m[1]), (await req.json()) as ItemAction);
        return item ? json(item) : json({ error: "not found" }, 404);
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "internal" }, 500);
    }
  },
});

console.log(`SM_READY ${server.port} ${token}`);

// As a sidecar, exit if the desktop app dies without a clean shutdown (SIGKILL, crash):
// the orphaned process gets re-parented to launchd (pid 1).
if (process.env.SM_SIDECAR === "1") {
  setInterval(() => {
    if (process.ppid === 1) {
      server.stop(true);
      process.exit(0);
    }
  }, 2000);
}
