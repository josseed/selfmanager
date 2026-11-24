import type { AgentSession } from "@/api";
import { cn } from "@/lib/utils";

/** Linear-style status glyphs for agent sessions. */
export function StatusIcon({ status, className }: { status: AgentSession["status"]; className?: string }) {
  const cls = cn("size-3.5 shrink-0", className);
  switch (status) {
    case "waiting":
      return (
        <svg viewBox="0 0 14 14" className={cn(cls, "text-urgent")} aria-hidden>
          <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="7" cy="7" r="2" fill="currentColor" />
        </svg>
      );
    case "working":
      return (
        <svg viewBox="0 0 14 14" className={cn(cls, "text-info")} aria-hidden>
          <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill="currentColor" />
        </svg>
      );
    case "done":
      return (
        <svg viewBox="0 0 14 14" className={cn(cls, "text-success")} aria-hidden>
          <circle cx="7" cy="7" r="6.25" fill="currentColor" />
          <path d="M4.3 7.2 6.2 9 9.7 5.2" fill="none" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 14 14" className={cn(cls, "text-muted-foreground")} aria-hidden>
          <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.2 5.2 8.8 8.8M8.8 5.2 5.2 8.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
  }
}
