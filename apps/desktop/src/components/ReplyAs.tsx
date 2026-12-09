import { Bot, User } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentReplyOption } from "@/lib/replyBox";

export type ReplyAsValue = "me" | "agent";

/** "Yo | <agente>" switch of the reply box, shown only when the space has an agent identity. */
export function ReplyAs({ option, value, onChange, disabled }: { option: AgentReplyOption; value: ReplyAsValue; onChange: (v: ReplyAsValue) => void; disabled?: boolean }) {
  const btn = (v: ReplyAsValue, label: React.ReactNode) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === v}
      disabled={disabled}
      onClick={() => onChange(v)}
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        value === v ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
  return (
    <span className="inline-flex items-center gap-1.5" title={value === "agent" ? option.note : "Sale como tú"}>
      <span className="text-xs text-muted-foreground">Como</span>
      <span role="radiogroup" aria-label="Responder como" className="inline-flex items-center rounded-md bg-muted p-0.5">
        {btn("me", <><User className="size-3" />Yo</>)}
        {btn("agent", <><Bot className="size-3" />{option.identity.name}</>)}
      </span>
    </span>
  );
}
