// Read-only access to the old Cloudflare D1 export (strand-portal-db), loaded into SQLite.
// The legacy app kept some modules as tables and others as JSON blobs in <module>_state key/value tables.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export type LegacyRow = Record<string, unknown>;

export class LegacySource {
  constructor(private readonly db: DatabaseSync) {}

  /** Loads a `wrangler d1 export` .sql dump into an in-memory database (fast; nothing is written to disk). */
  static fromSqlDump(path: string): LegacySource {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(path, 'utf8'));
    return new LegacySource(db);
  }

  /** For tests: run legacy DDL/inserts directly. */
  static fromSql(sql: string): LegacySource {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    return new LegacySource(db);
  }

  hasTable(name: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }

  /** All rows of a table in insertion order; [] when the table doesn't exist. */
  rows(table: string): LegacyRow[] {
    if (!/^[a-z_0-9]+$/.test(table)) throw new Error(`Bad table name ${table}`);
    if (!this.hasTable(table)) return [];
    return this.db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as LegacyRow[];
  }

  /** A parsed JSON value from a key/value state table (purchase_state, sales_state…); undefined when missing or not JSON. */
  state<T = unknown>(table: string, key: string): T | undefined {
    if (!this.hasTable(table)) return undefined;
    const row = this.db.prepare(`SELECT value FROM "${table}" WHERE key = ?`).get(key) as { value?: string } | undefined;
    if (!row?.value) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return undefined;
    }
  }
}
