// GET /api/v2/leagues/:slug: a league, its seasons, its teams this season, how it scores games,
// and where everything else about it is.
import { seasonTeamList } from '@/lib/hockey/queries';
import { getCurrentSeason, leagueAbsoluteUrl, listSeasons } from '@/lib/leagues';
import { env } from '@/lib/env';
import { apiBase, apiLeague, json, leagueJson, preflight, route, seasonJson, teamJson } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (_url, { slug }) => {
  const league = await apiLeague(slug);
  const [seasons, season, site] = await Promise.all([listSeasons(league.id), getCurrentSeason(league.id), leagueAbsoluteUrl(league)]);
  const teams = season ? await seasonTeamList(league.id, season.id) : [];
  const api = apiBase(league);
  return json({
    league: leagueJson(league, site),
    rules: { points: league.rules.points, periods: league.rules.periods },
    season: season ? seasonJson(season) : null,
    seasons: seasons.map(seasonJson),
    teams: teams.filter(t => t.active).map(t => ({ ...teamJson(t), division: t.divisionName, conference: t.conference })),
    links: {
      standings: `${api}/standings`,
      schedule: `${api}/schedule`,
      scoreboard: `${api}/scoreboard`,
      teams: `${api}/teams`,
      stats: `${api}/stats/skaters`,
      playoffs: `${api}/playoffs`,
      news: `${api}/news`,
      rss: `${api}/news.rss`,
      calendar: `${api}/calendar.ics`,
      transactions: `${api}/transactions`,
      rosterMoves: `${api}/roster-moves`,
      suspensions: `${api}/suspensions`,
      lists: `${api}/lists`,
      live: `${env.appUrl}/api/live?topics=league:${league.id}`,
      liveState: `${env.appUrl}/api/live/state?ids=`,
      drafts: `${api}/drafts`,
    },
  }, 300);
});
