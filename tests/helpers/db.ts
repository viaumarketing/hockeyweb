// For integration tests: is the test database there, and a clean slate between files.
import pg from 'pg';

export async function dbAvailable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    await client.query('select 1 from leagues limit 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

/** Empty every table (keeps the schema). */
export async function truncateAll(): Promise<void> {
  const { pool } = await import('@/db');
  const { rows } = await pool.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
  if (rows.length) await pool.query(`truncate ${rows.map(r => `"${r.tablename}"`).join(', ')} restart identity cascade`);
}
