import type { Item, ThreadRes } from "@/api";
import { toPlainText } from "@/lib/slack";

const MAX_CHARS = 12000;

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

export function simplePrompt(item: Item): string {
  return [item.title, item.excerpt].filter(Boolean).join("\n\n");
}

/** Title + conversation (oldest first, minus `excluded` ids) + link; drops the oldest messages beyond ~12k chars. */
export function threadPrompt(item: Item, thread: ThreadRes, excluded: ReadonlySet<string> = new Set()): string {
  const entries = thread.messages.filter((m) => !excluded.has(m.id)).map((m) => {
    const mark = m.id === thread.focusId ? " (este mensaje)" : "";
    const imgs = (m.files ?? []).map((f) => `[imagen: ${f.name}]`).join(" ");
    const lines = [toPlainText(m.text), imgs].filter((x) => x.trim()).join("\n").split("\n");
    return `— ${m.author} · ${fmtDate(m.at)}${mark}: ${lines.join("\n  ")}`;
  });
  const url = item.message?.url || item.url;
  const head = `${item.title}\n\nConversación (${item.source}):\n`;
  const tail = url ? `\n\nEnlace: ${url}` : "";
  let skip = 0;
  const size = () => head.length + tail.length + entries.slice(skip).join("\n").length + 60;
  while (skip < entries.length - 1 && size() > MAX_CHARS) skip++;
  const omitted = skip > 0 ? `… (${skip} mensajes anteriores omitidos)\n` : "";
  return head + omitted + entries.slice(skip).join("\n") + tail;
}

/** Instruction (trimmed) + "---" + attachment. With no instruction the attachment alone is sent (it already starts with the title). */
export function composePrompt(instruction: string, attachment: string): string {
  const ins = instruction.trim();
  const att = attachment.trim();
  if (!att) return ins;
  return ins ? `${ins}\n\n---\n${att}` : att;
}
