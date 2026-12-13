// The database: one connection pool per process, shared by the app, the job runner and the
// live-update listener. Queries go through Drizzle (`db`) or, for hand-written SQL, `db.execute`.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

// Dates (league-local calendar days) stay strings: '2026-12-13', never a Date at local midnight.
pg.types.setTypeParser(1082, (v: string) => v);
// COUNT(*) and other int8 results are numbers (they stay far below 2^53).
pg.types.setTypeParser(20, (v: string) => Number.parseInt(v, 10));
// numeric (averages, sums) as numbers
pg.types.setTypeParser(1700, (v: string) => Number.parseFloat(v));

function databaseUrl() {
  return process.env.DATABASE_URL || process.env.DATABASE_PRIVATE_URL || process.env.POSTGRES_URL
    || 'postgres://postgres:postgres@localhost:5432/hockeyweb';
}

function sslFor(url: string): pg.PoolConfig['ssl'] {
  const mode = (process.env.DATABASE_SSL || '').toLowerCase();
  if (mode === 'disable' || mode === 'false') return false;
  if (mode === 'require' || mode === 'no-verify') return { rejectUnauthorized: false };
  if (mode === 'verify') return { rejectUnauthorized: true };
  // Railway's public TCP proxy needs TLS; its private network (*.railway.internal) does not
  if (/\.proxy\.rlwy\.net|sslmode=require/i.test(url)) return { rejectUnauthorized: false };
  return undefined;
}

/** Connection settings for anything that opens its own connections (live listener, job runner). */
export function connectionConfig(): { connectionString: string; ssl: pg.PoolConfig['ssl'] } {
  const url = databaseUrl();
  return { connectionString: url.replace(/[?&]sslmode=require/i, ''), ssl: sslFor(url) };
}

type G = { __hwPool?: pg.Pool };
const g = globalThis as unknown as G;

function makePool() {
  const pool = new pg.Pool({
    ...connectionConfig(),
    max: Number(process.env.DATABASE_POOL_MAX) || 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'hockeyweb',
  });
  pool.on('error', err => console.error('[db] idle client error', err.message));
  return pool;
}

/** One pool per process (it survives hot reloads in development). */
export const pool: pg.Pool = g.__hwPool ?? (g.__hwPool = makePool());

export const db = drizzle(pool, { schema, casing: 'snake_case' });

export type DB = typeof db;
/** A transaction handle: has the same query methods as `db`. */
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
/** Either the database or a transaction: functions that write take this so callers can group writes. */
export type Executor = DB | Tx;

export { schema };
