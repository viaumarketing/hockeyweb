// GET /api/v2/leagues/:slug/transactions?season=&team=: a season's trades, signings, releases and
// waivers, newest first.
import { leagueTeams } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { moveText } from '@/lib/people/movement-text';
import { involves, seasonTransactions } from '@/lib/people/transactions';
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
  const [all, teams, site] = await Promise.all([seasonTransactions(league, season), leagueTeams(league.id), leagueAbsoluteUrl(league)]);
  const T = (id: number | null | undefined) => { const t = id ? teams.get(id) : null; return t ? teamJson(t) : null; };
  const name = (id: number | null | undefined) => { const t = id ? teams.get(id) : null; return t ? `${t.city} ${t.name}`.trim() : null; };
  const list = team ? all.filter(t => involves(t, team.id)) : all;
  return json({
    season: seasonJson(season),
    transactions: list.map(t => {
      if (t.type === 'trade') {
        return {
          type: 'trade', date: t.date, teams: t.trade.teams.map(x => T(x.teamId)),
          items: t.trade.items.map(i => ({ kind: i.kind, from: T(i.fromTeamId), to: T(i.toTeamId), description: i.description, playerId: i.playerId })),
        };
      }
      if (t.type === 'move') {
        const m = t.move;
        return {
          type: 'move', date: t.date, kind: m.kind, description: moveText(m.kind, name(m.otherTeamId)), team: T(m.teamId), otherTeam: T(m.otherTeamId),
          player: { id: m.player.id, name: `${m.player.firstName} ${m.player.lastName}`.trim(), position: m.player.position, url: `${site}/players/${m.player.id}` },
        };
      }
      const w = t.waiver;
      return {
        type: 'waiver', date: t.date, event: t.event, status: w.status, team: T(w.teamId), claimedBy: t.event === 'claimed' && w.won ? T(w.won.teamId) : null,
        clearsAt: w.clearsAt.toISOString(), player: { id: w.playerId, name: w.name, position: w.position },
      };
    }),
  }, 300);
});
