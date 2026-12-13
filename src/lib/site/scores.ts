// Scoreboards: a league's games on a day (with goal scorers, shots and records), and every
// league's games on a day for the platform's scoreboard.
import 'server-only';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameEvents, games, videos } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import {
  decorate, leaguePlayers, shotTotalsFor, standingsFor, type ScheduleGame,
} from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';

export interface ScorerLine {
  teamId: number;
  /** "L. Anderson (2), M. Beaulieu" */
  text: string;
}

export interface ScoreGame extends ScheduleGame {
  shots: { home: number; away: number } | null;
  scorers: ScorerLine[];
  homeRec: string | null;
  awayRec: string | null;
  stars: string[];
  hasVideo: boolean;
}

/** Days with games in a league (any season), oldest first. */
export function leagueGameDates(leagueId: number): Promise<string[]> {
  return cached(`dates:${leagueId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.selectDistinct({ d: games.date }).from(games)
      .where(and(eq(games.leagueId, leagueId), eq(games.autoCancelled, false))).orderBy(asc(games.date));
    return rows.map(r => r.d);
  }, 5 * 60_000);
}

/** Days with games in any of these leagues, oldest first. */
export function datesAcross(leagueIds: number[]): Promise<string[]> {
  if (!leagueIds.length) return Promise.resolve([]);
  const ids = [...leagueIds].sort((a, b) => a - b);
  return cached(`dates:all:${ids.join(',')}`, [scopes.platform(), ...ids.map(scopes.league)], async () => {
    const rows = await db.selectDistinct({ d: games.date }).from(games)
      .where(and(inArray(games.leagueId, ids), eq(games.autoCancelled, false))).orderBy(asc(games.date));
    return rows.map(r => r.d);
  }, 5 * 60_000);
}

const record = (r: { w: number; l: number; otl: number; sol: number; t: number } | undefined) =>
  (r ? `${r.w}-${r.l}-${r.otl + r.sol}${r.t ? `-${r.t}` : ''}` : null);

/** Fill in what a scoreboard card shows beyond the score: scorers, shots, records, stars, video. */
export async function withExtras(league: League, list: ScheduleGame[]): Promise<ScoreGame[]> {
  if (!list.length) return [];
  const played = list.filter(g => g.status === 'live' || g.status === 'final').map(g => g.id);
  const seasonIds = [...new Set(list.map(g => g.seasonId))];
  const [shots, goalRows, pm, standings, vids] = await Promise.all([
    shotTotalsFor(played),
    played.length
      ? db.select({ gameId: gameEvents.gameId, teamId: gameEvents.teamId, playerId: gameEvents.playerId, period: gameEvents.period, elapsed: gameEvents.elapsed })
        .from(gameEvents).where(and(inArray(gameEvents.gameId, played), eq(gameEvents.type, 'goal')))
        .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id))
      : Promise.resolve([]),
    leaguePlayers(league.id),
    Promise.all(seasonIds.map(sid => standingsFor(league, sid).then(sd => [sid, sd] as const))),
    db.select({ gameId: videos.gameId }).from(videos)
      .where(and(inArray(videos.gameId, list.map(g => g.id)), eq(videos.hidden, false), ne(videos.status, 'error'))),
  ]);
  const recs = new Map<string, string | null>();
  for (const [sid, sd] of standings) for (const r of sd.rows) recs.set(`${sid}:${r.team.id}`, record(r));
  const withVideo = new Set(vids.map(v => v.gameId));
  return list.map(g => {
    const mine = goalRows.filter(e => e.gameId === g.id);
    const scorers: ScorerLine[] = [];
    for (const tid of [g.awayTeamId, g.homeTeamId]) {
      const counts = new Map<string, number>();
      for (const e of mine) {
        if (e.teamId !== tid) continue;
        const name = (e.playerId && pm.get(e.playerId)?.short) || 'Unassisted';
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      if (counts.size) scorers.push({ teamId: tid, text: [...counts].map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', ') });
    }
    const hs = shots.get(`${g.id}:${g.homeTeamId}`);
    const as = shots.get(`${g.id}:${g.awayTeamId}`);
    const stars = g.status === 'final'
      ? [g.star1Id, g.star2Id, g.star3Id].map(id => (id ? pm.get(id)?.short : null)).filter((x): x is string => !!x)
      : [];
    return {
      ...g,
      shots: hs != null || as != null ? { home: hs ?? 0, away: as ?? 0 } : null,
      scorers,
      homeRec: g.gameType === 'regular' ? recs.get(`${g.seasonId}:${g.homeTeamId}`) ?? null : null,
      awayRec: g.gameType === 'regular' ? recs.get(`${g.seasonId}:${g.awayTeamId}`) ?? null : null,
      stars,
      hasVideo: withVideo.has(g.id),
    };
  });
}

/** A league's games on a day, live ones worked out fresh. */
export async function dayGames(league: League, date: string): Promise<ScoreGame[]> {
  const rows = await db.select().from(games)
    .where(and(eq(games.leagueId, league.id), eq(games.date, date), eq(games.autoCancelled, false)))
    .orderBy(asc(games.time), asc(games.id));
  return withExtras(league, await decorate(league.id, rows));
}

/** How many games each league has live right now. */
export async function liveCounts(leagueIds: number[]): Promise<Map<number, number>> {
  const m = new Map<number, number>();
  if (!leagueIds.length) return m;
  const rows = await db.select({ leagueId: games.leagueId, n: sql<number>`count(*)::int` }).from(games)
    .where(and(inArray(games.leagueId, leagueIds), eq(games.status, 'live'))).groupBy(games.leagueId);
  for (const r of rows) m.set(r.leagueId, r.n);
  return m;
}

/** Every listed league's games on a day: live first, then by start time. */
export async function platformDay(leagues: League[], date: string): Promise<{ league: League; games: ScoreGame[] }[]> {
  if (!leagues.length) return [];
  const rows = await db.select().from(games)
    .where(and(inArray(games.leagueId, leagues.map(l => l.id)), eq(games.date, date), eq(games.autoCancelled, false)))
    .orderBy(asc(games.startsAt), asc(games.time), asc(games.id));
  const out: { league: League; games: ScoreGame[] }[] = [];
  for (const league of leagues) {
    const mine = rows.filter(g => g.leagueId === league.id);
    if (!mine.length) continue;
    const list = await withExtras(league, await decorate(league.id, mine));
    out.push({ league, games: list });
  }
  const rank = (s: string) => (s === 'live' ? 0 : s === 'scheduled' ? 1 : s === 'final' ? 2 : 3);
  for (const g of out) g.games.sort((a, b) => rank(a.status) - rank(b.status));
  // leagues with live games first, then the platform's order
  return out.sort((a, b) => Number(b.games.some(g => g.status === 'live')) - Number(a.games.some(g => g.status === 'live')));
}
