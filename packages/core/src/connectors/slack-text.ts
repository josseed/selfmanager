// Slack mrkdwn kept as-is for storage (see Message.text in model.ts): resolution only fills the
// labels of <...> tokens. plainText() flattens that format to readable text for the AI and list rows.
// Resolvers never throw: on failure the token stays unlabeled.
export interface TextResolvers {
  user(id: string): Promise<string>;
  channel(id: string): Promise<string>;
}

/** Tiny bounded cache: when full, the oldest entry goes. */
export class BoundedMap<V> {
  private m = new Map<string, V>();
  constructor(private cap = 2000) {}
  get(k: string) {
    return this.m.get(k);
  }
  set(k: string, v: V) {
    if (this.m.size >= this.cap && !this.m.has(k)) this.m.delete(this.m.keys().next().value as string);
    this.m.set(k, v);
  }
}

const TOKEN = /<([^<>\n]+)>/g;

/** Label from a resolver: no token characters, entity-encoded like the rest of the text. */
const safeLabel = (s: string) => s.replace(/[<>|\s]+/g, " ").trim().replace(/&/g, "&amp;");

async function token(inner: string, r: TextResolvers): Promise<string> {
  const bar = inner.indexOf("|");
  const head = bar < 0 ? inner : inner.slice(0, bar);
  if (bar >= 0) return `<${inner}>`; // already labeled (or a link/special): nothing to fill
  try {
    if (head.startsWith("@") || head.startsWith("#")) {
      const id = head.slice(1);
      const name = safeLabel(await (head[0] === "@" ? r.user(id) : r.channel(id))).replace(/^[@#]/, "");
      return name && name !== id ? `<${head}|${name}>` : `<${head}>`;
    }
    if (head.startsWith("!subteam^")) return `<${head}|@grupo>`;
  } catch {
    /* fall through to the raw token */
  }
  return `<${inner}>`;
}

/** Fills the missing labels of user/channel/group tokens. Everything else is left untouched. */
export async function resolveSlackText(text: string, r: TextResolvers): Promise<string> {
  if (!text) return "";
  const parts: string[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(last, m.index), await token(m[1], r));
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return parts.join("");
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Stored Slack text -> readable plain text: @Name, #canal, "label (url)", decoded entities. */
export function plainText(text: string): string {
  if (!text) return "";
  const flat = text.replace(TOKEN, (_, inner: string) => {
    const bar = inner.indexOf("|");
    const head = bar < 0 ? inner : inner.slice(0, bar);
    const label = bar < 0 ? "" : inner.slice(bar + 1);
    if (head.startsWith("@")) return `@${(label || head.slice(1)).replace(/^@/, "")}`;
    if (head.startsWith("#")) return `#${(label || head.slice(1)).replace(/^#/, "")}`;
    if (head.startsWith("!")) {
      const cmd = head.slice(1);
      if (cmd.startsWith("subteam^")) return `@${(label || "grupo").replace(/^@/, "")}`;
      if (cmd === "here" || cmd === "channel" || cmd === "everyone") return `@${cmd}`;
      return label || cmd.split("^")[0];
    }
    if (head.startsWith("mailto:")) return label || head.slice(7);
    if (/^[a-z][a-z0-9+.-]*:/i.test(head)) return label && label !== head ? `${label} (${head})` : head;
    return `<${inner}>`;
  });
  return decode(flat);
}
