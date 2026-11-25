// Slack mrkdwn → readable plain text. *bold*, _italic_ and `code` markers are kept (the UI renders
// them); only the <…> tokens and HTML entities are converted. Resolvers never throw: on failure
// they return the raw id.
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

async function token(inner: string, r: TextResolvers): Promise<string> {
  const bar = inner.indexOf("|");
  const head = bar < 0 ? inner : inner.slice(0, bar);
  const label = bar < 0 ? "" : inner.slice(bar + 1);
  try {
    if (head.startsWith("@")) {
      if (label) return `@${label.replace(/^@/, "")}`;
      const name = await r.user(head.slice(1));
      return `@${name.replace(/^@/, "")}`;
    }
    if (head.startsWith("#")) {
      if (label) return `#${label.replace(/^#/, "")}`;
      const name = await r.channel(head.slice(1));
      return `#${name.replace(/^#/, "")}`;
    }
    if (head.startsWith("!")) {
      const cmd = head.slice(1);
      if (cmd.startsWith("subteam^")) return label ? `@${label.replace(/^@/, "")}` : "@grupo";
      if (cmd === "here" || cmd === "channel" || cmd === "everyone") return `@${cmd}`;
      return label || cmd.split("^")[0]; // <!date^…|fallback>, <!foo|bar>
    }
    if (head.startsWith("mailto:")) return label || head.slice(7);
    if (/^[a-z][a-z0-9+.-]*:/i.test(head)) return label && label !== head ? `${label} (${head})` : head;
  } catch {
    /* fall through to the raw token */
  }
  return `<${inner}>`;
}

export async function resolveSlackText(text: string, r: TextResolvers): Promise<string> {
  if (!text) return "";
  const parts: string[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(last, m.index), await token(m[1], r));
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return parts.join("").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
