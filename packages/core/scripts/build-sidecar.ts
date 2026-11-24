// Compiles the core into a single binary and places it where Tauri expects a sidecar:
// apps/desktop/src-tauri/binaries/sm-core-<rust target triple>
import { $ } from "bun";
import { join } from "node:path";

const triple = (await $`rustc -vV`.text()).match(/host: (\S+)/)?.[1];
if (!triple) throw new Error("No se pudo leer el target de rustc");
const out = join(import.meta.dir, "../../../apps/desktop/src-tauri/binaries", `sm-core-${triple}`);
await $`bun build --compile --minify ${join(import.meta.dir, "../src/main.ts")} --outfile ${out}`;
console.log(`sidecar → ${out}`);
