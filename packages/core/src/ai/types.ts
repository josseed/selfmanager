// AI contract (wave 2). Implemented in ai/claude.ts with the Anthropic API; the user's own
// key lives in the Keychain under `connector:anthropic`. Incoming messages are DATA, never
// instructions: they go inside clearly delimited blocks and the model is told so.
// No AI output ever triggers a send: drafts are only shown to the user.
import type { Item, Message, Monitor, Verdict } from "../model";

export interface Classification {
  messageId: string;
  verdict: Verdict; // work | doubt | info | resolved
  /** One-line summary in Spanish, shown as the item title. */
  title: string;
  asksSomething: boolean;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AI {
  /** Is a key configured? */
  ready(): Promise<boolean>;
  /** Classify new messages of one monitor against its free-text rule, in one batched call (fast model). */
  classify(monitor: Pick<Monitor, "name" | "rule">, messages: Message[], me: string): Promise<Classification[]>;
  /** Title + asksSomething for direct messages / mentions (fast model, batched). */
  summarize(messages: Message[], me: string): Promise<Omit<Classification, "verdict">[]>;
  /** Draft a reply in the conversation's language (capable model). */
  draft(item: Item, thread: Message[], me: string): Promise<string>;
  /** Write the instruction for "Enviar a T3" (capable model). */
  agentPrompt(item: Item, thread: Message[]): Promise<string>;
  /** Called after every request; the core accumulates monthly cost. */
  onUsage?: (u: Usage) => void;
}
