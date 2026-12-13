// Reading a V1 league database (one SQLite file). Opened read-only: the importer never changes it.
// Tables and columns that an older V1 didn't have read as empty, so any V1 version can be imported.
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

export type V1Row = Record<string, string | number | null>;

export class V1Source {
  readonly file: string;
  private db: DatabaseSync;
  private tables = new Map<string, Set<string>>();

  private constructor(file: string, db: DatabaseSync) {
    this.file = file;
    this.db = db;
    const names = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as { name: string }[];
    for (const { name } of names) {
      const cols = db.prepare(`pragma table_info("${name.replace(/"/g, '""')}")`).all() as { name: string }[];
      this.tables.set(name, new Set(cols.map(c => c.name)));
    }
  }

  /** Open a V1 database file. Throws a readable error when it isn't one. */
  static async open(file: string): Promise<V1Source> {
    if (!fs.existsSync(file)) throw new Error(`No file at ${file}.`);
    const head = Buffer.alloc(16);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, head, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.toString('latin1') !== 'SQLite format 3\0') throw new Error(`${file} is not a SQLite database (a V1 league.db file).`);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    const src = new V1Source(file, db);
    const missing = ['settings', 'seasons', 'teams', 'players', 'games', 'game_events'].filter(t => !src.has(t));
    if (missing.length) {
      src.close();
      throw new Error(`${file} doesn't look like a V1 league database (no ${missing.join(', ')} table).`);
    }
    return src;
  }

  has(table: string): boolean {
    return this.tables.has(table);
  }

  hasColumn(table: string, column: string): boolean {
    return !!this.tables.get(table)?.has(column);
  }

  /** Every row of a table (oldest first, by rowid when the table has one). Missing tables: none. */
  rows<T extends V1Row = V1Row>(table: string, orderBy?: string): T[] {
    if (!this.has(table)) return [];
    const order = orderBy ?? (this.hasColumn(table, 'id') ? 'id' : 'rowid');
    let stmt;
    try {
      stmt = this.db.prepare(`select * from "${table}" order by ${order}`);
    } catch {
      stmt = this.db.prepare(`select * from "${table}"`); // a WITHOUT ROWID table
    }
    return stmt.all() as T[];
  }

  count(table: string): number {
    if (!this.has(table)) return 0;
    return Number((this.db.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n);
  }

  /** The settings table as key → value. */
  settings(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const r of this.rows<{ key: string; value: string | null }>('settings', 'key')) out[r.key] = r.value == null ? null : String(r.value);
    return out;
  }

  /** Row counts of every table, for the report. */
  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of [...this.tables.keys()].sort()) out[t] = this.count(t);
    return out;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}
