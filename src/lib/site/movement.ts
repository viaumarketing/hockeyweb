// A player's movement for the public player page: draft selections (public drafts), approved trades,
// roster moves (signed, released, moved, called up) and the rights teams hold on published lists.
import 'server-only';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { draftPicks, drafts, listEntries, playerLists, rosterMoves, tradeItems, trades } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';

export type MovementKind = 'draft' | 'trade' | 'release' | 'move' | 'roster';

export interface MovementItem {
  key: string;
  date: string | null;
  kind: MovementKind;
  text: string;
  /**
   * The same sentence for the page's language: an English template ({team}...), its values and the
   * teams to name in it (by id; the page writes their names). In English it reads as `text`.
   */
  say?: MovementSay;
  /** the draft's name */
  sub: string | null;
  seasonId: number | null;
}

export interface MovementSay { text: string; vars: Record<string, string | number>; teams: Record<string, number | null> }

export interface PlayerRight { listId: number; teamId: number; listName: string; listSlug: string }

export interface PlayerMovement { items: MovementItem[]; rights: PlayerRight[] }

export const MOVEMENT_LABEL: Record<MovementKind, string> = { draft: 'Draft', trade: 'Trade', release: 'Release', move: 'Move', roster: 'Roster' };

const teamName = (t: TeamRow | undefined) => (t ? `${t.city} ${t.name}`.trim() : 'a team since deleted');

/** A roster move's sentence as a template: "Released by the {team}". */
function rosterMoveTemplate(kind: string, hasOther: boolean): string {
  if (kind === 'released') return 'Released by the {team}';
  if (kind === 'moved') return hasOther ? 'Moved from the {other} to the {team}' : 'Moved to the {team}';
  if (kind === 'ap') return 'Added by the {team} as an affiliate player (AP)';
  return 'Added to the {team} roster';
}

const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

/** A roster move in a sentence: "Released by the Ironwood Miners". */
export function rosterMoveSentence(kind: string, team: string, other: string | null): string {
  return fill(rosterMoveTemplate(kind, !!other), { team, other: other ?? '' });
}

/** Newest first. */
export function playerMovement(leagueId: number, playerId: number): Promise<PlayerMovement> {
  return cached(`site:movement:${playerId}`, [scopes.league(leagueId)], async () => {
    // a trade moves the player on the roster too: that move is the trade, so it isn't listed twice
    const byTrade = sql`exists (select 1 from ${trades} t join ${tradeItems} i on i.trade_id = t.id
      where t.league_id = ${rosterMoves.leagueId} and t.status = 'approved' and t.effective_date = ${rosterMoves.date}
        and i.kind = 'player' and i.player_id = ${rosterMoves.playerId} and i.to_team_id = ${rosterMoves.teamId})`;
    const [teams, picks, traded, moves, rights] = await Promise.all([
      leagueTeams(leagueId),
      db.select({ id: draftPicks.id, round: draftPicks.round, overall: draftPicks.overall, teamId: draftPicks.teamId, madeAt: draftPicks.madeAt, draft: drafts.name, seasonId: drafts.seasonId })
        .from(draftPicks).innerJoin(drafts, eq(drafts.id, draftPicks.draftId))
        .where(and(eq(drafts.leagueId, leagueId), eq(draftPicks.playerId, playerId), eq(drafts.public, true)))
        .orderBy(asc(draftPicks.madeAt)),
      db.select({ id: tradeItems.id, fromTeamId: tradeItems.fromTeamId, toTeamId: tradeItems.toTeamId, seasonId: trades.seasonId,
        date: sql<string | null>`coalesce(${trades.effectiveDate}, (${trades.decidedAt})::date)::text` })
        .from(tradeItems).innerJoin(trades, eq(trades.id, tradeItems.tradeId))
        .where(and(eq(trades.leagueId, leagueId), eq(trades.status, 'approved'), eq(tradeItems.kind, 'player'), eq(tradeItems.playerId, playerId))),
      db.select({ id: rosterMoves.id, kind: rosterMoves.kind, teamId: rosterMoves.teamId, otherTeamId: rosterMoves.otherTeamId, date: rosterMoves.date, seasonId: rosterMoves.seasonId })
        .from(rosterMoves)
        .where(and(eq(rosterMoves.leagueId, leagueId), eq(rosterMoves.playerId, playerId), inArray(rosterMoves.kind, ['added', 'ap', 'released', 'moved']), sql`not ${byTrade}`))
        .orderBy(asc(rosterMoves.date), asc(rosterMoves.id)),
      db.select({ listId: playerLists.id, teamId: listEntries.teamId, listName: playerLists.name, listSlug: playerLists.slug })
        .from(listEntries).innerJoin(playerLists, eq(playerLists.id, listEntries.listId))
        .where(and(eq(listEntries.leagueId, leagueId), eq(listEntries.playerId, playerId), eq(playerLists.public, true)))
        .orderBy(asc(playerLists.sortOrder), asc(playerLists.name)),
    ]);
    // each sentence once as a template: `text` in English, `say` for the page to write in its language
    const said = (text: string, vars: Record<string, string | number>, ids: Record<string, number | null>) => {
      const names = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, teamName(id == null ? undefined : teams.get(id))]));
      return { text: fill(text, { ...vars, ...names }), say: { text, vars, teams: ids } };
    };
    const items: MovementItem[] = [
      ...picks.map(k => ({
        key: `d${k.id}`, date: k.madeAt ? k.madeAt.toISOString().slice(0, 10) : null, kind: 'draft' as const, seasonId: k.seasonId, sub: k.draft,
        ...said('Selected by the {team} in round {round} (#{overall} overall)', { round: k.round, overall: k.overall }, { team: k.teamId }),
      })),
      ...traded.map(i => ({
        key: `t${i.id}`, date: i.date, kind: 'trade' as const, seasonId: i.seasonId, sub: null,
        ...said('Traded from the {from} to the {to}', {}, { from: i.fromTeamId, to: i.toTeamId }),
      })),
      ...moves.map(m => ({
        key: `m${m.id}`, date: m.date, seasonId: m.seasonId, sub: null,
        kind: (m.kind === 'released' ? 'release' : m.kind === 'moved' ? 'move' : 'roster') as MovementKind,
        ...said(rosterMoveTemplate(m.kind, !!m.otherTeamId), {}, { team: m.teamId, ...(m.otherTeamId ? { other: m.otherTeamId } : {}) }),
      })),
    ];
    items.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
    return { items, rights };
  });
}
