import { describe, expect, test } from "bun:test";
import { createSlackConnector } from "../src/connectors/slack";
import { plainText, resolveSlackText } from "../src/connectors/slack-text";
import type { ConnectorContext } from "../src/connectors/types";
import type { Account, Message } from "../src/model";

const r = {
  user: async (id: string) => ({ U1: "Ana Ruiz", U2: "Beto" })[id] ?? id,
  channel: async (id: string) => ({ C1: "infra" })[id] ?? id,
};

describe("resolveSlackText (fills labels only)", () => {
  const table: [string, string][] = [
    ["<@U1> me confirmas esto pls", "<@U1|Ana Ruiz> me confirmas esto pls"],
    ["hola <@U2|beto>", "hola <@U2|beto>"],
    ["<@UZZZ> ?", "<@UZZZ> ?"],
    ["ve a <#C1|infra> o <#C1> o <#C9>", "ve a <#C1|infra> o <#C1|infra> o <#C9>"],
    ["<!here> <!channel> <!everyone>", "<!here> <!channel> <!everyone>"],
    ["<!subteam^S1|@devs> y <!subteam^S2>", "<!subteam^S1|@devs> y <!subteam^S2|@grupo>"],
    ["<https://a.com/x|docs> y <https://b.com>", "<https://a.com/x|docs> y <https://b.com>"],
    ["<mailto:a@b.com|a@b.com> <mailto:c@d.com>", "<mailto:a@b.com|a@b.com> <mailto:c@d.com>"],
    ["a &lt;b&gt; &amp; c", "a &lt;b&gt; &amp; c"],
    ["*negrita* _it_ ~x~ `code` <@U1> :tada:\n> cita", "*negrita* _it_ ~x~ `code` <@U1|Ana Ruiz> :tada:\n> cita"],
    ["<!date^1700000000^{date}|ayer>", "<!date^1700000000^{date}|ayer>"],
  ];
  for (const [input, out] of table) test(input, async () => expect(await resolveSlackText(input, r)).toBe(out));

  test("names with token characters are sanitized and idempotent", async () => {
    const odd = { user: async () => "A <b> | & C", channel: async () => "x" };
    const once = await resolveSlackText("<@U1>", odd);
    expect(once).toBe("<@U1|A b & C>".replace("&", "&amp;"));
    expect(await resolveSlackText(once, odd)).toBe(once);
  });

  test("resolver failures leave the token unlabeled and never throw", async () => {
    const bad = { user: async () => { throw new Error("x"); }, channel: async () => { throw new Error("x"); } };
    expect(await resolveSlackText("<@U1> <#C1>", bad)).toBe("<@U1> <#C1>");
  });
});

describe("plainText", () => {
  const table: [string, string][] = [
    ["<@U1|Ana Ruiz> me confirmas", "@Ana Ruiz me confirmas"],
    ["<@UZZZ> ?", "@UZZZ ?"],
    ["<#C1|infra> <#C9>", "#infra #C9"],
    ["<!here> <!channel> <!everyone>", "@here @channel @everyone"],
    ["<!subteam^S1|@devs> <!subteam^S2>", "@devs @grupo"],
    ["<https://a.com/x|docs> y <https://b.com>", "docs (https://a.com/x) y https://b.com"],
    ["<mailto:a@b.com|a@b.com> <mailto:c@d.com>", "a@b.com c@d.com"],
    ["a &lt;b&gt; &amp; c", "a <b> & c"],
    ["*negrita* :tada: <!date^1700000000^{date}|ayer>", "*negrita* :tada: ayer"],
  ];
  for (const [input, out] of table) test(input, () => expect(plainText(input)).toBe(out));
});

const account: Account = { id: "acc1", spaceId: "sp1", kind: "slack", name: "Acme", me: "UME" };

