// What the platform's own pages show about each league: its teams and current season.
import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { seasons, teams } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';

export interface LeagueFacts {
  teams: number;
  season: string | null;
}

/** Active teams and the current season's name, for each league. */
export function leagueFacts(leagueIds: number[]): Promise<Map<number, LeagueFacts>> {
  const ids = [...new Set(leagueIds)].sort((a, b) => a - b);
  if (!ids.length) return Promise.resolve(new Map());
  return cached(`site:facts:${ids.join(',')}`, [scopes.platform(), ...ids.map(scopes.league)], async () => {
    const [counts, current] = await Promise.all([
      db.select({ leagueId: teams.leagueId, n: sql<number>`count(*)::int` }).from(teams)
        .where(and(inArray(teams.leagueId, ids), eq(teams.active, true))).groupBy(teams.leagueId),
      db.select({ leagueId: seasons.leagueId, name: seasons.name }).from(seasons)
        .where(and(inArray(seasons.leagueId, ids), eq(seasons.isCurrent, true))),
    ]);
    const m = new Map<number, LeagueFacts>(ids.map(id => [id, { teams: 0, season: null }]));
    for (const c of counts) m.get(c.leagueId)!.teams = c.n;
    for (const s of current) m.get(s.leagueId)!.season = s.name;
    return m;
  }, 5 * 60_000);
}
