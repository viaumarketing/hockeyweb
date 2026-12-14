// Players of the week and month for a demo league: every week and month of its season that is over
// gets the stats' picks, approved, except the latest week, left for the office to approve (so the
// demo shows both). Runs after the league's games are in (outside the seed's transaction).
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { leagues, starPicks } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { seasonData } from '@/lib/hockey/queries';
import { getCurrentSeason, getLeagueById } from '@/lib/leagues';
import { PERIODS, periodsOf } from '@/lib/people/star-rules';
import { suggestStars } from '@/lib/people/stars';

/** Returns how many weeks and months got picks. */
export async function seedDemoStars(leagueId: number, now: Date | number = Date.now()): Promise<number> {
  const league = await getLeagueById(leagueId);
  const season = league ? await getCurrentSeason(leagueId) : null;
  if (!league || !season) return 0;
  invalidateLeague(league.id); // the games were just written: no stale season numbers
  const today = todayIn(league.timezone, now);
  const sd = await seasonData(league, season.id, 'regular');
  let made = 0;
  for (const period of PERIODS) {
    const ranges = periodsOf(period, sd.games.map(g => g.date)).filter(r => r.end < today);
    for (const [i, r] of ranges.entries()) {
      const s = await suggestStars(league, season.id, period, r.start);
      if (!s.games || s.approved) continue;
      made++;
      if (period === 'week' && i === 0) continue;
      await db.update(starPicks).set({ approvedAt: new Date(now), updatedAt: new Date(now) })
        .where(and(eq(starPicks.leagueId, league.id), eq(starPicks.period, period), eq(starPicks.startsOn, r.start), isNotNull(starPicks.playerId)));
    }
  }
  invalidateLeague(league.id);
  return made;
}

/** A demo league loaded before players of the week existed gets them, once (none approved yet). */
export async function upgradeDemoStars(leagueId: number): Promise<number | null> {
  const [lg] = await db.select({ demo: sql<boolean>`coalesce((${leagues.settings} ->> 'demo') = 'true', false)` }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!lg?.demo) return null;
  const [any] = await db.select({ id: starPicks.id }).from(starPicks).where(and(eq(starPicks.leagueId, leagueId), isNotNull(starPicks.approvedAt))).limit(1);
  if (any) return null;
  return seedDemoStars(leagueId);
}