function setup(handlers: Record<string, (p: Record<string, string>) => unknown>) {
  const counts: Record<string, number> = {};
  const reqs: { method: string; params: Record<string, string> }[] = [];
  const ctx: ConnectorContext = {
    secrets: { get: async () => "xoxp-1-secret", set: async () => {}, remove: async () => {} },
    fetch: (async (url: string, init: RequestInit) => {
      const method = String(url).replace("https://slack.com/api/", "");
      const params = Object.fromEntries(new URLSearchParams(String(init.body)));
      counts[method] = (counts[method] ?? 0) + 1;
      reqs.push({ method, params });
      const h = handlers[method];
      return new Response(JSON.stringify(h ? h(params) : { ok: false, error: "unknown_method" }), { status: 200 });
    }) as unknown as typeof fetch,
    openUrl: async () => {},
  };
  return { slack: createSlackConnector(ctx), counts, reqs };
}

const base = {
  "auth.test": () => ({ ok: true, url: "https://acme.slack.com/", team_id: "T1", user_id: "UME" }),
  "users.info": (p: Record<string, string>) => ({ ok: true, user: { id: p.user, real_name: `Name ${p.user}`, profile: { display_name: "" } } }),
};
const mk = (ts: string, extra: Record<string, unknown> = {}) => ({ ts, user: "UA", text: `m${ts}`, ...extra });
const msg = (ts: string, threadTs = ts): Message => ({
  id: `acc1:C1:${ts}`, accountId: "acc1", placeId: "acc1:C1", author: "", text: "", at: "", url: "", threadKey: `C1:${threadTs}`,
});

describe("slack text, authors and where", () => {
  test("one users.info per user, author is the human name, mentions resolved", async () => {
    const s = setup({
      ...base,
      "conversations.info": () => ({ ok: true, channel: { id: "C1", name: "infra" } }),
      "conversations.history": () => ({ ok: true, messages: [mk("1700000001.000000", { text: "<@UB> <@UB> hola <#C1>" }), mk("1700000002.000000", { text: "<@UA>" })] }),
    });
    const place = { id: "acc1:C1", accountId: "acc1", name: "infra", kind: "channel" as const };
    const out = await s.slack.fetchNew(account, [place], { value: JSON.stringify({ C1: "1600000000.000000" }) });
    expect(out.messages.map((m) => m.author)).toEqual(["Name UA", "Name UA"]);
    expect(out.messages[0].text).toBe("<@UB|Name UB> <@UB|Name UB> hola <#C1|infra>");
    expect(out.messages[1].text).toBe("<@UA|Name UA>");
    expect(out.messages[0].where).toBe("#infra");
    expect(s.counts["users.info"]).toBe(2); // UA, UB
    expect(s.counts["conversations.info"] ?? 0).toBe(0); // seeded from the place
  });

  test("where: DM, grupo and #canal come from conversations.info (cached)", async () => {
    const s = setup({
      ...base,
      "conversations.info": (p) => ({ ok: true, channel: p.channel === "D1" ? { is_im: true } : p.channel === "G1" ? { is_mpim: true, name: "mpdm-a-b" } : { name: "ops" } }),
      "conversations.list": () => ({ ok: true, channels: [{ id: "D1" }, { id: "G1" }] }),
      "conversations.history": (p) => ({ ok: true, messages: [mk(`${Math.floor(Date.now() / 1000)}.000100`)].map((m) => ({ ...m, channel: p.channel })) }),
      "search.messages": () => ({ ok: false, error: "missing_scope" }),
    });
    const r = await s.slack.directToMe(account, { value: null });
    expect(r.messages.map((m) => m.where).sort()).toEqual(["DM", "grupo"]);
    await s.slack.directToMe(account, { value: null });
    expect(s.counts["conversations.info"]).toBe(2);
  });

  test("conversations.info failure leaves where undefined and does not throw", async () => {
    const s = setup({
      ...base,
      "conversations.history": () => ({ ok: true, messages: [mk(`${Math.floor(Date.now() / 1000)}.000100`, { text: "<#C7>" })] }),
    });
    const r = await s.slack.fetchNew(account, [{ id: "acc1:C7", accountId: "acc1", name: "", kind: "channel" }], { value: null });
    expect(r.messages[0].where).toBeUndefined();
    expect(r.messages[0].text).toBe("<#C7>");
  });

  test("thread of a non-threaded message: window around it, oldest first, inclusive", async () => {
    const s = setup({
      ...base,
      "conversations.replies": () => ({ ok: true, messages: [mk("1700000005.000000")] }),
      "conversations.history": (p) =>
        p.latest
          ? { ok: true, messages: ["5", "4", "3"].map((n) => mk(`170000000${n}.000000`)) }
          : { ok: true, messages: ["9", "8", "7", "6"].map((n) => mk(`170000000${n}.000000`)) },
    });
    const out = await s.slack.thread(account, msg("1700000005.000000"));
    expect(out.map((m) => m.id.slice(-17))).toEqual(["1700000003.000000", "1700000004.000000", "1700000005.000000", "1700000006.000000", "1700000007.000000", "1700000008.000000"]);
    const h = s.reqs.filter((x) => x.method === "conversations.history");
    expect(h[0].params).toMatchObject({ latest: "1700000005.000000", inclusive: "true" });
    expect(h[1].params).toMatchObject({ oldest: "1700000005.000000" });
  });

  test("thread caps at 20 messages and keeps the parent", async () => {
    const msgs = Array.from({ length: 30 }, (_, i) => mk(`17000000${String(10 + i)}.000000`));
    const s = setup({ ...base, "conversations.replies": () => ({ ok: true, messages: msgs }) });
    const out = await s.slack.thread(account, msg("1700000012.000000", "1700000010.000000"));
    expect(out).toHaveLength(20);
    expect(out[0].id.endsWith("1700000010.000000")).toBe(true);
    expect(out[19].id.endsWith("1700000039.000000")).toBe(true);
  });
});

