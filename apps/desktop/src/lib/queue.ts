import type { QueueEntry } from "@/api";

export function tomorrowAt9(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

/** Everything the Ahora screen, the keyboard shortcuts and the palette share about the queue. */
export type AhoraTab = "pendientes" | "esperando" | "pospuestas" | "resueltas";

export interface QueueCtl {
  tab: AhoraTab;
  setTab: (t: AhoraTab) => void;
  hero: QueueEntry | undefined;
  rest: { q: QueueEntry; n: number }[];
  cursorId: string | null;
  snoozeOpen: boolean;
  setSnoozeOpen: (v: boolean) => void;
  select: (id: string) => void;
  done: () => void;
  snooze: (until: string) => void;
  /** "Seguir esperando" / "Ya no espero" on the hero. */
  followUp: (action: "keepWaiting" | "stopWaiting") => void;
}
