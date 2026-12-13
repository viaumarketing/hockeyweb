// The league's transactions, as the league site shows them: approved trades, signings, call-ups and
// releases (the roster moves the office records), and waivers of the lists the league makes public.
// A player moving in a trade is told by the trade, so those roster moves aren't listed again.
import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { players, rosterMoves, tradeItems, trades } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { localParts } from '@/lib/dates';
import type { League, SeasonRow } from '@/lib/leagues';
import { leagueTrades, type TradeView } from './trades';
import { leagueWaivers, type WaiverView } from './waivers';

export interface MoveLine {
  id: number;
  date: string;
  kind: string;
  teamId: number;
  otherTeamId: number | null;
  player: { id: number; firstName: string; lastName: string; position: string | null; photoKey: string | null };
}

/** Roster moves, newest first; without the moves trades made (skipTrades). */
export async function rosterMoveLines(leagueId: number, o: { seasonId?: number | null; teamId?: number | null; limit?: number; skipTrades?: boolean } = {}): Promise<MoveLine[]> {
  const byTrade = sql`exists (select 1 from ${trades} t join ${tradeItems} i on i.trade_id = t.id
    where t.league_id = ${rosterMoves.leagueId} and t.status = 'approved' and t.effective_date = ${rosterMoves.date}
      and i.kind = 'player' and i.player_id = ${rosterMoves.playerId} and i.to_team_id = ${rosterMoves.teamId})`;
  const rows = await db.select({
    id: rosterMoves.id, date: rosterMoves.date, kind: rosterMoves.kind, teamId: rosterMoves.teamId, otherTeamId: rosterMoves.otherTeamId,
    pid: players.id, first: players.firstName, last: players.lastName, position: players.position, photoKey: players.photoKey,
  }).from(rosterMoves).innerJoin(players, eq(players.id, rosterMoves.playerId))
    .where(and(
      eq(rosterMoves.leagueId, leagueId),
      o.seasonId ? eq(rosterMoves.seasonId, o.seasonId) : undefined,
      o.teamId ? sql`(${rosterMoves.teamId} = ${o.teamId} or ${rosterMoves.otherTeamId} = ${o.teamId})` : undefined,
      o.skipTrades ? sql`not ${byTrade}` : undefined,
      inArray(rosterMoves.kind, ['added', 'ap', 'released', 'moved']),
    ))
    .orderBy(desc(rosterMoves.date), desc(rosterMoves.id)).limit(o.limit ?? 1000);
  return rows.map(r => ({
    id: r.id, date: r.date, kind: r.kind, teamId: r.teamId, otherTeamId: r.otherTeamId,
    player: { id: r.pid, firstName: r.first, lastName: r.last, position: r.position, photoKey: r.photoKey },
  }));
}

export type Transaction =
  | { type: 'trade'; key: string; date: string; trade: TradeView }
  | { type: 'move'; key: string; date: string; move: MoveLine }
  | { type: 'waiver'; key: string; date: string; waiver: WaiverView; event: 'placed' | 'claimed' | 'cleared' };

/** Everything of a season, newest first. */
export function seasonTransactions(league: League, season: SeasonRow): Promise<Transaction[]> {
  return cached(`people:transactions:${league.id}:${season.id}`, [scopes.league(league.id)], async () => {
    const [tr, moves, ws] = await Promise.all([
      leagueTrades(league.id, { statuses: ['approved'], seasonId: season.id, limit: 500 }),
      rosterMoveLines(league.id, { seasonId: season.id, skipTrades: true }),
      leagueWaivers(league.id, { statuses: ['on', 'decide', 'claimed', 'cleared'], publicOnly: true, limit: 500 }),
    ]);
    const day = (d: Date) => localParts(d, league.timezone).date;
    const inSeason = (w: WaiverView) => w.seasonId === season.id || (!w.seasonId && !!season.startDate && day(w.placedAt) >= season.startDate);
    const out: Transaction[] = [
      ...tr.map(t => ({ type: 'trade' as const, key: `t${t.id}`, date: t.effectiveDate ?? day(t.decidedAt ?? t.createdAt), trade: t })),
      ...moves.map(m => ({ type: 'move' as const, key: `m${m.id}`, date: m.date, move: m })),
      ...ws.filter(inSeason).map(w => {
        const event = w.status === 'claimed' ? 'claimed' as const : w.status === 'cleared' ? 'cleared' as const : 'placed' as const;
        return { type: 'waiver' as const, key: `w${w.id}`, date: day(event === 'placed' ? w.placedAt : w.endedAt ?? w.placedAt), waiver: w, event };
      }),
    ];
    return out.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
  });
}

/** Whether a transaction involves a team. */
export function involves(t: Transaction, teamId: number): boolean {
  if (t.type === 'trade') return t.trade.teams.some(x => x.teamId === teamId);
  if (t.type === 'move') return t.move.teamId === teamId || t.move.otherTeamId === teamId;
  return t.waiver.teamId === teamId || t.waiver.won?.teamId === teamId;
}
