import { createAiHost } from "./ai/host";
import { createDiscordConnector } from "./connectors/discord";
import { createGmailConnector } from "./connectors/gmail";
import { createSlackConnector } from "./connectors/slack";
// Self Manager core: a local HTTP API on 127.0.0.1 used by the desktop UI.
// Started by the Tauri shell as a sidecar. Prints "SM_READY <port> <token>" when ready.
import { homedir } from "node:os";
import { join } from "node:path";
import { t3Adapter } from "./agents/t3";
import { createApp } from "./app";
import type { ConnectorContext, MessageConnector } from "./connectors/types";
import { seedDemo } from "./demo";
import { secrets } from "./keychain";
import { Store } from "./store";

const dataDir = process.env.SM_DATA_DIR ?? join(homedir(), "Library/Application Support/dev.selfmanager.app");
const token = process.env.SM_TOKEN ?? crypto.randomUUID();
const store = new Store(dataDir);
// First run starts empty ("Primer inicio"); demo data only on request (POST /demo or SM_DEMO=1).
if (process.env.SM_DEMO === "1" && store.list("space").length === 0) seedDemo(store);

// What connectors may use: the Keychain, fetch and "open this URL in the browser" (http/https only).
const ctx: ConnectorContext = {
  secrets,
  fetch,
  async openUrl(url) {
    if (!/^https?:\/\//i.test(url)) throw new Error("only http(s) URLs can be opened");
    Bun.spawn(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" });
  },
};

const connectors: MessageConnector[] = [createSlackConnector(ctx), createGmailConnector(ctx), createDiscordConnector(ctx)];
// The user's own logged-in Claude Code / Codex, chosen per space; never an API key.
const ai = createAiHost();

const app = createApp({ store, dataDir, token, adapter: t3Adapter, connectors, ai, secrets });

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.SM_PORT ?? 0),
  fetch: app.fetch,
});
app.callbacks.listen(server.port!);
// Ready first: the sync and live start read the Keychain, which blocks while macOS asks for
// permission (a new build); the UI must be able to connect meanwhile.
console.log(`SM_READY ${server.port} ${token}`);

setTimeout(() => {
  app.sync.start();
  void app.startLive(); // Slack Socket Mode for accounts with an app token
}, 0);

const stop = () => {
  app.sync.stop();
  app.live.stopAll();
  app.topics.stop();
  app.search.stop();
  server.stop(true);
};
process.on("SIGTERM", () => {
  stop();
  process.exit(0);
});

// As a sidecar, exit if the desktop app dies without a clean shutdown (SIGKILL, crash):
// the orphaned process gets re-parented to launchd (pid 1).
if (process.env.SM_SIDECAR === "1") {
  setInterval(() => {
    if (process.ppid === 1) {
      stop();
      process.exit(0);
    }
  }, 2000);
}