import { toSlackMentions } from "../src/connectors/slack-text";

describe("toSlackMentions", () => {
  const users = [
    { id: "U1", names: ["Atenea"] },
    { id: "U2", names: ["José Pérez", "jose"] },
    { id: "U3", names: ["Ana"] },
    { id: "U4", names: ["Ana María"] },
  ];
  const f = (t: string) => toSlackMentions(t, users);
  test("simple", () => expect(f("@Atenea investiga")).toBe("<@U1> investiga"));
  test("multi-word", () => expect(f("hola @José Pérez, mira")).toBe("hola <@U2>, mira"));
  test("accents", () => expect(f("@jose y @Jose Perez")).toBe("<@U2> y <@U2>"));
  test("case-insensitive", () => expect(f("@ATENEA")).toBe("<@U1>"));
  test("longest wins", () => {
    expect(f("@Ana María ok")).toBe("<@U4> ok");
    expect(f("@Ana ok")).toBe("<@U3> ok");
    expect(f("@Anabel")).toBe("@Anabel");
  });
  test("unknown stays plain", () => expect(f("@Nadie hola")).toBe("@Nadie hola"));
  test("email is not a mention", () => expect(f("a@Atenea.com")).toBe("a@Atenea.com"));
  test("@here only when typed", () => {
    expect(f("@here ojo")).toBe("<!here> ojo");
    expect(f("@channel y @everyone")).toBe("<!channel> y <!everyone>");
    expect(f("here channel")).toBe("here channel");
  });
  test("escapes entities but not tokens", () => expect(f("a & b <c> @Atenea")).toBe("a &amp; b &lt;c&gt; <@U1>"));
  test("code spans are not converted (only escaped)", () => {
    expect(f("`@Atenea <x>` @Atenea")).toBe("`@Atenea &lt;x&gt;` <@U1>");
    expect(f("```\n@Atenea\n```")).toBe("```\n@Atenea\n```");
  });
  test("ambiguous names are not converted", () =>
    expect(toSlackMentions("@Sam", [{ id: "U1", names: ["Sam"] }, { id: "U2", names: ["Sam"] }])).toBe("@Sam"));
});
