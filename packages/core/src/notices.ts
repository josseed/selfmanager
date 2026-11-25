// Notices: what the desktop shell should announce with a native notification, plus the Dock badge.
// Notices of a space are kept while that space is inactive but never exposed; when the user
// switches to it they are dropped (the queue shows them, not a burst of notifications).
import type { Item } from "./model";
import { isVisible } from "./queue";
import type { Store } from "./store";

export interface Notice {
  id: string;
  itemId: string;
  spaceId: string;
  title: string;
  body: string;
  at: string;
}

const KEY = "notices";
const SETTING = "notifications";
const MAX_KEPT = 200;
const MAX_BODY = 140;

export const clip = (s: string, n = MAX_BODY) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** THE definition of the Dock badge: open items that ask something, are "work", or are T3 waiting. */
export function needsYou(item: Item, now = new Date()): boolean {
  return (
    isVisible(item, now) &&
    (item.asksSomething || (item.origin === "monitor" && item.verdict === "work") || item.agentRun?.status === "waiting")
  );
}

export const badgeCount = (items: Item[], now = new Date()) => items.filter((i) => needsYou(i, now)).length;

export class Notices {
  constructor(private store: Store) {}

  enabled(): boolean {
    return this.store.getSetting(SETTING) !== "0";
  }

  setEnabled(on: boolean) {
    this.store.setSetting(SETTING, on ? "1" : "0");
    if (!on) this.store.setSetting(KEY, "[]");
  }

  private load(): Notice[] {
    try {
      const v = JSON.parse(this.store.getSetting(KEY) ?? "[]");
      return Array.isArray(v) ? (v as Notice[]) : [];
    } catch {
      return [];
    }
  }

  private save(list: Notice[]) {
    this.store.setSetting(KEY, JSON.stringify(list.slice(-MAX_KEPT)));
  }

  /** Records a notice for an item (no-op when disabled or already recorded). `key` makes the event unique. */
  add(item: Item, key: string, title: string, body: string) {
    if (!this.enabled()) return;
    const id = `${item.id}:${key}`;
    const list = this.load();
    if (list.some((n) => n.id === id)) return;
    list.push({ id, itemId: item.id, spaceId: item.spaceId, title: clip(title, 80), body: clip(body), at: new Date().toISOString() });
    this.save(list);
  }

  /** Not yet delivered notices of the active space only. */
  visible(spaceId: string): Notice[] {
    return this.enabled() && spaceId ? this.load().filter((n) => n.spaceId === spaceId) : [];
  }

  ack(ids: string[]) {
    const gone = new Set(ids);
    this.save(this.load().filter((n) => !gone.has(n.id)));
  }

  /** The item's agent run was cleared or replaced: its pending notices no longer apply. */
  dropItem(itemId: string) {
    this.save(this.load().filter((n) => n.itemId !== itemId));
  }

  /** The user switched to this space: whatever piled up there is not replayed. */
  dropSpace(spaceId: string) {
    this.save(this.load().filter((n) => n.spaceId !== spaceId));
  }
}
