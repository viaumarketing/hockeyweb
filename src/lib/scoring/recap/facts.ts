// The facts of a final game for its recap: everything the story says, from the game sheet (the
// same gameDetail the game pages show), each team's record or the playoff series after the game,
// and what's next. Nothing about the time of writing goes in except `recent`, fixed when the
// story is first written, so the facts only change when the game does.
import { and, asc, eq, gt, ne, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { games, playoffSeries, shootoutAttempts, teams, venues } from '@/db/schema';
import { daysBetween, localParts } from '@/lib/dates';
import { gameDetail, type GameRow, type PlayerRef } from '@/lib/hockey/queries';
import { periodLengthSec } from '@/lib/hockey/settings';
import type { League } from '@/lib/leagues';
import { milestonePhrase } from '@/lib/hockey/milestones';
import { gameMilestones } from '@/lib/site/milestones';
import type { RecapFacts, RecapNext, RecapPlayer, RecapRecord, RecapSeries, RecapTeam, Side } from './write';

type GameOrder = Pick<GameRow, 'id' | 'date' | 'time'>;
// games in the order they were played
const order = (x: GameOrder) => `${x.date} ${x.time || '99:99'} ${String(x.id).padStart(10, '0')}`;

const team = (t: { id: number; city: string | null; name: string | null; abbr: string | null }): RecapTeam =>
  ({ id: t.id, city: t.city || '', name: t.name || '', abbr: t.abbr || '' });
const who = (p: Pick<PlayerRef, 'id' | 'name' | 'lastName'> | null | undefined): RecapPlayer | null =>
  (p ? { id: p.id, name: p.name, last: p.lastName } : null);

/** A team's record in the season (this game type) through the given game. */
export async function recordThrough(g: GameRow, teamId: number): Promise<RecapRecord> {
  const r: RecapRecord = { w: 0, l: 0, otl: 0, sol: 0, t: 0 };
  const me = order(g);
  const rows = await db.select({
    id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, homeScore: games.homeScore,
    awayScore: games.awayScore, finalType: games.finalType,
  }).from(games).where(and(eq(games.seasonId, g.seasonId), eq(games.gameType, g.gameType), eq(games.status, 'final'),
    or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId))));
  for (const x of rows) {
    if (order(x) > me || x.homeScore == null || x.awayScore == null) continue;
    const mine = x.homeTeamId === teamId ? x.homeScore : x.awayScore;
    const theirs = x.homeTeamId === teamId ? x.awayScore : x.homeScore;
    if (mine > theirs) r.w++;
    else if (mine === theirs) r.t++;
    else if (x.finalType === 'OT') r.otl++;
    else if (x.finalType === 'SO') r.sol++;
    else r.l++;
  }
  return r;
}

/** Wins in the playoff series through the given game. */
export async function seriesThrough(g: GameRow): Promise<RecapSeries | null> {
  if (!g.seriesId) return null;
  const [sr] = await db.select().from(playoffSeries).where(eq(playoffSeries.id, g.seriesId)).limit(1);
  if (!sr || !sr.lowTeamId) return null;
  const me = order(g);
  const wins = { home: 0, away: 0 };
  const rows = await db.select({
    id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
    homeScore: games.homeScore, awayScore: games.awayScore,
  }).from(games).where(and(eq(games.seriesId, sr.id), eq(games.status, 'final')));
  for (const x of rows) {
    if (order(x) > me || x.homeScore == null || x.awayScore == null || x.homeScore === x.awayScore) continue;
    const w = x.homeScore > x.awayScore ? x.homeTeamId : x.awayTeamId;
    if (w === g.homeTeamId) wins.home++;
    else if (w === g.awayTeamId) wins.away++;
  }
  return { bestOf: sr.bestOf, need: Math.ceil(sr.bestOf / 2), round: sr.roundName || '', home: wins.home, away: wins.away };
}

async function nextGame(g: GameRow, teamId: number): Promise<RecapNext | null> {
  const [x] = await db.select({ date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
    .from(games)
    .where(and(eq(games.seasonId, g.seasonId), or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId)), ne(games.id, g.id),
      ne(games.status, 'cancelled'),
      or(gt(games.date, g.date), and(eq(games.date, g.date), sql`coalesce(${games.time}, '23:59:59'::time) > coalesce(${g.time}::time, '23:59:59'::time)`))))
    .orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(1);
  if (!x) return null;
  const oppId = x.homeTeamId === teamId ? x.awayTeamId : x.homeTeamId;
  const [opp] = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(eq(teams.id, oppId)).limit(1);
  return { date: x.date, time: x.time ? x.time.slice(0, 5) : null, home: x.homeTeamId === teamId, opp: opp ? team(opp) : null };
}

