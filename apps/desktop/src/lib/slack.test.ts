import { describe, expect, test } from "bun:test";
import { parseBlocks, parseInline, toPlainText } from "./slack";

describe("parseInline", () => {
  test("mentions, channels, broadcast, groups", () => {
    expect(parseInline("<@U1|Ana Pérez> <#C1|dev> <!here> <!subteam^S1|@devs> <@U2>")).toEqual([
      { t: "user", label: "Ana Pérez" }, { t: "text", v: " " },
      { t: "channel", label: "dev" }, { t: "text", v: " " },
      { t: "broadcast", name: "here" }, { t: "text", v: " " },
      { t: "group", label: "devs" }, { t: "text", v: " " },
      { t: "user", label: "usuario" },
    ]);
  });
  test("links with and without label, entities", () => {
    expect(parseInline("<https://a.com/x|mira> y <https://b.com/p?a=1&amp;b=2>")).toEqual([
      { t: "link", url: "https://a.com/x", label: "mira" }, { t: "text", v: " y " },
      { t: "link", url: "https://b.com/p?a=1&b=2", label: "b.com/p?a=1&b=2" },
    ]);
  });
  test("bare url is not italicized and trailing punctuation is trimmed", () => {
    const r = parseInline("ver https://x.com/a_b_c.");
    expect(r[1]).toEqual({ t: "link", url: "https://x.com/a_b_c", label: "x.com/a_b_c" });
    expect(r[2]).toEqual({ t: "text", v: "." });
  });
  test("snake_case is not italic; word-boundary italic is", () => {
    expect(parseInline("snake_case_words")).toEqual([{ t: "text", v: "snake_case_words" }]);
    expect(parseInline("a _hola_ b")[1]).toEqual({ t: "italic", c: [{ t: "text", v: "hola" }] });
    expect(parseInline("2 * 3 * 4")).toEqual([{ t: "text", v: "2 * 3 * 4" }]);
  });
  test("bold with token inside, strike", () => {
    expect(parseInline("*hola <@U1|Ana>* ~x~")).toEqual([
      { t: "bold", c: [{ t: "text", v: "hola " }, { t: "user", label: "Ana" }] },
      { t: "text", v: " " },
      { t: "strike", c: [{ t: "text", v: "x" }] },
    ]);
  });
  test("no formatting inside code", () => {
    expect(parseInline("`*a* _b_ &lt;x&gt;`")).toEqual([{ t: "code", v: "*a* _b_ <x>" }]);
  });
  test("emoji, skin tone, unknown", () => {
    expect(parseInline(":rocket:")).toEqual([{ t: "emoji", char: "🚀" }]);
    expect(parseInline(":+1::skin-tone-2:")).toEqual([{ t: "emoji", char: "👍🏻" }]);
    expect(parseInline(":party_parrot:")).toEqual([{ t: "emojiUnknown", name: "party_parrot" }]);
    expect(parseInline("10:30:45")).toEqual([{ t: "text", v: "10:30:45" }]);
  });
  test("decodes entities", () => {
    expect(parseInline("a &lt; b &amp;&amp; c &gt; d")).toEqual([{ t: "text", v: "a < b && c > d" }]);
  });
  test("flattened legacy text stays plain", () => {
    expect(toPlainText("@Ana mira label (https://x.com/y)")).toBe("@Ana mira label (x.com/y)");
  });
});

describe("parseBlocks", () => {
  test("code block, quote, lists, blanks", () => {
    const b = parseBlocks("hola\n\n&gt; cita\n&gt; dos\n• uno\n  - dos\n1. tres\n```\ncode *x*\n```\nfin");
    expect(b.map((x) => x.t)).toEqual(["p", "blank", "quote", "list", "list", "list", "code", "p"]);
    expect((b[2] as { lines: unknown[] }).lines.length).toBe(2);
    expect(b[6]).toEqual({ t: "code", v: "code *x*" });
    expect((b[4] as { indent: number }).indent).toBe(1);
  });
  test("unclosed fence is text", () => {
    expect(parseBlocks("a ``` b").map((x) => x.t)).toEqual(["p"]);
  });
});

describe("toPlainText", () => {
  test("single line", () => {
    expect(toPlainText("*Hola* <@U1|Ana>\n&gt; cita :tada:\n<https://a.com|doc>")).toBe("Hola @Ana cita 🎉 doc");
  });
});
