// Registrations waiting for the league office: the dashboard's item and the menu's badge
// (src/lib/office/attention.ts). Kept apart so the office's menu doesn't load the rest.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { registrations } from '@/db/schema';

/** Registrations sent (and paid, when there's a fee) that the league's admins haven't decided on. */
export async function signupsToReview(leagueId: number): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(registrations)
    .where(and(eq(registrations.leagueId, leagueId), eq(registrations.status, 'submitted')));
  return row?.n ?? 0;
}
