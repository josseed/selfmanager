// macOS Keychain access through the system `security` tool. No native deps, so it
// works from the compiled core binary. The core never logs secret values.
// Known limit (phase 0): `add-generic-password -w <value>` puts the value in argv,
// visible to the local process list for a moment. Before real connectors ship
// (phase 2), writes move to a native Keychain call on the Tauri side.
const SERVICE = "dev.selfmanager";

async function run(args: string[]): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(["/usr/bin/security", ...args], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  return { code: await p.exited, out };
}

export const secrets = {
  async get(account: string): Promise<string | null> {
    const r = await run(["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
    return r.code === 0 ? r.out.replace(/\n$/, "") : null;
  },
  async set(account: string, value: string): Promise<void> {
    const r = await run(["add-generic-password", "-U", "-s", SERVICE, "-a", account, "-w", value]);
    if (r.code !== 0) throw new Error("No se pudo guardar en el Llavero");
  },
  async remove(account: string): Promise<void> {
    await run(["delete-generic-password", "-s", SERVICE, "-a", account]);
  },
};
