import { emojiFor } from "./emoji";

/** Pure Slack mrkdwn tokenizer (no React). Input: Slack text with tokens (<@U|name>, <url|label>) and HTML entities still encoded. */

export type Inline =
  | { t: "text"; v: string }
  | { t: "bold" | "italic" | "strike"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "user"; label: string }
  | { t: "group"; label: string }
  | { t: "broadcast"; name: string }
  | { t: "channel"; label: string }
  | { t: "link"; url: string; label: string }
  | { t: "emoji"; char: string }
  | { t: "emojiUnknown"; name: string };

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "blank" }
  | { t: "code"; v: string }
  | { t: "quote"; lines: Inline[][] }
  | { t: "list"; marker: string; indent: number; c: Inline[] };

export function decodeEntities(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** URL shortened to host + path, max ~40 chars. */
export function shortUrl(url: string, max = 40): string {
  const s = url.replace(/^(https?:\/\/|mailto:)/, "").replace(/^www\./, "").replace(/\/$/, "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const MARKERS: Record<string, "bold" | "italic" | "strike"> = { "*": "bold", _: "italic", "~": "strike" };
const URL_RE = /^https?:\/\/[^\s<>]+/;

function parseToken(body: string): Inline | null {
  // body = text between < and >
  const bar = body.indexOf("|");
  const target = bar < 0 ? body : body.slice(0, bar);
  const label = bar < 0 ? "" : decodeEntities(body.slice(bar + 1));
  if (target.startsWith("@")) {
    const id = target.slice(1);
    return { t: "user", label: label.replace(/^@/, "") || (/^[UW][A-Z0-9]+$/.test(id) ? "usuario" : decodeEntities(id)) };
  }
  if (target.startsWith("#")) return { t: "channel", label: label.replace(/^#/, "") || "canal" };
  if (target.startsWith("!")) {
    const m = target.slice(1);
    if (m === "here" || m === "channel" || m === "everyone") return { t: "broadcast", name: m };
    if (m.startsWith("subteam^")) return { t: "group", label: label ? label.replace(/^@/, "") : "grupo" };
    return { t: "text", v: label || m.split("^")[0] };
  }
  if (/^(https?:\/\/|mailto:)/.test(target)) {
    const url = decodeEntities(target);
    return { t: "link", url, label: label || shortUrl(url) };
  }
  return null;
}

/** Finds the closing marker for an opener at `i`, skipping code spans and <tokens>. Returns index or -1. */
function findClose(s: string, i: number): number {
  const mk = s[i];
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === "\n") return -1;
    if (c === "`") { const e = s.indexOf("`", j + 1); if (e < 0) return -1; j = e; continue; }
    if (c === "<") { const e = s.indexOf(">", j + 1); if (e > 0 && !s.slice(j, e).includes("\n")) { j = e; } continue; }
    if (c === mk && j > i + 1 && !isSpace(s[j - 1]) && !isWord(s[j + 1])) return j;
  }
  return -1;
}

/** Tokenizes a single line (or any text without block structure). */
export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => { if (buf) { out.push({ t: "text", v: decodeEntities(buf) }); buf = ""; } };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = s[i - 1];
    if (c === "<") {
      const e = s.indexOf(">", i + 1);
      if (e > 0) {
        const body = s.slice(i + 1, e);
        const tok = body.includes("\n") || body.includes("<") ? null : parseToken(body);
        if (tok) { flush(); out.push(tok); i = e + 1; continue; }
      }
    } else if (c === "`") {
      const e = s.indexOf("`", i + 1);
      if (e > i + 1) { flush(); out.push({ t: "code", v: decodeEntities(stripTokens(s.slice(i + 1, e))) }); i = e + 1; continue; }
    } else if (c in MARKERS && !isWord(prev) && !isSpace(s[i + 1]) && s[i + 1] !== c) {
      const e = findClose(s, i);
      if (e > 0) { flush(); out.push({ t: MARKERS[c], c: parseInline(s.slice(i + 1, e)) }); i = e + 1; continue; }
    } else if (c === ":" ) {
      const m = /^:([\p{L}\p{N}_+\-']+)(?:::skin-tone-([2-6]))?:/u.exec(s.slice(i, i + 80));
      if (m && !/^\d+$/.test(m[1]) && !isWord(prev)) {
        const ch = emojiFor(m[1], m[2]);
        flush();
        out.push(ch ? { t: "emoji", char: ch } : { t: "emojiUnknown", name: m[1] });
        i += m[0].length;
        continue;
      }
    } else if ((c === "h" || c === "H") && !isWord(prev)) {
      const m = URL_RE.exec(s.slice(i));
      if (m) {
        let url = m[0];
        const tail = /[.,;:!?)\]'"*_~]+$/.exec(url);
        if (tail) url = url.slice(0, -tail[0].length);
        if (url.length > 8) {
          flush();
          const u = decodeEntities(url);
          out.push({ t: "link", url: u, label: shortUrl(u) });
          i += url.length;
          continue;
        }
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Replaces Slack tokens by their visible text (used inside code, where nothing is formatted). */
function stripTokens(s: string): string {
  return s.replace(/<([^<>\n]+)>/g, (m, body: string) => {
    const t = parseToken(body);
    return t ? inlineToPlain([t]) : m;
  });
}

const LIST_RE = /^(\s*)(•|◦|▪|-|\d+\.)[ \t]+(.*)$/;
const QUOTE_RE = /^\s*(?:&gt;|>)[ \t]?(.*)$/;

/** Splits text into blocks: code fences, quotes, list lines, paragraphs, blank lines. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const parts = text.replace(/\r\n?/g, "\n").split(/```/);
  // An odd number of fences leaves an unclosed one: merge its tail back into normal text.
  if (parts.length % 2 === 0) parts.splice(-2, 2, parts[parts.length - 2] + "```" + parts[parts.length - 1]);
  const pushText = (chunk: string) => {
    const lines = chunk.split("\n");
    for (const line of lines) {
      const q = QUOTE_RE.exec(line);
      const l = LIST_RE.exec(line);
      if (q) {
        const last = blocks[blocks.length - 1];
        const inl = parseInline(q[1]);
        if (last?.t === "quote") last.lines.push(inl);
        else blocks.push({ t: "quote", lines: [inl] });
      } else if (l) {
        const ordered = /\d/.test(l[2]);
        blocks.push({ t: "list", marker: ordered ? l[2] : l[2] === "-" ? "•" : l[2], indent: Math.min(3, Math.floor(l[1].replace(/\t/g, "  ").length / 2)), c: parseInline(l[3]) });
      } else if (line.trim() === "") blocks.push({ t: "blank" });
      else blocks.push({ t: "p", c: parseInline(line) });
    }
  };
  parts.forEach((part, idx) => {
    if (idx % 2 === 1) {
      blocks.push({ t: "code", v: decodeEntities(stripTokens(part.replace(/^\n/, "").replace(/\n$/, ""))) });
    } else {
      let chunk = part;
      if (idx > 0 && idx % 2 === 0) chunk = chunk.replace(/^\n/, ""); // newline right after a code block
      if (idx < parts.length - 1 && idx % 2 === 0) chunk = chunk.replace(/\n$/, ""); // newline right before a code block
      pushText(chunk);
    }
  });
  // trim leading/trailing blank blocks and collapse runs of blanks
  const res: Block[] = [];
  for (const b of blocks) {
    if (b.t === "blank" && (res.length === 0 || res[res.length - 1].t === "blank")) continue;
    res.push(b);
  }
  while (res.length && res[res.length - 1].t === "blank") res.pop();
  return res;
}

export function inlineToPlain(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case "text": return n.v;
        case "bold": case "italic": case "strike": return inlineToPlain(n.c);
        case "code": return n.v;
        case "user": return "@" + n.label;
        case "group": return "@" + n.label;
        case "broadcast": return "@" + n.name;
        case "channel": return "#" + n.label;
        case "link": return n.label;
        case "emoji": return n.char;
        case "emojiUnknown": return `:${n.name}:`;
      }
    })
    .join("");
}

/** Single-line plain version for list rows: mentions as @Name, links as label, emoji as unicode, no formatting. */
export function toPlainText(text: string): string {
  return parseBlocks(text)
    .map((b) => {
      switch (b.t) {
        case "p": return inlineToPlain(b.c);
        case "code": return b.v;
        case "quote": return b.lines.map(inlineToPlain).join(" ");
        case "list": return `${b.marker} ${inlineToPlain(b.c)}`;
        case "blank": return "";
      }
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
