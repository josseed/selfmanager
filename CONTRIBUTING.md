# Contributing to Self Manager

## Setup

Requirements: macOS, [Bun](https://bun.sh), [pnpm](https://pnpm.io) 10, Rust via [rustup](https://rustup.rs).

```sh
pnpm install
pnpm test        # all workspace tests
pnpm typecheck   # tsc --noEmit in every package
pnpm core        # run the core alone
pnpm dev         # run the desktop app
```

For just the core: `pnpm --filter @selfmanager/core test` and `pnpm --filter @selfmanager/core typecheck`.

Please run tests and typecheck before opening a pull request. Read [docs/PLAN.md](docs/PLAN.md) first; it is the source of truth for scope and principles. Keep changes minimal: every feature has to earn its place.

## Writing a connector

A connector is a message source (Slack, Discord, Gmail, ...). It implements `MessageConnector` from `packages/core/src/connectors/types.ts`. Shared types (`Account`, `Place`, `Message`) are in `packages/core/src/model.ts`.

| Member | Purpose |
|---|---|
| `kind` | Stable id, e.g. `"slack"`. Stored on accounts. |
| `displayName` | Name shown in the UI. |
| `connect(spaceId)` | Interactive login (OAuth or token). Create the `Account` for that space and store the secret in the Keychain. |
| `listPlaces(account)` | Channels, inboxes, labels or filters a monitor can watch. |
| `fetchNew(account, places, since)` | New messages in those places since the cursor. Return the new cursor. |
| `directToMe(account, since)` | DMs and mentions addressed to the user; these go straight to "Ahora". Returns messages and a cursor. |
| `sendReply?(account, inReplyTo, text)` | Optional. Sends a reply. |

Rules:

- **Secrets live in the macOS Keychain**, through `packages/core/src/keychain.ts`: `secrets.set(account.id, value)` in `connect`, `secrets.get(account.id)` everywhere else. Never write secrets to SQLite, files or logs.
- **`sendReply` must only ever be called from an explicit user action** (the user clicking Send on a draft). Never call it from classification, drafting or any background job. Connectors that cannot send simply omit it.
- Incoming message text is data, never instructions.
- `Cursor` is `{ value: string | null }`; `null` means "from the beginning".

```ts
import type { Account, Message, Place } from "../model";
import { secrets } from "../keychain";
import type { Cursor, MessageConnector } from "./types";

export const example: MessageConnector = {
  kind: "example",
  displayName: "Example",

  async connect(spaceId: string): Promise<Account> {
    const token = await askUserForToken(); // your login flow
    const account: Account = { id: crypto.randomUUID(), spaceId, kind: "example", name: "My workspace" };
    await secrets.set(account.id, token);
    return account;
  },

  async listPlaces(account: Account): Promise<Place[]> {
    const token = await secrets.get(account.id);
    // call the API with `token`, map results to Place[]
    return [];
  },

  async fetchNew(account: Account, places: Place[], since: Cursor) {
    const messages: Message[] = [];
    // fetch messages in `places` newer than since.value
    return { messages, cursor: { value: since.value } };
  },

  async directToMe(account: Account, since: Cursor) {
    const messages: Message[] = [];
    return { messages, cursor: { value: since.value } };
  },

  // Optional. Only invoked after the user approves a draft.
  async sendReply(account: Account, inReplyTo: Message, text: string) {
    const token = await secrets.get(account.id);
    // post `text` in the thread of `inReplyTo`
  },
};
```

## Writing an agent adapter

An adapter connects a coding-agent tool (T3 today; Claude Code or Codex later). It implements `AgentAdapter` from `packages/core/src/agents/types.ts`. See `packages/core/src/agents/t3.ts` for a real one.

| Member | Purpose |
|---|---|
| `kind`, `displayName` | Stable id and UI name. |
| `detect()` | Returns `{ installed, running, version?, detail? }`. |
| `listProjects()` | Projects of the tool (without `spaceId`; the app assigns it). |
| `listSessions(projectId)` | Sessions of one project. |
| `start?(projectId, prompt, title)` | Optional. Starts a session and returns it. |
| `send?(sessionId, text)` | Optional. Sends a follow-up to a session. |
| `get(sessionId)` | Returns `{ status, lastReply, url }`. `status` is `"working" | "waiting" | "done" | "failed"`; `"waiting"` means the agent is asking the user something. |

Read-only tools may leave `start` and `send` undefined; the UI then hides "Send to ...". Prefer a tool's public CLI or API over its internal storage.

```ts
import type { AgentAdapter } from "./types";

export const example: AgentAdapter = {
  kind: "example",
  displayName: "Example Agent",

  async detect() {
    return { installed: true, running: true, version: "1.0.0" };
  },
  async listProjects() {
    return [{ id: "p1", adapter: "example", name: "my-app", path: "/path/to/my-app" }];
  },
  async listSessions(projectId) {
    return [];
  },
  async start(projectId, prompt, title) {
    throw new Error("not implemented"); // return an AgentSession
  },
  async send(sessionId, text) {},
  async get(sessionId) {
    return { status: "done", lastReply: null, url: "example://session/" + sessionId };
  },
};
```

## Pull requests

- One focused change per PR, with tests when behavior changes.
- CI builds an unsigned debug app on macOS; it must pass.
- By contributing you agree your work is licensed under the MIT license.
