// The league's about page: its rinks (and who plays at each), its partners and the season in numbers.
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { games, sponsors, venues } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, seasonTeamList, type TeamLite } from '@/lib/hockey/queries';

export interface Rink {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  teams: TeamLite[];
}

export interface AboutData {
  rinks: Rink[];
  sponsors: { id: number; name: string; url: string | null; logoKey: string | null; tier: string | null }[];
  /** the regular season in numbers */
  season: { teams: number; games: number; played: number; goals: number } | null;
}

const lite = (t: TeamLite): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});

/** Rinks with the season's teams that call them home first, then the league's other rinks. */
export function aboutData(leagueId: number, seasonId: number | null): Promise<AboutData> {
  return cached(`site:about:${leagueId}:${seasonId ?? 0}`, [scopes.league(leagueId)], async () => {
    const [vs, sp, tm, list, counts] = await Promise.all([
      db.select().from(venues).where(eq(venues.leagueId, leagueId)).orderBy(asc(venues.name)),
      db.select({ id: sponsors.id, name: sponsors.name, url: sponsors.url, logoKey: sponsors.logoKey, tier: sponsors.tier }).from(sponsors)
        .where(and(eq(sponsors.leagueId, leagueId), isNull(sponsors.teamId), eq(sponsors.active, true))).orderBy(asc(sponsors.sortOrder), asc(sponsors.name)),
      leagueTeams(leagueId),
      seasonId ? seasonTeamList(leagueId, seasonId) : Promise.resolve([]),
      seasonId
        ? db.select({
          games: sql<number>`count(*) filter (where ${games.status} <> 'cancelled')::int`,
          played: sql<number>`count(*) filter (where ${games.status} = 'final')::int`,
          goals: sql<number>`coalesce(sum(${games.homeScore} + ${games.awayScore}) filter (where ${games.status} = 'final'), 0)::int`,
        }).from(games).where(and(eq(games.leagueId, leagueId), eq(games.seasonId, seasonId), eq(games.gameType, 'regular'), eq(games.autoCancelled, false)))
        : Promise.resolve([]),
    ]);
    const inSeason = new Set(list.map(t => t.id));
    const rinks: Rink[] = vs.map(v => ({
      id: v.id, name: v.name, address: v.address, city: v.city,
      teams: [...tm.values()].filter(t => t.homeVenueId === v.id && t.active && (!inSeason.size || inSeason.has(t.id))).sort((a, b) => a.city.localeCompare(b.city)).map(lite),
    }));
    rinks.sort((a, b) => Number(!a.teams.length) - Number(!b.teams.length) || a.name.localeCompare(b.name));
    const c = counts[0];
    return {
      rinks,
      sponsors: sp,
      season: seasonId && c ? { teams: list.length, games: c.games, played: c.played, goals: c.goals } : null,
    };
  }, 5 * 60_000);
}
