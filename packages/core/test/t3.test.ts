import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createT3Adapter } from "../src/agents/t3";

const FAKE = join(import.meta.dir, "fixtures/t3/fake-t3.sh");
let dir: string;
let dbPath: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sm-t3-test-"));
  dbPath = join(dir, "state.sqlite");
  const db = new Database(dbPath);
  db.run("CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, deleted_at TEXT, archived_at TEXT)");
  db.run("INSERT INTO projection_projects VALUES ('proj-1','Uno','/tmp/uno',NULL,NULL)");
  db.run("INSERT INTO projection_projects VALUES ('proj-2','Borrado','/tmp/dos','2026-01-01',NULL)");
  db.run("INSERT INTO projection_projects VALUES ('proj-3','Archivado','/tmp/tres',NULL,'2026-01-01')");
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const adapter = () => createT3Adapter({ cli: FAKE, db: dbPath });
const withEnv = async <T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> => {
  const old = { ...process.env };
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(env)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
};

describe("t3 adapter", () => {
  test("listProjects lee la base y omite borrados/archivados", async () => {
    const before = readdirSync(dir).sort();
    expect(await adapter().listProjects()).toEqual([{ id: "proj-1", adapter: "t3", name: "Uno", path: "/tmp/uno" }]);
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  test("listProjects falla con claridad si la base no existe, está rota o cambió el esquema", async () => {
    await expect(createT3Adapter({ cli: FAKE, db: join(dir, "nope.sqlite") }).listProjects()).rejects.toThrow(/No se pudo leer la base/);
    const bad = join(dir, "bad.sqlite");
    await Bun.write(bad, "esto no es sqlite, es solo texto de relleno para el archivo");
    await expect(createT3Adapter({ cli: FAKE, db: bad }).listProjects()).rejects.toThrow(/No se pudo leer la base/);
    const odd = join(dir, "odd.sqlite");
    const db = new Database(odd);
    db.run("CREATE TABLE projection_projects (foo TEXT)");
    db.close();
    await expect(createT3Adapter({ cli: FAKE, db: odd }).listProjects()).rejects.toThrow(/columnas esperadas/);
  });

  test("listSessions", async () => {
    const s = await adapter().listSessions("proj-1");
    expect(s.map((x) => [x.id, x.status, x.url])).toEqual([
      ["thread-1", "done", "https://app.t3.codes/threads/env/thread-1"],
      ["thread-2", "working", "https://app.t3.codes/threads/env/thread-2"],
    ]);
  });

  test("start manda el prompt por stdin, sin --wait", async () => {
    const stdin = join(dir, "stdin.txt");
    const log = join(dir, "args.log");
    const s = await withEnv({ FAKE_T3_STDIN: stdin, FAKE_T3_LOG: log }, () =>
      adapter().start!("proj-1", "haz esto\ncon 'comillas' $HOME", "Mi título"),
    );
    expect(readFileSync(stdin, "utf8")).toBe("haz esto\ncon 'comillas' $HOME");
    const args = readFileSync(log, "utf8");
    expect(args).toContain("thread start proj-1 - --title Mi título --json");
    expect(args).not.toContain("--wait");
    expect(s.id).toBe("thread-1");
    expect(s.adapter).toBe("t3");
  });

  test("send manda el texto por stdin", async () => {
    const stdin = join(dir, "stdin2.txt");
    await withEnv({ FAKE_T3_STDIN: stdin }, () => adapter().send!("thread-1", "sigue"));
    expect(readFileSync(stdin, "utf8")).toBe("sigue");
  });

  test.each([
    ["done", "done"],
    ["working", "working"],
    ["waiting", "waiting"],
    ["failed", "failed"],
  ])("get mapea %s", async (fixture, expected) => {
    const r = await withEnv({ FAKE_T3_SHOW: `show-${fixture}` }, () => adapter().get("thread-1"));
    expect(r.status).toBe(expected as never);
    expect(r.lastReply).toBe("Respuesta de ejemplo");
    expect(r.url).toBe("https://app.t3.codes/threads/env/thread-1");
  });

  test("error con stderr si la CLI sale con código distinto de cero", async () => {
    await expect(withEnv({ FAKE_T3_FAIL: "1" }, () => adapter().send!("thread-1", "x"))).rejects.toThrow(/boom: proyecto no encontrado/);
  });

  test("error claro si la CLI no existe", async () => {
    await expect(createT3Adapter({ cli: join(dir, "no-such-t3"), db: dbPath }).listSessions("p")).rejects.toThrow(/CLI de T3/);
  });
});
