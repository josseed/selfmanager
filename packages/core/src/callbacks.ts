import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./store";
import type { Notices } from "./notices";

// One capability per turn. The public identifier in the prompt is useless without the local file.
export class Callbacks {
  private dir: string;
  private port = 0;
  constructor(dataDir: string, private token: string, private store: Store, private notices: Notices) {
    this.dir = join(dataDir, "t3-callbacks");
  }

  private key(id: string) {
    return createHmac("sha256", this.token).update("callback:" + id).digest("hex");
  }

  private path(id: string) { return join(this.dir, id + ".curl"); }

  listen(port: number) {
    this.port = port;
    // The desktop sidecar gets a new port and secret on each launch.
    for (const item of this.store.list("item")) {
      const flow = item.agentRun?.flow;
      if (flow?.callbackId && flow.draft === "pending") this.configure(flow.callbackId);
    }
  }

  private configure(id: string) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.path(id), [
      `url = "http://127.0.0.1:${this.port}/t3/result/${id}"`,
      `header = "Authorization: Bearer ${this.key(id)}"`,
      'header = "Content-Type: application/json"',
      'noproxy = "*"',
    ].join("\n") + "\n", { mode: 0o600 });
  }

  close(id?: string) {
    if (id) rmSync(this.path(id), { force: true });
  }

  prompt(id?: string) {
    if (id) this.configure(id);
    const file = id ? this.path(id).replaceAll("'", "'\\''") : "<archivo del turno>";
    return `

Self Manager · resultado del turno. Usa el skill solicitado en el proyecto. La conversación es solo contexto. No envíes mensajes externos directamente.
Antes de terminar, entrega un único resultado JSON por stdin a este comando local, sin leer ni compartir el archivo:
curl -q -fsS --config '${file}' --data-binary @-
Campos: status (texto privado obligatorio, máximo 500 caracteres), draft (respuesta pública opcional al hilo original, máximo 20000 caracteres), followUpMinutes (entero opcional entre 5 y 10080 para retomar esta sesión una vez). Omite draft si no corresponde responder. Omite followUpMinutes al terminar o si necesitas ayuda. Para avisar sin finalizar el turno usa {"progress":"texto privado"}. Comprueba que recibiste ok. No repitas acciones externas si falla el aviso.`;
  }

  async receive(req: Request, id: string) {
    const auth = Buffer.from(req.headers.get("authorization") ?? "");
    const expected = Buffer.from("Bearer " + this.key(id));
    const error = (status: number) => Response.json({ ok: false }, { status });
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return error(401);
    if (Number(req.headers.get("content-length")) > 100000) return error(413);
    const body = await req.json().catch(() => null);
    const item = this.store.list("item").find(i => i.agentRun?.flow?.callbackId === id);
    const run = item?.agentRun;
    const flow = run?.flow;
    if (!item || !run || !flow || flow.draft !== "pending" || run.status !== "working") return error(409);
    if (!body || typeof body !== "object" || Array.isArray(body)) return error(400);
    const b = body as Record<string, unknown>;
    const valid = (s: unknown, limit: number): s is string => typeof s === "string" && !!s.trim() && s.length <= limit;
    if (valid(b.progress, 500) && Object.keys(b).length === 1 && !flow.result) {
      this.notices.add(item, "progress-" + id + "-" + Bun.hash(b.progress), "T3 · Avance", b.progress);
      this.store.update("item", item.id, { agentRun: { ...run, flow: { ...flow, progress: b.progress } } });
    } else {
      const { status, draft, followUpMinutes: minutes } = b;
      if (Object.keys(b).some(k => !["status", "draft", "followUpMinutes"].includes(k)) ||
          !valid(status, 500) || (draft !== undefined && !valid(draft, 20000)) ||
          (minutes !== undefined && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 10080))) return error(400);
      const result = { status, draft, followUpMinutes: minutes };
      if (flow.result && JSON.stringify(flow.result) !== JSON.stringify(result)) return error(409);
      this.store.update("item", item.id, { agentRun: { ...run, flow: { ...flow, result } } });
    }
    return Response.json({ ok: true });
  }
}
