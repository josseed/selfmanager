import type { AgentSession } from "../api";

export type StatusFilter = "all" | "waiting" | "working" | "done";

export const STATUS_CHIPS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "waiting", label: "Te preguntan" },
  { id: "working", label: "Trabajando" },
  { id: "done", label: "Terminadas" },
];

/** Status sent to the backend: "all" (which includes failed) means no filter. */
export function statusParam(f: StatusFilter): AgentSession["status"] | undefined {
  return f === "all" ? undefined : f;
}

export const STATUS_LABEL: Record<AgentSession["status"], string> = {
  waiting: "Te pregunta", working: "Trabajando", done: "Terminada", failed: "Falló",
};

export interface Segment { text: string; match: boolean }

/** Lowercase + strip accents, 1:1 per UTF-16 unit so indices map back to the original string. */
function fold(s: string): string {
  let out = "";
  for (const ch of s) {
    const f = ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    out += f.length === ch.length ? f : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }
  return out;
}

export function queryWords(q: string): string[] {
  return fold(q).split(/\s+/).filter(Boolean);
}

/** Splits `text` into segments, marking any occurrence of any query word (case/accent-insensitive). */
export function highlight(text: string, q: string): Segment[] {
  const words = queryWords(q);
  if (!text) return [];
  if (words.length === 0) return [{ text, match: false }];
  const folded = fold(text);
  const mark = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    let from = 0;
    for (;;) {
      const i = folded.indexOf(w, from);
      if (i < 0) break;
      for (let k = i; k < i + w.length && k < mark.length; k++) mark[k] = true;
      from = i + Math.max(1, w.length);
    }
  }
  const out: Segment[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || mark[i] !== mark[start]) {
      out.push({ text: text.slice(start, i), match: mark[start]! });
      start = i;
    }
  }
  return out;
}
