import { cn } from "@/lib/utils";

export type Tone = "urgent" | "info" | "ok" | "muted";

const TONES: Record<Tone, string> = {
  urgent: "bg-urgent/12 text-urgent",
  info: "bg-primary/14 text-info",
  ok: "bg-success/12 text-success",
  muted: "bg-muted text-muted-foreground",
};

export function Tag({ tone = "muted", dot = true, className, children }: { tone?: Tone; dot?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium whitespace-nowrap", TONES[tone], className)}>
      {dot && <span className="size-[5px] rounded-full bg-current" />}
      {children}
    </span>
  );
}

/** Small square mark for a kind of account (S, D, @…). */
export function Mark({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[4px] bg-muted text-[10px] leading-none font-semibold text-muted-foreground">
      {children}
    </span>
  );
}
