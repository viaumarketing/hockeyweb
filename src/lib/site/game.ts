// The game centre's extras: the officials, the season series, and a preview before puck drop.
import 'server-only';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { gameOfficials, officials, venues } from '@/db/schema';
import {
  goalieStatsFor, headToHead, skaterStatsFor, teamStatsFor, type GameRow,
} from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';
import { teamPlace } from './teams';

export interface CrewMember {
  name: string;
  role: string;
  number: string | null;
}

/** The referees and linesmen who worked a game, referees first. */
export async function gameCrew(gameId: number): Promise<CrewMember[]> {
  const rows = await db.select({
    first: officials.firstName, last: officials.lastName, number: officials.number, role: gameOfficials.role, slot: gameOfficials.slot,
  }).from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId))
    .where(eq(gameOfficials.gameId, gameId)).orderBy(asc(gameOfficials.slot));
  const order = (r: string) => (r.startsWith('ref') ? 0 : 1);
  return rows
    .map(r => ({ name: `${r.first} ${r.last}`.trim(), role: r.role, number: r.number, slot: r.slot }))
    .sort((a, b) => order(a.role) - order(b.role) || a.slot - b.slot)
    .map(({ name, role, number }) => ({ name, role, number }));
}

/** Where a game is played: the venue's name and address. */
export async function gameVenue(g: Pick<GameRow, 'venueId' | 'venueName' | 'leagueId'>): Promise<{ name: string; address: string | null } | null> {
  if (g.venueId) {
    const [v] = await db.select().from(venues).where(eq(venues.id, g.venueId)).limit(1);
    if (v && v.leagueId === g.leagueId) return { name: g.venueName || v.name, address: [v.address, v.city].filter(Boolean).join(', ') || null };
  }
  return g.venueName ? { name: g.venueName, address: null } : null;
}

/** The two teams this season, head to head and side by side: for the preview and the series. */
export async function matchup(league: League, g: GameRow) {
  const [series, recH, recA, ts, sk, gs] = await Promise.all([
    headToHead(league, g.seasonId, g.homeTeamId, g.awayTeamId),
    teamPlace(league, g.seasonId, g.homeTeamId),
    teamPlace(league, g.seasonId, g.awayTeamId),
    teamStatsFor(league, g.seasonId),
    skaterStatsFor(league, g.seasonId),
    goalieStatsFor(league, g.seasonId),
  ]);
  const skaters = sk.filter(r => r.position !== 'G' && r.gp > 0);
  const top = (tid: number) => skaters.filter(r => r.teamId === tid).slice(0, 3);
  const goalies = (tid: number) => gs.filter(r => r.teamId === tid && r.gp > 0).sort((a, b) => b.gp - a.gp).slice(0, 2);
  return {
    series,
    home: { place: recH, stats: ts.find(r => r.teamId === g.homeTeamId) ?? null, top: top(g.homeTeamId), goalies: goalies(g.homeTeamId) },
    away: { place: recA, stats: ts.find(r => r.teamId === g.awayTeamId) ?? null, top: top(g.awayTeamId), goalies: goalies(g.awayTeamId) },
  };
}
export type Matchup = Awaited<ReturnType<typeof matchup>>;
