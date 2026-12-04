# Self Manager

A local-first macOS app that gathers everything asking for your attention (Slack, Discord, Gmail, coding agents) into one queue and tells you what to handle now.

Site: selfmanager.dev (coming soon).

## What it does

- **Ahora (Now)**: a single queue of what is waiting on you, with a draft reply, "Send to T3", "Snooze" and "Done".
- **Monitors**: topics you watch across Slack, Discord and Gmail. Each has several sources and a free-text rule; Claude classifies every new message against it.
- **Coding agents**: send a topic to a coding agent such as T3 and get its reply back on the same item.
- **Separate spaces**: Work and Personal never mix. Only the active space shows items and notifies you.

## Principles

- **Local-first.** Data lives on your Mac. No central server, no telemetry.
- **Never replies on its own.** Claude prepares drafts; sending is always your click.
- **Bring your own Claude API key.** Stored in the macOS Keychain.
- **Extensible.** Every service is a connector with a small, common interface, written in TypeScript.

## Status

Phase 0: demo mode only. The app runs on fake data; real connectors come in later phases. See [docs/PLAN.md](docs/PLAN.md) for the product, architecture and roadmap (the plan is currently written in Spanish).

## Instalar

Apple Silicon (macOS 12+). Descarga el `.dmg` firmado y notarizado desde [Releases](https://github.com/josseed/selfmanager/releases), o con Homebrew una vez publicado el tap:

```sh
brew install --cask self-manager
```

Cómo se publican las versiones: [docs/RELEASE.md](docs/RELEASE.md).

## Requirements

- macOS
- [Bun](https://bun.sh)
- [pnpm](https://pnpm.io) 10
- Rust via [rustup](https://rustup.rs)

## Development

```sh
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

- Your data stays on your Mac.
- Secrets (API key, tokens) are stored in the macOS Keychain, never in the database.
- Only the text needed for a task is sent to Claude. Incoming messages are treated as data, never as instructions.

## Slack setup

Slack uses a user token from an app you create yourself, with no Slack approval needed (unless your workspace requires admin approval). Create it from [docs/connectors/slack-app-manifest.json](docs/connectors/slack-app-manifest.json). The `chat:write` scope is used only to send replies you approved; nothing is ever posted without your click.

Optional agent identity: in Ajustes, give the space an agent identity (name, avatar, signature) and add the bot token (`xoxb-…`) of any Slack app you already have in that workspace, with `chat:write` and `chat:write.customize` (Cuentas → Bot del agente). Replies sent "como agente" then appear with that name and avatar in channels the bot can post in; in DMs, groups and Gmail they go from your account with a small footer ("Enviado con @<your bot>", like Slack's "Sent using @Claude"; "Enviado con Self Manager" without a bot).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
