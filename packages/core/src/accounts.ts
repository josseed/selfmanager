// Reconnecting the same account (same workspace and user) must not lose its history.
// - Removing an account leaves a tombstone (its places and which monitors used them).
// - Connecting an account whose identity matches a live account or a tombstone reuses that id,
//   so items, cursors and monitor sources keep working.
// - Items left behind by an account removed before tombstones existed are adopted by the live
//   account of the same workspace (Slack: by permalink host).
import type { ConnectorContext, MessageConnector } from "./connectors/types";
import type { Account, Item, Place } from "./model";
import type { Store } from "./store";

const TOMB = "account.removed.";

interface Tombstone {
  account: Account;
  places: Place[];
  /** monitor id → its place ids of this account at removal time. */
  monitors: Record<string, string[]>;
}

/** Same workspace (Slack team id, else the account name: email, server) and same user. */
export function identityKey(a: Pick<Account, "kind" | "teamId" | "me" | "name">): string {
  return `${a.kind}|${a.teamId || a.name}|${a.me ?? ""}`;
}

export function saveTombstone(store: Store, account: Account) {
  const places = store.list("place").filter((p) => p.accountId === account.id);
  const ids = new Set(places.map((p) => p.id));
  const monitors: Record<string, string[]> = {};
  for (const m of store.list("monitor", account.spaceId)) {
    const mine = m.placeIds.filter((id) => ids.has(id));
    if (mine.length) monitors[m.id] = mine;
  }
  const { error: _e, live: _l, liveError: _le, ...rest } = account;
  store.setSetting(TOMB + account.id, JSON.stringify({ account: rest, places, monitors } satisfies Tombstone));
}

/**
 * Which id a freshly connected account should take: a live account or a removed one of the same
 * identity in the same space, else `fresh`. Moves the per-account secret to that id.
 */
export async function reuseId(store: Store, secrets: ConnectorContext["secrets"], made: Account, fresh: string, spaceId: string): Promise<{ id: string; restored: Tombstone | null; existing: boolean }> {
  const key = identityKey(made);
  const live = store.list("account").find((a) => a.spaceId === spaceId && a.kind === made.kind && identityKey(a) === key);
  const tomb = live ? null : tombstonesIn(store, spaceId).find((t) => identityKey(t.account) === key) ?? null;
  const id = live?.id ?? tomb?.account.id ?? fresh;
  if (id !== fresh) {
    const s = await secrets.get(`account:${fresh}`);
    if (s) await secrets.set(`account:${id}`, s);
    await secrets.remove(`account:${fresh}`).catch(() => {});
  }
  return { id, restored: tomb, existing: !!live };
}

function tombstonesIn(store: Store, spaceId: string): Tombstone[] {
  const out: Tombstone[] = [];
  for (const k of store.settingKeys(TOMB)) {
    try {
      const t = JSON.parse(store.getSetting(k) ?? "") as Tombstone;
      if (t.account?.spaceId === spaceId) out.push(t);
    } catch { /* ignore a broken tombstone */ }
  }
  return out;
}

/** Puts back the places and monitor sources the account had when it was removed. */
export function restoreTombstone(store: Store, t: Tombstone) {
  for (const p of t.places) store.put("place", p);
  for (const [monId, ids] of Object.entries(t.monitors)) {
    const m = store.get("monitor", monId);
    if (m) store.update("monitor", monId, { placeIds: [...new Set([...m.placeIds, ...ids])] });
  }
  store.deleteSettings(TOMB + t.account.id);
}

const swap = <T>(v: T, from: string, to: string): T => JSON.parse(JSON.stringify(v).split(from).join(to));

/**
 * Items whose account no longer exists and that belong to `account`'s workspace move to it.
 * When the account already has the same conversation, the orphan is closed instead (no duplicate).
 * Monitor sources the orphans came from are recreated. Returns how many items moved or closed.
 */
export async function adoptOrphans(store: Store, account: Account, connector: MessageConnector | undefined): Promise<number> {
  const host = account.teamUrl;
  if (account.kind !== "slack" || !host) return 0;
  const alive = new Set(store.list("account").map((a) => a.id));
  const orphans = store.list("item", account.spaceId).filter((i) => {
    const m = i.message;
    return !!m && !alive.has(m.accountId) && m.url.startsWith(host);
  });
  if (!orphans.length) return 0;
  const now = new Date().toISOString();
  const sources = new Map<string, Set<string>>(); // monitor → new place ids
  for (const it of orphans) {
    const old = it.message!.accountId;
    const moved = swap<Item>(it, old, account.id);
    if (moved.id !== it.id && store.get("item", moved.id)) {
      // The live account already follows this conversation: keep that one.
      store.update("item", it.id, { message: moved.message, conversation: moved.conversation, ...(it.state === "done" ? {} : { state: "done", closedAt: now }) });
      continue;
    }
    store.put("item", moved);
    if (moved.id !== it.id) store.delete("item", it.id);
    if (moved.monitorId && moved.message?.placeId) {
      if (!sources.has(moved.monitorId)) sources.set(moved.monitorId, new Set());
      sources.get(moved.monitorId)!.add(moved.message.placeId);
    }
  }
  // Sources first (with the channel id as name), so a slow or blocked Slack can't lose them.
  for (const [monId, ids] of sources) {
    const m = store.get("monitor", monId);
    if (!m) continue;
    for (const id of ids) {
      if (!store.get("place", id)) store.put("place", { id, accountId: account.id, name: id.slice(id.indexOf(":") + 1), kind: "channel" });
    }
    store.update("monitor", monId, { placeIds: [...new Set([...m.placeIds, ...ids])] });
  }
  if (sources.size && connector) {
    // Cosmetic: real channel names, in the background.
    void connector.listPlaces(account).then((list) => {
      for (const p of list) if (store.get("place", p.id)?.name === p.id.slice(p.id.indexOf(":") + 1)) store.put("place", p);
    }).catch(() => {});
  }
  return orphans.length;
}
