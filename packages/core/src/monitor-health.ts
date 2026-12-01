// Wave 11: what a monitor remembers about how reading is going (one settings blob per monitor):
// the last fully clean pass, today's read counter, bots seen in the last 7 days and the places
// whose reading keeps failing. Conversation failures live in the pending queue (conversations.ts).
import type { MonitorFailure } from "./contract";
import type { Monitor, Place } from "./model";
import type { Store } from "./store";

export const FETCH_FAIL_PASSES = 3;
const BOT_WINDOW_MS = 7 * 24 * 3_600_000;
const key = (monitorId: string) => `monitor.health.${monitorId}`;

interface FetchFail {
  passes: number;
  error: string;
  lastAt: string;
}

interface Blob {
  checkedAt: string | null;
  day: string;
  read: number;
  /** bot display name -> ISO of the last post seen */
  bots: Record<string, string>;
  fetch: Record<string, FetchFail>;
}

/** Local day of the core process, "YYYY-MM-DD". */
export const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const startOfDay = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

function load(store: Store, monitorId: string, now: number): Blob {
  let b: Blob = { checkedAt: null, day: dayOf(now), read: 0, bots: {}, fetch: {} };
  try {
    const v = JSON.parse(store.getSetting(key(monitorId)) ?? "null");
    if (v && typeof v === "object") b = { ...b, ...v };
  } catch {
    /* corrupt: start clean */
  }
  if (b.day !== dayOf(now)) b = { ...b, day: dayOf(now), read: 0 };
  for (const [name, at] of Object.entries(b.bots)) if (now - Date.parse(at) > BOT_WINDOW_MS) delete b.bots[name];
  return b;
}

function edit(store: Store, monitorId: string, now: number, fn: (b: Blob) => void) {
  const b = load(store, monitorId, now);
  fn(b);
  store.setSetting(key(monitorId), JSON.stringify(b));
}

export const recordRead = (store: Store, monitorId: string, n: number, now: number) => {
  if (n > 0) edit(store, monitorId, now, (b) => void (b.read += n));
};

export const recordBots = (store: Store, monitorId: string, seen: Map<string, string>, now: number) => {
  if (!seen.size) return;
  edit(store, monitorId, now, (b) => {
    for (const [name, at] of seen) if (!b.bots[name] || Date.parse(at) > Date.parse(b.bots[name])) b.bots[name] = at;
  });
};

export const recordCleanPass = (store: Store, monitorId: string, now: number) =>
  edit(store, monitorId, now, (b) => void (b.checkedAt = new Date(now).toISOString()));

/** A read of these places worked (clears their failures) or failed (counts a pass). */
export const recordFetch = (store: Store, monitorId: string, placeIds: string[], error: string | null, now: number) =>
  edit(store, monitorId, now, (b) => {
    for (const id of placeIds) {
      if (error === null) delete b.fetch[id];
      else b.fetch[id] = { passes: (b.fetch[id]?.passes ?? 0) + 1, error: error.slice(0, 180), lastAt: new Date(now).toISOString() };
    }
  });

export const healthOf = (store: Store, monitorId: string, now: number) => {
  const b = load(store, monitorId, now);
  return { checkedAt: b.checkedAt, readToday: b.read, botsSeen: Object.keys(b.bots).sort((a, c) => a.localeCompare(c)) };
};

const channelLabel = (p: Place) => (p.kind === "channel" && !p.name.startsWith("#") ? `#${p.name}` : p.name);

/** Places of the monitor whose reading failed in FETCH_FAIL_PASSES passes in a row. */
export function fetchFailures(store: Store, mon: Monitor, now: number): MonitorFailure[] {
  const b = load(store, mon.id, now);
  const out: MonitorFailure[] = [];
  for (const placeId of mon.placeIds) {
    const f = b.fetch[placeId];
    const place = store.get("place", placeId);
    if (!f || f.passes < FETCH_FAIL_PASSES || !place) continue;
    out.push({
      id: `fetch:${placeId}`, monitorId: mon.id, placeId, stage: "fetch", label: `${channelLabel(place)} · lectura del canal`,
      error: f.error, attempts: f.passes, lastAt: f.lastAt,
    });
  }
  return out;
}

export const failedFetchPlaceIds = (store: Store, mon: Monitor, now: number) => fetchFailures(store, mon, now).map((f) => f.placeId);
export const dropHealth = (store: Store, monitorId: string) => store.deleteSettings(key(monitorId));
