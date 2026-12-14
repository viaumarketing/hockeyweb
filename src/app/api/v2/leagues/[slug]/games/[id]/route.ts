// GET /api/v2/leagues/:slug/games/:id: one game: the score by period, shots, every goal and
// penalty in order, the goalies, the three stars and, when entered, the lineups. Live games are fresh.
import { decorate, gameDetail, getGame } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiLeague, gameJson, json, personJson, preflight, route, teamJson } from '@/lib/site/api';
import { gameCrew } from '@/lib/site/game';
import { gameOfficial } from '@/lib/site/game-extras';
import { fanVoteJson, gameFanVote } from '@/lib/site/fan-vote';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; id: string }>(async (_url, { slug, id }) => {
  const league = await apiLeague(slug);
  const row = /^\d{1,9}$/.test(id) ? await getGame(Number(id)) : null;
  if (!row || row.leagueId !== league.id || row.autoCancelled) throw new ApiError(404, 'The league has no game with that id.');
  const [d, [g], crew, site, official] = await Promise.all([gameDetail(league, row.id), decorate(league.id, [row]), gameCrew(row.id), leagueAbsoluteUrl(league), gameOfficial(row)]);
  if (!d) throw new ApiError(404, 'The league has no game with that id.');
  // the fans' player of the game, when the league runs the vote: while open only how many voted
  const fanVote = fanVoteJson(await gameFanVote(league, d));
  const regulation = league.rules.periods.count;
  const H = row.homeTeamId;
  const A = row.awayTeamId;
  const side = (tid: number) => ({
    goals: d.scoreByPeriod[tid] ?? {},
    shots: d.shots[tid] ?? {},
    shotTotal: d.shotTotals[tid] ?? null,
    powerPlay: { goals: d.ppGoals[tid] ?? 0, chances: d.ppOpp[tid] ?? 0 },
    pim: d.pim[tid] ?? 0,
  });
  return json({
    game: {
      ...gameJson(g, site, regulation), attendance: row.attendance, notes: row.notes,
      // a final result the league made official: signed by the referee, or approved by the office
      official: !!official, officialAt: official ? official.at.toISOString() : null, officialBy: official ? (official.byReferee ? 'referee' : 'office') : null,
    },
    periods: d.periods.map(p => ({ number: p.n, label: p.label })),
    away: side(A),
    home: side(H),
    goals: d.goals.map(x => ({
      period: x.period, periodLabel: x.periodLabel, time: x.time, team: x.team?.abbr ?? null, strength: x.strength,
      emptyNet: x.emptyNet, gameWinner: x.gwg, scorer: personJson(x.scorer), assists: [x.a1, x.a2].filter(Boolean).map(personJson),
      score: { away: x.awayScore, home: x.homeScore },
    })),
    penalties: d.penalties.map(x => ({
      period: x.period, periodLabel: x.periodLabel, time: x.time, team: x.team?.abbr ?? null, player: personJson(x.player),
      servedBy: personJson(x.servedBy), infraction: x.infraction, minutes: x.pim, note: x.lengthNote,
    })),
    goalies: d.goalies.map(x => ({
      team: x.team?.abbr ?? null, player: personJson(x.player), toi: x.toiText, shotsAgainst: x.sa, goalsAgainst: x.ga,
      saves: x.sv, savePct: x.svPct == null ? null : Math.round(x.svPct * 1000) / 1000, decision: x.decision,
    })),
    stars: d.stars.map((s, i) => (s ? { star: i + 1, player: personJson(s), team: s.team?.abbr ?? null } : null)).filter(Boolean),
    lineups: d.hasLineups ? Object.fromEntries([A, H].map(tid => [tid === H ? 'home' : 'away', (d.lineups[tid] ?? []).map(p => ({
      player: personJson(p), goals: p.g, assists: p.a, points: p.pts, ...(d.hasPim ? { pim: p.pim } : {}),
      ...(d.hasPlusMinus ? { plusMinus: p.pm } : {}), ...(d.hasPlayerShots ? { shots: p.sog } : {}), ...(d.hasToi ? { toi: p.toi } : {}),
      // the counts the league keeps (hits, blocked shots, faceoffs, takeaways, giveaways), under the stats' keys
      ...Object.fromEntries(d.counts.map(c => [c.key, p[c.key]])),
    }))])) : null,
    officials: crew.map(c => ({ name: c.name, role: c.role, number: c.number })),
    teams: { away: teamJson(g.away), home: teamJson(g.home) },
    fanVote,
  }, row.status === 'live' ? 5 : row.status === 'final' ? 600 : 120);
});
