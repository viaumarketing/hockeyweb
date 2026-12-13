// GET /api/v2/leagues/:slug/scoreboard?date=YYYY-MM-DD: a day's games (today in the league's
// time zone unless asked) with goal scorers, shots, records and stars. Live games are always fresh.
import { todayIn } from '@/lib/dates';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { apiLeague, dayQuery, gameJson, json, preflight, route } from '@/lib/site/api';
import { dayGames } from '@/lib/site/scores';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const today = todayIn(league.timezone);
  const date = dayQuery(url, 'date') ?? today;
  const [games, site] = await Promise.all([dayGames(league, date), leagueAbsoluteUrl(league)]);
  const regulation = league.rules.periods.count;
  const active = games.some(g => g.status === 'live') || (date === today && games.some(g => g.status === 'scheduled'));
  return json({
    date,
    today: date === today,
    games: games.map(g => {
      const name = (tid: number) => (tid === g.homeTeamId ? g.home.abbr : g.away.abbr);
      return {
        ...gameJson(g, site, regulation),
        shots: g.shots,
        scorers: g.scorers.map(s => ({ team: name(s.teamId), text: s.text })),
        records: { away: g.awayRec, home: g.homeRec },
        stars: g.stars,
        video: g.hasVideo ? `${site}/games/${g.id}#video` : null,
      };
    }),
  }, active ? 10 : 300);
});
