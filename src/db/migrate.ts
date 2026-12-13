// Brings the database schema up to date. Runs on every start (instrumentation.ts) and from
// `npm run db:migrate`. An advisory lock makes several instances starting at once take turns.
import path from 'node:path';
import fs from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './index';

const LOCK_ID = 7_423_001; // any constant shared by every instance

export function migrationsFolder(): string {
  const candidates = [
    process.env.MIGRATIONS_DIR,
    path.join(process.cwd(), 'drizzle'),
    path.join(process.cwd(), '..', 'drizzle'),
  ].filter(Boolean) as string[];
  for (const c of candidates) if (fs.existsSync(path.join(c, 'meta', '_journal.json'))) return c;
  throw new Error(`Migrations folder not found (looked in ${candidates.join(', ')})`);
}

export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    try {
      await migrate(db, { migrationsFolder: migrationsFolder() });
      await applyPending(client);
    } finally {
      await client.query('select pg_advisory_unlock($1)', [LOCK_ID]);
    }
  } finally {
    client.release();
  }
}

/**
 * Schema changes still in development (drizzle/pending/*.sql), run after the migrations on every
 * start. Each file must be safe to run again ("add column if not exists"). Before a release they
 * are folded into a numbered migration and the folder is emptied.
 */
async function applyPending(client: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  const dir = path.join(migrationsFolder(), 'pending');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
}
