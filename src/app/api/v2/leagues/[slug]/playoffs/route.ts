// GET /api/v2/leagues/:slug/playoffs?season=: the bracket and each series, or before the playoffs
// start, the picture if the regular season ended today.
import { describeFormat, firstRound, normalizeFormat, planPlayoffs, type Seeded } from '@/lib/hockey/playoffs';
import { playoffBracket, standingsFor } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { apiLeague, apiSeason, gameJson, json, preflight, route, seasonJson, teamJson } from '@/lib/site/api';
import { championOf, chasing, seriesStatus, type Series } from '@/lib/site/playoffs';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const format = normalizeFormat(season.playoffFormat);
  const [rounds, sd, site] = await Promise.all([playoffBracket(league, season.id), standingsFor(league, season.id), leagueAbsoluteUrl(league)]);
  const regulation = league.rules.periods.count;
  if (rounds.length) {
    const champion = championOf(rounds);
    const live = rounds.some(r => (r.series as Series[]).some(s => s.games.some(g => g.status === 'live')));
    return json({
      season: seasonJson(season),
      format: describeFormat(format),
      started: true,
      champion: champion ? teamJson(champion) : null,
      rounds: rounds.map(r => ({
        round: r.round,
        name: r.name,
        series: (r.series as Series[]).map(s => ({
          id: s.id ?? null,
          group: s.group ?? null,
          bestOf: s.bestOf ?? null,
          high: s.high ? { team: teamJson(s.high), wins: s.wins[s.high.id] ?? 0 } : null,
          low: s.low ? { team: teamJson(s.low), wins: s.wins[s.low.id] ?? 0 } : null,
          winner: s.winnerTeamId ?? null,
          status: seriesStatus(s),
          games: s.games.map(g => gameJson(g, site, regulation)),
        })),
      })),
    }, live ? 15 : 120);
  }
  const plan = planPlayoffs(sd, format);
  const seeded = (x: Seeded) => ({ seed: x.seed, team: teamJson(x.team), how: x.how, pts: x.row.pts });
  return json({
    season: seasonJson(season),
    format: describeFormat(format),
    started: false,
    rounds: plan.rounds,
    picture: {
      groups: plan.groups.map(g => ({ name: g.name || null, teams: g.teams.map(seeded) })),
      firstRound: firstRound(plan).map(m => ({ group: m.group || null, high: seeded(m.high), low: m.low ? seeded(m.low) : null })),
      chasing: chasing(plan).map(c => ({ team: teamJson(c.team), pts: c.row.pts, behind: c.behind, spot: c.spot, gamesInHand: c.inHand })),
    },
  }, 300);
});
