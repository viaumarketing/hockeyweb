// GET /api/v2/leagues/:slug/lists/:list?team=: one published player list, its players team by team
// (birth year only; external players have no player id).
import { leagueTeams } from '@/lib/hockey/queries';
import { ApiError, apiLeague, json, preflight, route, teamJson } from '@/lib/site/api';
import { publicList } from '@/lib/site/lists';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; list: string }>(async (url, { slug, list: key }) => {
  const league = await apiLeague(slug);
  const teamKey = url.searchParams.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const [data, teams] = await Promise.all([/^[a-z0-9-]{1,80}$/.test(key) ? publicList(league.id, key, team?.id) : null, leagueTeams(league.id)]);
  if (!data) throw new ApiError(404, 'The league has no published list with that slug.');
  return json({
    name: data.list.name, slug: data.list.slug, kind: data.list.kind, description: data.list.description, maxPerTeam: data.list.maxSize,
    players: data.entries.map(e => {
      const t = teams.get(e.teamId);
      return {
        team: t ? teamJson(t) : null, firstName: e.first, lastName: e.last, position: e.position, birthYear: e.birthYear,
        hometown: e.hometown, currentTeam: e.currentTeam, playerId: e.playerId, onWaivers: e.onWaivers,
      };
    }),
  }, 300);
});
