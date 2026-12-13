// Before the tests: an empty test database with the current schema. Integration tests are skipped
// when PostgreSQL can't be reached (unit tests still run).
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/hockeyweb_test';

export default async function setup() {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (err) {
    console.warn(`\n[tests] PostgreSQL not reachable at ${url.replace(/:[^:@/]+@/, ':***@')}: integration tests will be skipped (${(err as Error).message})\n`);
    return;
  }
  try {
    await client.query('drop schema if exists public cascade; drop schema if exists pgboss cascade; drop schema if exists drizzle cascade; create schema public;');
  } finally {
    await client.end();
  }
  process.env.DATABASE_URL = url;
  const { runMigrations } = await import('../src/db/migrate');
  const { pool } = await import('../src/db');
  await runMigrations();
  await pool.end();
}
