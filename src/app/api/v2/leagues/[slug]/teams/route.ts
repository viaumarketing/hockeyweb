// GET /api/v2/leagues/:slug/teams?season=: the season's teams with their divisions and records.
import { seasonTeamList, standingsFor } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { apiBase, apiLeague, apiSeason, json, preflight, route, seasonJson, teamJson } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const [teams, sd, site] = await Promise.all([seasonTeamList(league.id, season.id), standingsFor(league, season.id), leagueAbsoluteUrl(league)]);
  const rowOf = new Map(sd.rows.map(r => [r.team.id, r]));
  return json({
    season: seasonJson(season),
    teams: teams.map(t => {
      const r = rowOf.get(t.id);
      return {
        ...teamJson(t),
        division: t.divisionName,
        conference: t.conference,
        record: r ? { rank: r.rank, gp: r.gp, w: r.w, l: r.l, otl: r.otl, sol: r.sol, t: r.t, pts: r.pts, streak: r.streak } : null,
        url: `${site}/teams/${t.slug}`,
        api: `${apiBase(league)}/teams/${t.slug}`,
      };
    }),
  }, 300);
});
