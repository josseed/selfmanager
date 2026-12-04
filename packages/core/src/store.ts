import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Account, Area, Correction, AgentProject, AgentSession, AnalysisRun, Item, Monitor, Place, ProjectBrief, SessionAnalysis, SessionDigest, SessionDuplicate, SessionMerge, SessionTopic, Space, Topic, UsageEvent } from "./model";

type Kinds = {
  space: Space;
  account: Account;
  place: Place;
  monitor: Monitor;
  item: Item;
  agentProject: AgentProject;
  agentSession: AgentSession;
  projectBrief: ProjectBrief;
  sessionDigest: SessionDigest;
  topic: Topic;
  area: Area;
  sessionTopic: SessionTopic;
  sessionAnalysis: SessionAnalysis;
  analysisRun: AnalysisRun;
  sessionDuplicate: SessionDuplicate;
  sessionMerge: SessionMerge;
  correction: Correction;
  usageEvent: UsageEvent;
};
export type Kind = keyof Kinds;

/**
 * Local SQLite store. Phase 0 keeps entities as JSON documents (one table, indexed by
 * kind and space) so the model can evolve quickly. Secrets never go here: see keychain.ts.
 */
export class Store {
  readonly db: Database;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(join(dataDir, "selfmanager.sqlite"), { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS docs (
        kind TEXT NOT NULL, id TEXT NOT NULL, space_id TEXT, json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX IF NOT EXISTS docs_kind_space ON docs(kind, space_id);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      -- Wave 10: content index of T3 sessions for search (see agents/search.ts). norm is text
      -- lowercased without accents, same length, searched with instr().
      CREATE TABLE IF NOT EXISTS session_index (
        session_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, project_id TEXT NOT NULL,
        session_updated_at TEXT NOT NULL, text TEXT NOT NULL, norm TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_index_space ON session_index(space_id);
    `);
  }

  put<K extends Kind>(kind: K, doc: Kinds[K]): Kinds[K] {
    const spaceId = "spaceId" in doc ? ((doc as { spaceId: string | null }).spaceId ?? null) : null;
    this.db
      .query(`INSERT INTO docs (kind, id, space_id, json) VALUES (?1, ?2, ?3, ?4)
              ON CONFLICT(kind, id) DO UPDATE SET space_id = ?3, json = ?4, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(kind, doc.id, spaceId, JSON.stringify(doc));
    return doc;
  }

  get<K extends Kind>(kind: K, id: string): Kinds[K] | null {
    const row = this.db.query(`SELECT json FROM docs WHERE kind = ?1 AND id = ?2`).get(kind, id) as { json: string } | null;
    return row ? (JSON.parse(row.json) as Kinds[K]) : null;
  }

  list<K extends Kind>(kind: K, spaceId?: string): Kinds[K][] {
    const rows = (spaceId === undefined
      ? this.db.query(`SELECT json FROM docs WHERE kind = ?1`).all(kind)
      : this.db.query(`SELECT json FROM docs WHERE kind = ?1 AND space_id = ?2`).all(kind, spaceId)) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as Kinds[K]);
  }

  delete(kind: Kind, id: string) {
    this.db.query(`DELETE FROM docs WHERE kind = ?1 AND id = ?2`).run(kind, id);
  }

  update<K extends Kind>(kind: K, id: string, patch: Partial<Kinds[K]>): Kinds[K] | null {
    const cur = this.get(kind, id);
    if (!cur) return null;
    return this.put(kind, { ...cur, ...patch });
  }

  getSetting(key: string): string | null {
    const row = this.db.query(`SELECT value FROM settings WHERE key = ?1`).get(key) as { value: string } | null;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string) {
    this.db.query(`INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2`).run(key, value);
  }

  /** Keys of the settings that start with `prefix` (literal match). */
  settingKeys(prefix: string): string[] {
    return (this.db.query(`SELECT key FROM settings WHERE substr(key, 1, length(?1)) = ?1`).all(prefix) as { key: string }[]).map((r) => r.key);
  }

  /** Deletes every setting whose key starts with `prefix` (literal match). */
  deleteSettings(prefix: string) {
    this.db.query(`DELETE FROM settings WHERE substr(key, 1, length(?1)) = ?1`).run(prefix);
  }

  isEmpty(): boolean {
    return (this.db.query(`SELECT COUNT(*) AS n FROM docs`).get() as { n: number }).n === 0;
  }
}
