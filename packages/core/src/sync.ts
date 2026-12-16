import { detectT3 } from "./agents/t3";
import type { AgentAdapter, Detection } from "./agents/types";
import type { MessageEngine } from "./messages";
import type { AgentProject, AgentSession, Item } from "./model";
import type { Notices } from "./notices";
import type { Store } from "./store";

const ENDED = new Set(["done", "waiting", "failed"]);

/**
 * Keeps the local copy of the agent tool in step: projects, sessions of assigned projects,
 * runs started from items, and items for sessions that wait on you. It only reads and writes
 * the store; it never starts or sends anything (that happens in the /items/:id/agent* routes).
 */
export class Sync {
  error: string | null = null;
  detection: Detection = detectT3();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private lastLogged = "";

  constructor(
    private store: Store,
    readonly adapter: AgentAdapter,
    private opts = { fast: 5_000, slow: 30_000 },
    private engine: MessageEngine | null = null,
    private notices: Notices | null = null,
    /** Called with the space id when a pass saw new or changed sessions of its projects. */
    private onSessionsChanged: ((spaceId: string) => void) | null = null,
    /** Called at the end of each pass (follows analysis threads). Must not throw. */
    private onPass: (() => Promise<void>) | null = null,
  ) {}

  start() {
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Poll soon (a run was just started). */
  poke() {
    if (!this.stopped) this.schedule(this.opts.fast);
  }

  private working(): boolean {
    return this.store.list("item").some((i) => i.agentRun?.status === "working");
  }

  private schedule(delay: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      await this.tick(false);
      if (!this.stopped) this.schedule(this.working() ? this.opts.fast : this.opts.slow);
    }, delay);
  }

  /**
   * One pass. Concurrent calls share the same run. Never throws. `force` also runs the message
   * engine now (the scheduled loop passes false: the engine then runs about once a minute).
   */
  tick(force = true): Promise<void> {
    this.running ??= this.run(force)
      .catch((e) => void this.fail(e))
      .finally(() => (this.running = null));
    return this.running;
  }

  /** Log a message once until it changes. Returns it. */
  private fail(e: unknown): string {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg !== this.lastLogged) console.error(`[sync] ${msg}`);
    this.lastLogged = msg;
    return msg;
  }

  private async run(force: boolean) {
    if (this.store.getSetting("demo") === "1") return; // demo data never touches the real adapter
    const { store, adapter } = this;

    try {
      this.detection = await adapter.detect();
    } catch {
      /* keep the last detection */
    }

    // 1. Projects: upsert keeping spaceId. On error keep the last known list.
    try {
      for (const p of await adapter.listProjects()) {
        const cur = store.get("agentProject", p.id);
        store.put("agentProject", { ...p, spaceId: cur?.spaceId ?? null });
      }
      this.error = null;
    } catch (e) {
      this.error = this.fail(e);
    }

    // 2. Sessions of assigned projects (each project only writes its own sessions).
    const assigned = store.list("agentProject").filter((p) => p.adapter === adapter.kind && p.spaceId !== null);
    const changed = new Set<string>();
    for (const p of assigned) {
      try {
        const fresh = await adapter.listSessions(p.id);
        const ids = new Set(fresh.map((s) => s.id));
        for (const old of store.list("agentSession")) {
          if (old.projectId === p.id && !ids.has(old.id)) store.delete("agentSession", old.id);
        }
        fresh.forEach((s) => {
          if (store.get("agentSession", s.id)?.updatedAt !== s.updatedAt) changed.add(p.spaceId!);
          store.put("agentSession", { ...s, projectId: p.id });
        });
      } catch (e) {
        this.fail(e);
      }
    }

    await this.pollRuns();
    this.syncWaiting(assigned);
    changed.forEach((id) => this.onSessionsChanged?.(id));
    void this.onPass?.().catch(() => undefined); // not awaited: analysis must never delay a sync pass

    // 3. Messages from connectors. Forced passes wait for it; scheduled ones don't block agent polling.
    if (this.engine) {
      const done = this.engine.maybeRun(force);
      if (force) await done;
    }
  }

  /** Items sent to the agent: follow the thread; when it ends, bring the item back to the top. */
  private async pollRuns() {
    for (const item of this.store.list("item")) {
      const run = item.agentRun;
      if (!run || run.status !== "working" || run.adapter !== this.adapter.kind) continue;
      try {
        const r = await this.adapter.get(run.sessionId);
        // Cleared or replaced while we were waiting on the adapter: drop this result.
        const cur = this.store.get("item", item.id);
        if (cur?.agentRun?.sessionId !== run.sessionId) continue;
        if (r.status === "working") {
          this.store.update("item", item.id, { agentRun: { ...cur.agentRun, reply: r.lastReply, url: r.url } });
          if (!run.flow?.callbackId && (r.lastReply ?? null) !== (run.reply ?? null)) this.reanalyze(item);
        } else if (ENDED.has(r.status)) {
          // The user already dismissed it (maybe while we waited on the adapter): leave it closed.
          const done = cur.state === "done";
          const next = this.store.update("item", item.id, {
            agentRun: { ...cur.agentRun, status: r.status, reply: r.lastReply, url: r.url },
            state: done ? "done" : "open",
            snoozedUntil: done ? cur.snoozedUntil : null,
            waitingSince: new Date().toISOString(),
          });
          // A prior reply can classify the conversation as resolved before the follow-up is ready.
          // Sending the callback result triggers its own reanalysis.
          if (!run.flow?.callbackId) this.reanalyze(item);
          // A flow run that ended well tells you once its draft is written (flows.ts), not here.
          if (next && !done && !(run.flow && r.status === "done")) {
            const what = { done: "Terminó", waiting: "Te pregunta", failed: "Falló" }[r.status as "done" | "waiting" | "failed"];
            this.notices?.add(next, `run-${r.status}-${next.waitingSince}`, `T3 · ${run.projectName}`, `${what}: ${item.title}`);
          }
        }
      } catch (e) {
        this.fail(e);
      }
    }
  }

  /** The T3 session of a conversation item changed: the AI re-reads the conversation with it. */
  private reanalyze(item: Item) {
    if (item.conversation) this.engine?.conversations.retouch(item.id);
  }

  /** Sessions that wait on you and are not tied to an item get one agent item, closed when they stop waiting. */
  private syncWaiting(projects: AgentProject[]) {
    const { store } = this;
    const items = store.list("item");
    for (const p of projects) {
      for (const s of store.list("agentSession").filter((x) => x.projectId === p.id)) {
        const id = `agent-${this.adapter.kind}-${s.id}`;
        const mine = store.get("item", id);
        if (s.status === "waiting") {
          if (mine) {
            // Closed by us earlier and waiting again: bring it back. A dismissed item (still "waiting") stays done.
            if (mine.state === "done" && mine.agentRun?.status !== "waiting") {
              const back = this.reopen(mine, s);
              if (back) this.notices?.add(back, `wait-${back.waitingSince}`, back.source, `Te pregunta: ${back.title}`);
            }
          } else if (!items.some((i) => i.agentRun?.sessionId === s.id)) {
            const made = store.put("item", this.newItem(id, p, s));
            this.notices?.add(made, `wait-${made.waitingSince}`, made.source, `Te pregunta: ${made.title}`);
          }
        } else if (mine && mine.state !== "done" && mine.agentRun?.status === "waiting") {
          store.update("item", id, { state: "done", closedAt: new Date().toISOString(), agentRun: { ...mine.agentRun, status: s.status } });
        }
      }
    }
  }

  private reopen(item: Item, s: AgentSession) {
    return this.store.update("item", item.id, {
      state: "open",
      snoozedUntil: null,
      excerpt: s.lastMessage,
      waitingSince: new Date().toISOString(),
      agentRun: item.agentRun && { ...item.agentRun, status: "waiting" },
    });
  }

  private newItem(id: string, p: AgentProject, s: AgentSession): Item {
    const at = new Date().toISOString();
    return {
      id, spaceId: p.spaceId!, origin: "agent", source: `T3 · ${p.name}`, title: s.title, excerpt: s.lastMessage,
      url: s.url, waitingSince: at, asksSomething: true, verdict: null, monitorId: null, state: "open",
      snoozedUntil: null, draft: null,
      agentRun: { adapter: this.adapter.kind, sessionId: s.id, projectName: p.name, status: "waiting", reply: null, url: s.url, startedAt: at },
    };
  }
}
