// Wires detection and the two CLI providers into an AiHost.
import type { AiChoice } from "../contract";
import { createClaudeBackend } from "./claude-code";
import { createCodexBackend } from "./codex";
import type { Runner } from "./cli";
import { createDetector, type Detector } from "./detect";
import { createAI } from "./shared";
import type { AI, AiHost } from "./types";

export function createAiHost(o: { runner?: Runner; detector?: Detector; home?: string } = {}): AiHost {
  const detector = o.detector ?? createDetector({ home: o.home, runner: o.runner });
  const providers = (force?: boolean) => detector.providers(force);
  return {
    providers,
    forChoice(choice: AiChoice): AI {
      const ready = async () => {
        const p = (await providers()).find((x) => x.provider === choice.provider);
        return Boolean(p?.installed && p.accounts.some((a) => a.account === choice.account && a.loggedIn));
      };
      const opts = { account: choice.account, runner: o.runner, home: o.home, ready };
      return createAI(choice.provider === "claude" ? createClaudeBackend(opts) : createCodexBackend(opts));
    },
  };
}
