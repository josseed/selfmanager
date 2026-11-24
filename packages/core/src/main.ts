// Self Manager core: a local HTTP API on 127.0.0.1 used by the desktop UI.
// Started by the Tauri shell as a sidecar. Prints "SM_READY <port> <token>" when ready.
import { homedir } from "node:os";
import { join } from "node:path";
import { t3Adapter } from "./agents/t3";
import { createApp } from "./app";
import { seedDemo } from "./demo";
import { Store } from "./store";

const dataDir = process.env.SM_DATA_DIR ?? join(homedir(), "Library/Application Support/dev.selfmanager.app");
const token = process.env.SM_TOKEN ?? crypto.randomUUID();
const store = new Store(dataDir);
// First run starts empty ("Primer inicio"); demo data only on request (POST /demo or SM_DEMO=1).
if (process.env.SM_DEMO === "1" && store.list("space").length === 0) seedDemo(store);

const app = createApp({ store, token, adapter: t3Adapter });

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.SM_PORT ?? 0),
  fetch: app.fetch,
});
app.sync.start();

console.log(`SM_READY ${server.port} ${token}`);

const stop = () => {
  app.sync.stop();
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
