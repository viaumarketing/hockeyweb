// A Spiideo camera for a demo league: one of its cameras (the first one at a rink) is marked as
// sending its picture from Spiideo, so the office shows the Spiideo setup, its season schedule and
// "Spiideo · <rink>" on the cameras list. It stays a demo camera: no stream key, nothing real, and
// Spiideo is never called. Runs after the league's cameras are in (outside the seed's transaction);
// only for a demo league (settings.demo). Safe to run again: a league that has a Spiideo camera
// already is left as it is.
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { cameras, leagues } from '@/db/schema';

/** The camera marked as a Spiideo camera, or null when nothing was done. */
export async function seedDemoSpiideo(leagueId: number): Promise<number | null> {
  const [lg] = await db.select({ demo: sql<boolean>`coalesce((${leagues.settings} ->> 'demo') = 'true', false)` })
    .from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!lg?.demo) return null;
  const list = await db.select({ id: cameras.id, venueId: cameras.venueId, source: cameras.source })
    .from(cameras).where(eq(cameras.leagueId, leagueId)).orderBy(asc(cameras.id));
  if (!list.length || list.some(c => c.source === 'spiideo')) return null;
  const cam = list.find(c => c.venueId && !c.source) ?? list.find(c => !c.source) ?? list[0];
  const done = await db.update(cameras).set({ source: 'spiideo' })
    .where(and(eq(cameras.id, cam.id), eq(cameras.leagueId, leagueId))).returning({ id: cameras.id });
  return done.length ? cam.id : null;
}
