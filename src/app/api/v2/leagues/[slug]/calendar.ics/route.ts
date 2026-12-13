// GET /api/v2/leagues/:slug/calendar.ics?team=&season=: the schedule as a calendar to subscribe to
// (webcal://) in Google, Apple or Outlook calendars. Times are in UTC; calendars show local time.
import { scheduleFor } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiLeague, apiSeason, file, preflight, route } from '@/lib/site/api';
import { buildCalendar } from '@/lib/site/ics';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const teamKey = url.searchParams.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const [games, site] = await Promise.all([scheduleFor(league, season.id, { teamId: team?.id }), leagueAbsoluteUrl(league)]);
  const body = buildCalendar({
    name: team ? `${team.city} ${team.name}` : league.name,
    tz: league.timezone,
    host: new URL(site).host,
    gameUrl: id => `${site}/games/${id}`,
    games: games.map(g => ({
      id: g.id, date: g.date, time: g.time, status: g.status, gameType: g.gameType, gameNumber: g.gameNumber, finalType: g.finalType,
      homeScore: g.homeScore, awayScore: g.awayScore, home: g.home, away: g.away, venue: g.venueName, notes: g.notes, streamUrl: g.streamUrl,
    })),
  });
  return file(body, 'text/calendar; charset=utf-8', 900, `${team?.slug ?? league.slug}.ics`);
});
