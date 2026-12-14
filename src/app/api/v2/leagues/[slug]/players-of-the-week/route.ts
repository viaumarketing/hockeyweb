// GET /api/v2/leagues/:slug/players-of-the-week?period=month&season=: the league's approved players
// of the week (or month) for a season, newest first: the forward, defenceman, rookie and goalie of
// each week or month, with the numbers that earned it.
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, absolute, apiLeague, apiSeason, json, preflight, route, seasonJson } from '@/lib/site/api';
import { starsOn } from '@/lib/people/star-rules';
import { approvedStars } from '@/lib/people/stars';
import { mediaUrl } from '@/lib/storage-url';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const period = url.searchParams.get('period') === 'month' ? 'month' : 'week';
  if (!starsOn(league, period)) throw new ApiError(404, `The league doesn’t name players of the ${period}.`);
  const season = await apiSeason(league, url);
  const [list, site] = await Promise.all([approvedStars(league, period, season.id), leagueAbsoluteUrl(league)]);
  return json({
    season: seasonJson(season),
    period,
    periods: list.map(p => ({
      start: p.start, end: p.end, name: p.name,
      picks: p.picks.map(x => ({
        slot: x.slot,
        player: { id: x.playerId, name: x.name, firstName: x.firstName, lastName: x.lastName, position: x.position, number: x.number, photo: absolute(mediaUrl(x.photoKey)), url: `${site}/players/${x.playerId}` },
        team: x.team ? { id: x.team.id, slug: x.team.slug, city: x.team.city, name: x.team.name, abbr: x.team.abbr, logo: absolute(mediaUrl(x.team.logoKey)) } : null,
        stats: x.line,
      })),
    })),
  }, 300);
});
