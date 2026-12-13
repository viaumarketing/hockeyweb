// Reading drafts: a league's drafts with their progress, one draft found by its slug or id, the
// board (every pick by round and by team, who is on the clock, who is up next), the prospect pool,
// and the picks that are part of a trade. Writes are in office.ts; the rules in logic.ts.
import 'server-only';
import { and, asc, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { draftOrder, draftPicks, draftProspects, drafts, players, tradeItems, trades } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import { words } from '@/lib/text';
import { lastUsedPick, nextPick, pickUsed, picksAfter, secondsLeft } from './logic';

export type DraftRow = typeof drafts.$inferSelect;
export type PickRow = typeof draftPicks.$inferSelect;
export type ProspectRow = typeof draftProspects.$inferSelect;

export interface DraftSummary extends DraftRow {
  /** picks in the draft */
  picks: number;
  /** picks made (a player chosen) */
  made: number;
}

const ORDER = [
  sql`case ${drafts.status} when 'live' then 0 when 'paused' then 1 when 'setup' then 2 else 3 end`,
  sql`coalesce(${drafts.draftAt}, ${drafts.createdAt}) desc`,
  desc(drafts.id),
];

/** A league's drafts, live ones first, then the next ones, then past ones, with how many picks are made. */
export async function leagueDrafts(leagueId: number, o: { publicOnly?: boolean } = {}): Promise<DraftSummary[]> {
  const where = o.publicOnly ? and(eq(drafts.leagueId, leagueId), eq(drafts.public, true)) : eq(drafts.leagueId, leagueId);
  const rows = await db.select().from(drafts).where(where).orderBy(...ORDER);
  if (!rows.length) return [];
  const counts = await db.select({
    draftId: draftPicks.draftId,
    picks: sql<number>`count(*)`.mapWith(Number),
    made: sql<number>`count(*) filter (where ${draftPicks.playerName} is not null or ${draftPicks.playerId} is not null)`.mapWith(Number),
  }).from(draftPicks).where(inArray(draftPicks.draftId, rows.map(r => r.id))).groupBy(draftPicks.draftId);
  const by = new Map(counts.map(c => [c.draftId, c]));
  return rows.map(r => ({ ...r, picks: by.get(r.id)?.picks ?? 0, made: by.get(r.id)?.made ?? 0 }));
}

/** Whether the league's site has a draft to show (the "Draft" link in its menu). */
export function hasPublicDraft(leagueId: number): Promise<boolean> {
  return cached(`drafts:public:${leagueId}`, [scopes.league(leagueId)], async () => {
    const [r] = await db.select({ id: drafts.id }).from(drafts).where(and(eq(drafts.leagueId, leagueId), eq(drafts.public, true))).limit(1);
    return !!r;
  });
}

export async function getDraft(leagueId: number, id: number, ex: Executor = db): Promise<DraftRow | null> {
  const [d] = await ex.select().from(drafts).where(and(eq(drafts.id, id), eq(drafts.leagueId, leagueId))).limit(1);
  return d ?? null;
}

/** A draft by its slug or its id (links use the slug; the API and old links may use the id). */
export async function findDraft(leagueId: number, key: string, o: { publicOnly?: boolean } = {}): Promise<DraftRow | null> {
  let k = String(key ?? '');
  try {
    k = decodeURIComponent(k);
  } catch {
    return null;
  }
  k = k.trim().toLowerCase();
  const conds = [eq(drafts.leagueId, leagueId), ...(o.publicOnly ? [eq(drafts.public, true)] : [])];
  if (/^[a-z0-9-]{1,100}$/.test(k)) {
    const [bySlug] = await db.select().from(drafts).where(and(...conds, eq(drafts.slug, k))).limit(1);
    if (bySlug) return bySlug;
  }
  if (!/^\d{1,9}$/.test(k)) return null;
  const [byId] = await db.select().from(drafts).where(and(...conds, eq(drafts.id, Number(k)))).limit(1);
  return byId ?? null;
}

// ---------------------------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------------------------

export interface BoardPick extends PickRow {
  /** made or passed */
  used: boolean;
  team: TeamRow | null;
  /** the team the pick first belonged to, when it was traded (null when it wasn't) */
  from: TeamRow | null;
}

export interface Board {
  draft: DraftRow;
  picks: BoardPick[];
  rounds: Array<{ round: number; picks: BoardPick[] }>;
  /** each team's picks (the teams of the order first, then teams that got a pick in a trade) */
  byTeam: Array<{ team: TeamRow; picks: BoardPick[] }>;
  /** the order of the first round */
  order: TeamRow[];
  /** the next pick to make: on the clock while the draft runs, first up before it starts */
  current: BoardPick | null;
  upcoming: BoardPick[];
  /** the last picks made or passed, newest first */
  recent: BoardPick[];
  /** what an undo would take back */
  last: BoardPick | null;
  secondsLeft: number | null;
  totals: { picks: number; made: number; passed: number; left: number };
}

/** The whole board of a draft. */
export async function draftBoard(d: DraftRow, now = Date.now()): Promise<Board> {
  const [rows, orderRows, teams] = await Promise.all([
    db.select().from(draftPicks).where(eq(draftPicks.draftId, d.id)).orderBy(asc(draftPicks.overall)),
    db.select().from(draftOrder).where(eq(draftOrder.draftId, d.id)).orderBy(asc(draftOrder.position)),
    leagueTeams(d.leagueId),
  ]);
  const picks: BoardPick[] = rows.map(k => ({
    ...k,
    used: pickUsed(k),
    team: teams.get(k.teamId) ?? null,
    from: k.originalTeamId !== k.teamId ? teams.get(k.originalTeamId) ?? null : null,
  }));
  const rounds = new Map<number, BoardPick[]>();
  for (const k of picks) rounds.set(k.round, [...(rounds.get(k.round) ?? []), k]);
  const order = orderRows.map(r => teams.get(r.teamId)).filter((t): t is TeamRow => !!t);
  const owners = [...order];
  for (const k of picks) if (k.team && !owners.some(t => t.id === k.teamId)) owners.push(k.team);
  const current = d.status === 'complete' ? null : nextPick(picks);
  const made = picks.filter(k => k.playerName != null || k.playerId != null).length;
  const passed = picks.filter(k => k.skipped).length;
  return {
    draft: d,
    picks,
    rounds: [...rounds.entries()].sort((a, b) => a[0] - b[0]).map(([round, ps]) => ({ round, picks: ps })),
    byTeam: owners.map(team => ({ team, picks: picks.filter(k => k.teamId === team.id) })),
    order,
    current,
    upcoming: picksAfter(picks, current, 8),
    recent: picks.filter(k => k.used).sort((a, b) => b.overall - a.overall).slice(0, 5),
    last: lastUsedPick(picks),
    secondsLeft: current && (d.status === 'live' || d.status === 'paused') ? secondsLeft(d, now) : null,
    totals: { picks: picks.length, made, passed, left: picks.length - made - passed },
  };
}

// ---------------------------------------------------------------------------------------------
// Prospects, trades, players
// ---------------------------------------------------------------------------------------------

export interface ProspectView extends ProspectRow {
  /** the pick that took this prospect */
  taken: { overall: number; teamId: number } | null;
}

/** The prospect pool, best ranked first, with the pick that took each one. */
export async function prospectPool(draftId: number): Promise<ProspectView[]> {
  const [rows, used] = await Promise.all([
    db.select().from(draftProspects).where(eq(draftProspects.draftId, draftId))
      .orderBy(sql`${draftProspects.rank} asc nulls last`, asc(draftProspects.lastName), asc(draftProspects.firstName), asc(draftProspects.id)),
    db.select({ overall: draftPicks.overall, teamId: draftPicks.teamId, prospectId: draftPicks.prospectId, playerId: draftPicks.playerId })
      .from(draftPicks).where(and(eq(draftPicks.draftId, draftId), sql`(${draftPicks.prospectId} is not null or ${draftPicks.playerId} is not null)`)),
  ]);
  return rows.map(p => {
    const k = used.find(u => u.prospectId === p.id) ?? (p.playerId ? used.find(u => u.playerId === p.playerId) : undefined);
    return { ...p, taken: k ? { overall: k.overall, teamId: k.teamId } : null };
  });
}

export type TradeState = 'open' | 'approved';

/**
 * The picks of these ids that are part of a trade: 'open' while the trade waits for the teams or
 * the league, 'approved' once it went through.
 */
export async function pickTrades(ex: Executor, pickIds: number[]): Promise<Map<number, TradeState>> {
  const out = new Map<number, TradeState>();
  if (!pickIds.length) return out;
  const rows = await ex.select({ pickId: tradeItems.pickId, status: trades.status }).from(tradeItems)
    .innerJoin(trades, eq(trades.id, tradeItems.tradeId))
    .where(and(inArray(tradeItems.pickId, pickIds), inArray(trades.status, ['pending', 'league', 'approved'])));
  for (const r of rows) {
    if (r.pickId == null) continue;
    if (r.status === 'approved') {
      if (!out.has(r.pickId)) out.set(r.pickId, 'approved');
    } else out.set(r.pickId, 'open');
  }
  return out;
}

export interface PlayerHit {
  id: number;
  firstName: string;
  lastName: string;
  position: string;
  birthdate: string | null;
  hometown: string | null;
}

/** The league's players whose name has these words ("gagne", "marc gag"). */
export async function searchPlayers(leagueId: number, q: string, limit = 12): Promise<PlayerHit[]> {
  const w = words(q);
  if (!w) return [];
  return db.select({
    id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position,
    birthdate: players.birthdate, hometown: players.hometown,
  }).from(players).where(and(eq(players.leagueId, leagueId), ilike(players.searchName, `%${w}%`)))
    .orderBy(asc(players.lastName), asc(players.firstName), asc(players.id)).limit(limit);
}

/** The league's players with exactly this name. */
export async function sameNamePlayers(ex: Executor, leagueId: number, first: string, last: string) {
  const name = words(`${first} ${last}`);
  if (!name) return [];
  return ex.select({ id: players.id, birthdate: players.birthdate }).from(players)
    .where(and(eq(players.leagueId, leagueId), eq(players.searchName, name))).orderBy(asc(players.id));
}
