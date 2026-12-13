// GET /api/v2/leagues/:slug/roster-moves?season=&team=: a season's roster moves (signed, called up,
// released, moved), newest first.
import { leagueTeams } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { moveText } from '@/lib/people/movement-text';
import { rosterMoveLines } from '@/lib/people/transactions';
import { ApiError, apiLeague, apiSeason, json, preflight, route, seasonJson, teamJson } from '@/lib/site/api';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const teamKey = url.searchParams.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const season = await apiSeason(league, url);
  const [moves, teams, site] = await Promise.all([rosterMoveLines(league.id, { seasonId: season.id, teamId: team?.id, limit: 500 }), leagueTeams(league.id), leagueAbsoluteUrl(league)]);
  const T = (id: number | null | undefined) => { const t = id ? teams.get(id) : null; return t ? teamJson(t) : null; };
  return json({
    season: seasonJson(season),
    moves: moves.map(m => {
      const other = m.otherTeamId ? teams.get(m.otherTeamId) : null;
      return {
        id: m.id, date: m.date, type: m.kind, description: moveText(m.kind, other ? `${other.city} ${other.name}`.trim() : null), team: T(m.teamId), fromTeam: T(m.otherTeamId),
        player: { id: m.player.id, name: `${m.player.firstName} ${m.player.lastName}`.trim(), position: m.player.position, url: `${site}/players/${m.player.id}` },
      };
    }),
  }, 300);
});
