// Every season of a league for the season archive (and the record book's championships): the
// champion, who finished first in the regular season, and how many games were played.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { awards, awardTypes, games } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, playoffBracket, standingsFor, type TeamRow } from '@/lib/hockey/queries';
import { listSeasons, type League, type SeasonRow } from '@/lib/leagues';
import { championOf } from './playoffs';

export interface SeasonSummary {
  season: SeasonRow;
  /** won the playoffs (the final series, or the league's champion award for seasons brought in without a bracket) */
  champion: TeamRow | null;
  /** first in the regular season */
  leader: { team: TeamRow; pts: number; gp: number } | null;
  /** league games played (regular season and playoffs) */
  played: number;
  scheduled: number;
  hasPlayoffs: boolean;
}

/** Newest season first. */
export function seasonArchive(league: League): Promise<SeasonSummary[]> {
  return cached(`site:seasons:${league.id}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [list, teams, counts, champAwards] = await Promise.all([
      listSeasons(league.id),
      leagueTeams(league.id),
      db.select({
        seasonId: games.seasonId,
        played: sql<number>`count(*) filter (where ${games.status} = 'final')`.mapWith(Number),
        scheduled: sql<number>`count(*) filter (where ${games.status} not in ('cancelled', 'postponed'))`.mapWith(Number),
        playoff: sql<number>`count(*) filter (where ${games.gameType} = 'playoff')`.mapWith(Number),
      }).from(games).where(and(eq(games.leagueId, league.id), sql`${games.gameType} <> 'exhibition'`)).groupBy(games.seasonId),
      db.select({ seasonId: awards.seasonId, teamId: awards.teamId }).from(awards).innerJoin(awardTypes, eq(awardTypes.id, awards.awardTypeId))
        .where(and(eq(awards.leagueId, league.id), eq(awardTypes.auto, 'champion'))),
    ]);
    const count = new Map(counts.map(c => [c.seasonId, c]));
    const awarded = new Map(champAwards.filter(a => a.teamId).map(a => [a.seasonId, a.teamId!]));
    return Promise.all(list.map(async season => {
      const c = count.get(season.id);
      const [bracket, st] = await Promise.all([c?.playoff ? playoffBracket(league, season.id) : Promise.resolve([]), standingsFor(league, season.id)]);
      const champId = championOf(bracket)?.id ?? awarded.get(season.id) ?? null;
      const top = st.rows[0];
      const leaderTeam = top && top.gp > 0 ? teams.get(top.team.id) : undefined;
      return {
        season,
        champion: champId ? teams.get(champId) ?? null : null,
        leader: leaderTeam ? { team: leaderTeam, pts: top.pts, gp: top.gp } : null,
        played: c?.played ?? 0,
        scheduled: c?.scheduled ?? 0,
        hasPlayoffs: !!c?.playoff,
      };
    }));
  });
}
