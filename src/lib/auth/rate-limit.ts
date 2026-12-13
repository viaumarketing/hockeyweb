// Rate limits kept in Postgres, so they hold across every app instance: a fixed window per key.
import { sql } from 'drizzle-orm';
import { db } from '@/db';

/**
 * Count one attempt for `key` and say whether it is still within `limit` per `windowSec`.
 * Example: allow(`login:ip:${ip}`, 20, 900) — 20 sign-ins per 15 minutes from one address.
 */
export async function allow(key: string, limit: number, windowSec: number): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000);
  const rows = await db.execute<{ count: number }>(sql`
    insert into rate_limits (key, window_start, count) values (${key}, ${windowStart}, 1)
    on conflict (key, window_start) do update set count = rate_limits.count + 1
    returning count`);
  return Number(rows.rows[0]?.count ?? 0) <= limit;
}

/** How many attempts `key` has made in the current window, without counting one. */
export async function attempts(key: string, windowSec: number): Promise<number> {
  const windowStart = new Date(Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000);
  const rows = await db.execute<{ count: number }>(sql`
    select count from rate_limits where key = ${key} and window_start = ${windowStart}`);
  return Number(rows.rows[0]?.count ?? 0);
}

export async function resetLimit(key: string): Promise<void> {
  await db.execute(sql`delete from rate_limits where key = ${key}`);
}

/** Old windows: removed by the nightly cleanup job. */
export async function pruneRateLimits(): Promise<void> {
  await db.execute(sql`delete from rate_limits where window_start < now() - interval '2 days'`);
}
