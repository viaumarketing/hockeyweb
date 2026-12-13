// GET /api/v2/leagues/:slug/suspensions?team=&all=1: the league's published suspensions: the
// current ones (serving or starting soon), or every one with all=1. Newest first.
import { leagueTeams } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiLeague, json, preflight, route, teamJson } from '@/lib/site/api';
import { publicSuspensions } from '@/lib/site/discipline';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const teamKey = url.searchParams.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const all = url.searchParams.get('all') === '1';
  const [list, teams, site] = await Promise.all([publicSuspensions(league.id, { teamId: team?.id }), leagueTeams(league.id), leagueAbsoluteUrl(league)]);
  const T = (id: number) => { const t = teams.get(id); return t ? teamJson(t) : null; };
  return json({
    suspensions: list.filter(s => all || s.current).map(s => ({
      id: s.id, status: s.state,
      person: { name: s.personName, type: s.personType, role: s.personRole, playerId: s.playerId, url: s.playerId ? `${site}/players/${s.playerId}` : null },
      team: T(s.servingTeamId), incidentTeam: T(s.teamId), reason: s.infraction, length: s.lengthText, kind: s.kind, games: s.games, gamesServed: s.served,
      startDate: s.startDate, endDate: s.endDate, eligibleDate: s.eligibleDate, incidentGameId: s.gameId, nextGameId: s.nextGame?.id ?? null,
      gamesMissed: s.covered.map(g => ({ id: g.id, date: g.date, served: g.served })),
    })),
  }, 120);
});
