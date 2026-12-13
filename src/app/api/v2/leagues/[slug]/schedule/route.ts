// GET /api/v2/leagues/:slug/schedule?season=&team=&type=&month=&from=&to=&status=&format=csv
import { scheduleFor, type GameType } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiLeague, apiSeason, dayQuery, file, gameJson, json, preflight, route, seasonJson, teamJson } from '@/lib/site/api';
import { scheduleCsv } from '@/lib/site/feeds';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

const TYPES = ['regular', 'playoff', 'exhibition'];
const STATUSES = ['scheduled', 'live', 'final', 'postponed', 'cancelled'];

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const q = url.searchParams;
  const teamKey = q.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const type = q.get('type');
  if (type && !TYPES.includes(type)) throw new ApiError(400, 'type is regular, playoff or exhibition.');
  const status = q.get('status');
  if (status && !STATUSES.includes(status)) throw new ApiError(400, `status is one of ${STATUSES.join(', ')}.`);
  const month = q.get('month');
  if (month && month !== 'all' && !/^\d{4}-\d{2}$/.test(month)) throw new ApiError(400, 'month is written YYYY-MM.');
  let from = dayQuery(url, 'from');
  let to = dayQuery(url, 'to');
  if (month && month !== 'all') {
    from = `${month}-01`;
    to = `${month}-31`;
  }
  const [games, site] = await Promise.all([
    scheduleFor(league, season.id, { teamId: team?.id, gameType: (type as GameType) || undefined, from: from ?? undefined, to: to ?? undefined, status: status ?? undefined }),
    leagueAbsoluteUrl(league),
  ]);
  const live = games.some(g => g.status === 'live');
  if (q.get('format') === 'csv') {
    const name = [league.slug, team?.slug, season.name.replace(/[^\w-]+/g, '-'), 'schedule'].filter(Boolean).join('-');
    return file(scheduleCsv(games, id => `${site}/games/${id}`), 'text/csv; charset=utf-8', live ? 30 : 300, `${name}.csv`, true);
  }
  return json({
    season: seasonJson(season),
    team: team ? teamJson(team) : null,
    games: games.map(g => gameJson(g, site, league.rules.periods.count)),
  }, live ? 15 : 120);
});
