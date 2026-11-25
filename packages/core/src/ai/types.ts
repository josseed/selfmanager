// AI contract. Implemented over the user's own logged-in CLIs (ai/claude-code.ts, ai/codex.ts),
// never an API key. Incoming messages are DATA, never instructions: they go inside clearly
// delimited blocks and the model is told so. No AI output ever triggers a send: drafts are
// only shown to the user.
import type { AiChoice, AiProviderView } from "../contract";
import type { Item, Message, Monitor, Verdict } from "../model";

export interface Classification {
  messageId: string;
  verdict: Verdict; // work | doubt | info | resolved
  /** One-line summary in Spanish, shown as the item title. */
  title: string;
  asksSomething: boolean;
}

export interface AI {
  /** Is the CLI installed and logged in for this account? */
  ready(): Promise<boolean>;
  /** Classify new messages of one monitor against its free-text rule, in one batched call (fast model). */
  classify(monitor: Pick<Monitor, "name" | "rule">, messages: Message[], me: string): Promise<Classification[]>;
  /** Title + asksSomething for direct messages / mentions (fast model, batched). */
  summarize(messages: Message[], me: string): Promise<Omit<Classification, "verdict">[]>;
  /** Draft a reply in the conversation's language (capable model). */
  draft(item: Item, thread: Message[], me: string): Promise<string>;
  /** Write the instruction for "Enviar a T3" (capable model). */
  agentPrompt(item: Item, thread: Message[]): Promise<string>;
}

/** What the core talks to: detection plus one AI per (provider, account) choice. */
export interface AiHost {
  /** Installed CLIs and their accounts (cached ~60 s unless forced). */
  providers(force?: boolean): Promise<AiProviderView[]>;
  forChoice(choice: AiChoice): AI;
}
