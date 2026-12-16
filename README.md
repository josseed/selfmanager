# Self Manager

A local-first macOS app that gathers everything asking for your attention (Slack, Discord, Gmail, coding agents) into one queue and tells you what to handle now.

## What it does

- **Ahora (Now)**: a single queue of what is waiting on you, with a draft reply, "Send to T3", "Snooze" and "Done".
- **Monitors**: topics you watch across Slack, Discord and Gmail. Each has several sources and a free-text rule; Your configured AI classifies new messages against it.
- **Coding agents**: send a topic to a coding agent such as T3 and get its reply back on the same item.
- **Separate spaces**: Work and Personal never mix. Only the active space shows items and notifies you.

## Principles

- **Local-first.** Data lives on your Mac. No central server, no telemetry.
- **Review by default.** Automatic replies require opt-in per T3 task or monitor. They use the default identity in the original conversation. An uncertain delivery stays for review and is never retried automatically.
- **Local AI clients.** Connect an existing Claude Code or Codex account in Settings.
- **Extensible.** Every service is a connector with a small, common interface, written in TypeScript.

## T3 callbacks

Enable “Recibir avances y seguimientos desde T3” on a task or monitor. Self Manager supplies a local curl command with a private configuration for this turn. Pipe JSON to that command. It posts to `/t3/result/<turn-id>` with a credential scoped to that turn. Never copy the config into the conversation.

- Send private updates during work with `{"progress":"Checking the result"}`.
- Submit one final result before the turn ends, for example `{"status":"Waiting for review","draft":"Your request is in review.","followUpMinutes":30}`. Only `draft` can reach the original conversation. Automatic delivery requires separate opt-in. Without a draft, only the private status is recorded.
- Omit `followUpMinutes` to finish. A delay of 5–10080 minutes resumes the same session once while the app is running or after restart. Each turn can request another check, up to 100 per task. Removing the session cancels future checks. An unchanged retry of the final result is safe during the same turn.
- The project skill owns external tools, checks and permissions. Self Manager never executes commands from callback payloads. A missing result leaves the task for review.

## Installation

Build from source with the commands below. For an existing T3 conversation, choose **Activar seguimiento** in the T3 panel or select several conversations in **Monitores**. Self Manager resumes the existing sessions and keeps unsent drafts.

See the [project plan](docs/PLAN.md) and [release guide](docs/RELEASE.md) for development and distribution details.

## Requirements

- macOS
- [Bun](https://bun.sh)
- [pnpm](https://pnpm.io) 10
- Rust via [rustup](https://rustup.rs)

## Development

```sh
git clone https://github.com/josseed/selfmanager.git
cd selfmanager
pnpm install
pnpm test        # run all tests
pnpm typecheck   # typecheck all packages
pnpm core        # run the core alone (watch mode)
pnpm dev         # run the Tauri desktop app
pnpm build       # build the app
```

## Project layout

```
packages/core            TypeScript core: spaces, queue, monitors, AI, SQLite, connectors, agent adapters
apps/desktop             React + Vite UI
apps/desktop/src-tauri   Thin Rust/Tauri shell (window, Dock badge, notifications, Keychain)
docs                     Plan and connector docs
```

The core runs as a Tauri sidecar, so connectors can be written without knowing Rust.

## Privacy

- Self Manager stores its local database on your Mac. Connector credentials use the macOS Keychain.
- Connected services, AI providers and T3 may receive conversation content and selected attachments as part of your workflows.
- T3 callbacks use a per-turn credential in a local file. Keep your app data directory private.

## Slack setup

Slack uses a user token from an app you create yourself, with no Slack approval needed (unless your workspace requires admin approval). Create it from [docs/connectors/slack-app-manifest.json](docs/connectors/slack-app-manifest.json). The `chat:write` scope allows replies you send manually and automatic replies you enable for individual tasks or monitors.

Optional agent identity: in Ajustes, give the space an agent identity (name, avatar, signature) and add the bot token (`xoxb-…`) of any Slack app you already have in that workspace, with `chat:write` and `chat:write.customize` (Cuentas → Bot del agente). Replies sent "como agente" then appear with that name and avatar in channels the bot can post in; in DMs, groups and Gmail they go from your account with a small footer ("Enviado con @<your bot>", like Slack's "Sent using @Claude"; "Enviado con Self Manager" without a bot).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