/** The facts of a final game (null: not final, or not in this league). madeAt: when the story was first written. */
export async function recapFacts(league: League, gameId: number, madeAt: number = Date.now()): Promise<RecapFacts | null> {
  const d = await gameDetail(league, gameId);
  if (!d || d.game.status !== 'final') return null;
  const g = d.game;
  const N = league.rules.periods.count;
  const side = (teamId: number): Side => (teamId === g.homeTeamId ? 'home' : 'away');

  const goals = d.goals.map(x => ({
    side: side(x.teamId), period: x.period, elapsed: x.elapsed, time: x.time, strength: x.strength || 'EV', en: !!x.emptyNet,
    scorer: who(x.scorer), a1: who(x.a1), a2: who(x.a2),
    n: x.counts.g ?? null, n1: x.counts.a1 ?? null, n2: x.counts.a2 ?? null,
    gwg: !!x.gwg, after: { home: x.homeScore, away: x.awayScore },
  }));
  const goalies = d.goalies.flatMap(r => {
    const player = who(r.player);
    return player ? [{ side: side(r.teamId), player, sa: r.sa, ga: r.ga, sv: r.sv, decision: r.decision ?? null, so: !!r.so }] : [];
  });
  const stars = d.stars.flatMap((x, i) => {
    const player = who(x);
    return x && player ? [{ rank: i + 1, player, side: x.team ? side(x.team.id) : null, g: x.line?.g ?? 0, a: x.line?.a ?? 0 }] : [];
  });

  let shootout: RecapFacts['shootout'] = null;
  if (g.finalType === 'SO') {
    const tries = await db.select().from(shootoutAttempts).where(eq(shootoutAttempts.gameId, g.id)).orderBy(asc(shootoutAttempts.round), asc(shootoutAttempts.id));
    const lineup = new Map(Object.values(d.lineups).flat().map(p => [p.id, p]));
    const last = [...tries].reverse().find(t => t.scored && t.teamId === g.soWinnerTeamId);
    const decider = last?.shooterId ? lineup.get(last.shooterId) : undefined;
    shootout = {
      home: tries.filter(t => t.scored && t.teamId === g.homeTeamId).length,
      away: tries.filter(t => t.scored && t.teamId === g.awayTeamId).length,
      decider: who(decider),
    };
  }

  let venue = g.venueName || '';
  if (!venue && g.venueId) {
    const [v] = await db.select({ name: venues.name }).from(venues).where(eq(venues.id, g.venueId)).limit(1);
    venue = v?.name || '';
  }
  const [records, series, nextHome, nextAway] = await Promise.all([
    g.gameType === 'regular' ? Promise.all([recordThrough(g, g.homeTeamId), recordThrough(g, g.awayTeamId)]) : null,
    g.gameType === 'playoff' ? seriesThrough(g) : null,
    nextGame(g, g.homeTeamId),
    nextGame(g, g.awayTeamId),
  ]);
  const ago = daysBetween(g.date, localParts(madeAt, league.timezone).date);
  const milestones = (await gameMilestones(league, d)).map(m => ({
    player: { id: m.player.id, name: m.player.name, last: m.player.lastName }, side: side(m.teamId), kind: m.kind, label: m.label, phrase: milestonePhrase(m, m.type),
  }));

  return {
    id: g.id, type: g.gameType, final: (g.finalType as RecapFacts['final']) || 'REG',
    date: g.date, time: g.time ? g.time.slice(0, 5) : null, recent: ago >= 0 && ago <= 6, venue, attendance: g.attendance ?? null,
    home: team(d.home), away: team(d.away), score: { home: g.homeScore ?? 0, away: g.awayScore ?? 0 },
    shots: { home: d.shotTotals[g.homeTeamId] || 0, away: d.shotTotals[g.awayTeamId] || 0 },
    pp: { home: d.ppOpp[g.homeTeamId] || 0, away: d.ppOpp[g.awayTeamId] || 0 },
    periodLen: periodLengthSec(1, g.gameType, league.rules), regulation: N,
    goals, goalies, stars, shootout,
    records: records ? { home: records[0], away: records[1] } : null,
    points: { otl: league.rules.points.otl, sol: league.rules.points.sol, shootout: league.rules.periods.shootout },
    series,
    next: { home: nextHome, away: nextAway },
    league: league.shortName || league.name,
    // only when there are some, so the facts of other games (and their hash) stay as they were
    ...(milestones.length ? { milestones } : {}),
  };
}
