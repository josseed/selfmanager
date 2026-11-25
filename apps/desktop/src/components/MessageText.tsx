import type { ReactNode } from "react";
import { openExternal } from "@/lib/open";
import { parseBlocks, type Inline } from "@/lib/slack";

export { toPlainText } from "@/lib/slack";

const PILL = "rounded-[4px] px-[3px] py-px font-medium";

function renderInline(nodes: Inline[], keyPrefix = ""): ReactNode[] {
  return nodes.map((n, i) => {
    const key = `${keyPrefix}${i}`;
    switch (n.t) {
      case "text": return n.v;
      case "bold": return <strong key={key} className="font-semibold">{renderInline(n.c, key + ".")}</strong>;
      case "italic": return <em key={key}>{renderInline(n.c, key + ".")}</em>;
      case "strike": return <s key={key} className="text-foreground/70">{renderInline(n.c, key + ".")}</s>;
      case "code":
        return <code key={key} className="rounded border bg-muted px-1 py-px font-mono text-[0.85em] text-inline-code">{n.v}</code>;
      case "user":
      case "group":
        return <span key={key} className={`${PILL} bg-mention-bg text-mention`}>@{n.label}</span>;
      case "broadcast":
        return <span key={key} className={`${PILL} bg-broadcast-bg text-broadcast`}>@{n.name}</span>;
      case "channel":
        return <span key={key} className="text-link">#{n.label}</span>;
      case "link": {
        if (!n.url.startsWith("https://")) return <span key={key} className="text-link">{n.label}</span>; // only https opens (Tauri scope)
        return (
          <a
            key={key}
            href={n.url}
            title={n.url}
            onClick={(e) => { e.preventDefault(); void openExternal(n.url); }}
            className="text-link hover:underline"
          >{n.label}</a>
        );
      }
      case "emoji": return <span key={key} role="img">{n.char}</span>;
      case "emojiUnknown": return <span key={key} className="text-muted-foreground">:{n.name}:</span>;
    }
  });
}

/** Renders Slack mrkdwn (see lib/slack.ts) as React nodes, Slack-style. */
export function MessageText({ text, className }: { text: string; className?: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className={className} style={{ overflowWrap: "anywhere" }}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "blank": return <div key={i} className="h-2" />;
          case "p": return <div key={i} className="whitespace-pre-wrap">{renderInline(b.c)}</div>;
          case "code":
            return (
              <pre key={i} className="my-1 overflow-x-auto rounded-md border bg-muted px-2.5 py-1.5 font-mono text-[0.85em] leading-snug whitespace-pre">{b.v}</pre>
            );
          case "quote":
            return (
              <blockquote key={i} className="my-0.5 border-l-[3px] border-foreground/20 pl-3">
                {b.lines.map((l, j) => <div key={j} className="whitespace-pre-wrap">{renderInline(l)}</div>)}
              </blockquote>
            );
          case "list":
            return (
              <div key={i} className="flex gap-1.5" style={{ paddingLeft: `${0.5 + b.indent * 1.25}rem` }}>
                <span className="shrink-0 text-muted-foreground tabular-nums">{b.marker}</span>
                <span className="min-w-0 whitespace-pre-wrap">{renderInline(b.c)}</span>
              </div>
            );
        }
      })}
    </div>
  );
}
