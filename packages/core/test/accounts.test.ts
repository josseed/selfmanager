import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptOrphans, identityKey } from "../src/accounts";
import type { Account, Item, Monitor } from "../src/model";
import { Store } from "../src/store";

const HOST = "https://acme.slack.com/";
const acc: Account = { id: "acc-new", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME", teamId: "T1", teamUrl: HOST };

function item(id: string, accountId: string, over: Partial<Item> = {}): Item {
  return {
    id, spaceId: "sp1", origin: "direct", source: "Slack · DM", title: "t", excerpt: "", url: null, waitingSince: "2026-01-01T00:00:00Z",
    asksSomething: false, verdict: null, monitorId: null, state: "open", draft: null,
    message: { id: `${accountId}:D1:1.1`, accountId, placeId: `${accountId}:D1`, author: "ana", text: "hola", at: "", url: `${HOST}archives/D1/p11`, threadKey: "D1:1.1" },
    ...over,
  } as Item;
}

describe("accounts", () => {
  test("identityKey: mismo workspace y usuario; otro workspace u otro usuario no", () => {
    expect(identityKey(acc)).toBe(identityKey({ ...acc, name: "Otro nombre" }));
    expect(identityKey(acc)).not.toBe(identityKey({ ...acc, teamId: "T2" }));
    expect(identityKey(acc)).not.toBe(identityKey({ ...acc, me: "U2" }));
    expect(identityKey({ kind: "google", name: "a@x.com", me: "a@x.com" })).not.toBe(identityKey({ kind: "google", name: "b@x.com", me: "b@x.com" }));
  });

  test("adoptOrphans: ítems de una cuenta quitada del mismo workspace pasan a la cuenta viva; si ya existe, el huérfano se cierra", async () => {
    const store = new Store(mkdtempSync(join(tmpdir(), "sm-acc-")));
    store.put("account", acc);
    const mon: Monitor = { id: "mon1", spaceId: "sp1", name: "RAG", rule: "x", placeIds: [], notify: false };
    store.put("monitor", mon);
    store.put("item", item("conv-acc-old:D1:1.1", "acc-old"));
    store.put("item", item("conv-acc-old:D2:2.2", "acc-old"));
    const m3 = item("conv-acc-old:C3:3.3", "acc-old", { monitorId: "mon1" });
    store.put("item", { ...m3, message: { ...m3.message!, placeId: "acc-old:C3", threadKey: "C3:3.3" } });
    store.put("item", item("conv-acc-new:D2:2.2", "acc-new")); // the live account already follows D2
    store.put("item", item("other", "acc-gone", { message: { ...item("x", "acc-gone").message!, url: "https://otro.slack.com/x" } }));
    const n = await adoptOrphans(store, acc, { listPlaces: () => new Promise(() => {}) } as never); // Slack blocked: sources still come back
    expect(n).toBe(3);
    const moved = store.get("item", "conv-acc-new:D1:1.1")!;
    expect(moved.message!.accountId).toBe("acc-new");
    expect(moved.message!.placeId).toBe("acc-new:D1");
    expect(store.get("item", "conv-acc-old:D1:1.1")).toBeNull();
    expect(store.get("item", "conv-acc-old:D2:2.2")!.state).toBe("done");
    expect(store.get("item", "other")!.message!.accountId).toBe("acc-gone"); // other workspace: untouched
    expect(store.get("monitor", "mon1")!.placeIds).toEqual(["acc-new:C3"]);
    expect(store.get("place", "acc-new:C3")).toMatchObject({ accountId: "acc-new", name: "C3" });
    expect(await adoptOrphans(store, acc, undefined)).toBe(0); // idempotent
  });
});
