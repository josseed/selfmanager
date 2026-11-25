import { Fragment, type ReactNode } from "react";
import { openExternal } from "@/lib/open";

/** Cleans leftover Slack markup (items stored before the core resolved mentions). */
export function prettifySlack(s: string): string {
  return s
    .replace(/<@[UW][A-Z0-9]+(?:\|([^>]*))?>/g, (_m, name: string | undefined) => (name ? `@${name}` : "@usuario"))
    .replace(/<#C[A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<#C[A-Z0-9]+>/g, "#canal")
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<((?:https?:\/\/|mailto:)[^|>\s]+)\|([^>]+)>/g, "$2")
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const INLINE = /`([^`\n]+)`|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])|(https?:\/\/[^\s<>]+)/g;

function Link({ url }: { url: string }) {
  const m = url.match(/[.,;:!?)\]]+$/);
  const clean = m ? url.slice(0, -m[0].length) : url;
  const tail = m ? m[0] : "";
  return (
    <>
      <a
        href={clean}
        onClick={(e) => { e.preventDefault(); void openExternal(clean); }}
        className="break-all text-info hover:underline"
      >{clean}</a>
      {tail}
    </>
  );
}

function inline(text: string, depth = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const k = `${depth}-${i++}`;
    if (m[1] !== undefined) out.push(<code key={k} className="rounded bg-muted px-1 py-px font-mono text-[0.9em]">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k} className="font-semibold">{depth < 2 ? inline(m[2], depth + 1) : m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{depth < 2 ? inline(m[3], depth + 1) : m[3]}</em>);
    else if (m[4].startsWith("https://")) out.push(<Link key={k} url={m[4]} />);
    else out.push(m[4]); // http:// is shown as plain text (only https opens)
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Renders Slack-style text (*bold*, _italic_, `code`, ```blocks```, links) as React nodes, keeping line breaks. */
export function MessageText({ text, className }: { text: string; className?: string }) {
  const parts = prettifySlack(text).split(/```/);
  return (
    <div className={className} style={{ overflowWrap: "anywhere" }}>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <pre key={idx} className="my-1 overflow-x-auto rounded bg-muted px-2 py-1.5 font-mono text-[0.9em] whitespace-pre-wrap">{part.replace(/^\n|\n$/g, "")}</pre>
        ) : (
          <Fragment key={idx}><span className="whitespace-pre-wrap">{inline(idx > 0 ? part.replace(/^\n/, "") : part)}</span></Fragment>
        ),
      )}
    </div>
  );
}
