// Trades between two or more teams: players, draft picks, list rights and anything else (future
// considerations). The office records a trade the teams agreed on, or sends it to the teams to
// answer; approving it moves every player (their roster entries, roster moves, list rights and the
// rest of any suspension) and every pick and right on its effective date. What approving changed is
// kept with the trade, so the league can undo it while nothing has moved since.
import 'server-only';
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import {
  draftPicks, drafts, listEntries, playerLists, players, rosterEntries, rosterMoves, seasons, suspensionMoves,
  tradeItems, trades, tradeTeams, users, waivers,
} from '@/db/schema';
import { audited, type Office as PeopleOffice } from './context';
import { leagueSuspensions } from './discipline';
import { OPEN_WAIVER, pickLabel, playerItemText } from './movement-text';

const OFF = ['released', 'traded'];

export type TradeRow = typeof trades.$inferSelect;
export type TradeItemRow = typeof tradeItems.$inferSelect;

/** What approving a trade changed. */
export interface Executed {
  date: string;
  seasonId: number;
  rosters: Array<{ id: number; created?: boolean; before?: { status: string; letter: string | null; number: string | null } }>;
  moves: number[];
  picks: Array<{ id: number; teamId: number }>;
  entries: Array<{ id: number; teamId: number }>;
  suspensionMoves: Array<{ suspensionId: number; fromDate: string }>;
}

export class TradeError extends Error {}

export async function currentSeasonId(leagueId: number): Promise<number | null> {
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
  return s?.id ?? null;
}

// ---- What a team can trade ----

export interface Assets {
  players: Array<{ id: number; label: string; number: string | null; status: string }>;
  picks: Array<{ id: number; label: string }>;
  entries: Array<{ id: number; label: string }>;
}

export async function teamAssets(leagueId: number, seasonId: number | null, teamIds: number[], abbr: (id: number) => string): Promise<Map<number, Assets>> {
  const out = new Map<number, Assets>(teamIds.map(t => [t, { players: [], picks: [], entries: [] }]));
  if (!teamIds.length) return out;
  const [ro, pk, en] = await Promise.all([
    seasonId ? db.select({
      teamId: rosterEntries.teamId, id: players.id, first: players.firstName, last: players.lastName, position: players.position,
      number: rosterEntries.number, status: rosterEntries.status,
    }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), inArray(rosterEntries.teamId, teamIds), notInArray(rosterEntries.status, OFF)))
      .orderBy(asc(players.lastName), asc(players.firstName)) : [],
    db.select({ id: draftPicks.id, teamId: draftPicks.teamId, originalTeamId: draftPicks.originalTeamId, round: draftPicks.round, overall: draftPicks.overall, draftName: drafts.name })
      .from(draftPicks).innerJoin(drafts, eq(drafts.id, draftPicks.draftId))
      .where(and(eq(drafts.leagueId, leagueId), inArray(draftPicks.teamId, teamIds), isNull(draftPicks.playerName), isNull(draftPicks.playerId), eq(draftPicks.skipped, false), ne(drafts.status, 'complete')))
      .orderBy(asc(drafts.id), asc(draftPicks.overall)),
    db.select({
      id: listEntries.id, teamId: listEntries.teamId, listName: playerLists.name, first: sql<string>`coalesce(${players.firstName}, ${listEntries.firstName})`,
      last: sql<string>`coalesce(${players.lastName}, ${listEntries.lastName})`,
    }).from(listEntries).innerJoin(playerLists, eq(playerLists.id, listEntries.listId)).leftJoin(players, eq(players.id, listEntries.playerId))
      .where(and(eq(listEntries.leagueId, leagueId), inArray(listEntries.teamId, teamIds),
        sql`not exists (select 1 from ${waivers} w where w.entry_id = ${listEntries.id} and w.status in ('on', 'decide'))`))
      .orderBy(asc(playerLists.sortOrder), asc(playerLists.name), sql`2`),
  ]);
  for (const r of ro) out.get(r.teamId)?.players.push({ id: r.id, label: playerItemText({ position: r.position, firstName: r.first, lastName: r.last }), number: r.number, status: r.status });
  for (const p of pk) out.get(p.teamId)?.picks.push({ id: p.id, label: pickLabel(p, abbr) });
  for (const e of en) out.get(e.teamId)?.entries.push({ id: e.id, label: `Rights to ${e.first} ${e.last} (${e.listName})` });
  return out;
}

// ---- Reading ----

export interface TradeView extends TradeRow {
  teams: Array<{ teamId: number; status: string; decidedAt: Date | null; decidedByName: string | null }>;
  items: TradeItemRow[];
  createdByName: string | null;
  decidedByName: string | null;
}

async function decorate(rows: TradeRow[]): Promise<TradeView[]> {
  if (!rows.length) return [];
  const ids = rows.map(t => t.id);
  const userIds = [...new Set(rows.flatMap(t => [t.createdBy, t.decidedBy]).filter((x): x is number => !!x))];
  const [sides, items, people] = await Promise.all([
    db.select({ tradeId: tradeTeams.tradeId, teamId: tradeTeams.teamId, status: tradeTeams.status, decidedAt: tradeTeams.decidedAt, decidedByName: users.name })
      .from(tradeTeams).leftJoin(users, eq(users.id, tradeTeams.decidedBy)).where(inArray(tradeTeams.tradeId, ids)).orderBy(asc(tradeTeams.teamId)),
    db.select().from(tradeItems).where(inArray(tradeItems.tradeId, ids)).orderBy(asc(tradeItems.id)),
    userIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [],
  ]);
  const name = new Map(people.map(u => [u.id, u.name]));
  return rows.map(t => ({
    ...t,
    teams: sides.filter(s => s.tradeId === t.id),
    items: items.filter(i => i.tradeId === t.id),
    createdByName: t.createdBy ? name.get(t.createdBy) ?? null : null,
    decidedByName: t.decidedBy ? name.get(t.decidedBy) ?? null : null,
  }));
}

export async function getTrade(leagueId: number, id: number): Promise<TradeView | null> {
  const [t] = await db.select().from(trades).where(and(eq(trades.id, id), eq(trades.leagueId, leagueId))).limit(1);
  return t ? (await decorate([t]))[0] : null;
}

export async function leagueTrades(leagueId: number, o: { statuses?: string[]; teamId?: number | null; seasonId?: number | null; limit?: number } = {}): Promise<TradeView[]> {
  const where = [eq(trades.leagueId, leagueId)];
  if (o.statuses?.length) where.push(inArray(trades.status, o.statuses));
  if (o.seasonId) where.push(eq(trades.seasonId, o.seasonId));
  if (o.teamId) where.push(sql`exists (select 1 from ${tradeTeams} x where x.trade_id = ${trades.id} and x.team_id = ${o.teamId})`);
  const rows = await db.select().from(trades).where(and(...where))
    .orderBy(desc(sql`coalesce(${trades.effectiveDate}::timestamptz, ${trades.decidedAt}, ${trades.createdAt})`), desc(trades.id)).limit(o.limit ?? 200);
  return decorate(rows);
}

export async function tradeCounts(leagueId: number): Promise<Record<string, number>> {
  const rows = await db.select({ status: trades.status, n: sql<number>`count(*)`.mapWith(Number) }).from(trades).where(eq(trades.leagueId, leagueId)).groupBy(trades.status);
  return Object.fromEntries(rows.map(r => [r.status, r.n]));
}

// ---- Checking and moving ----

export interface ItemInput { kind: 'player' | 'pick' | 'list' | 'other'; fromTeamId: number; toTeamId: number; playerId?: number; pickId?: number; entryId?: number; description?: string }

/** What an item is, checked against what its team holds now; throws a TradeError when it doesn't hold it. */
export async function describeItem(ex: Tx | typeof db, leagueId: number, seasonId: number | null, i: ItemInput, abbr: (id: number) => string): Promise<string> {
  if (i.kind === 'player') {
    const [p] = seasonId ? await ex.select({ first: players.firstName, last: players.lastName, position: players.position }).from(rosterEntries)
      .innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, i.fromTeamId),
        eq(rosterEntries.playerId, i.playerId ?? 0), notInArray(rosterEntries.status, OFF))).limit(1) : [];
    if (!p) throw new TradeError(`${abbr(i.fromTeamId)} no longer has that player on its roster.`);
    return playerItemText({ position: p.position, firstName: p.first, lastName: p.last });
  }
  if (i.kind === 'pick') {
    const [k] = await ex.select({ teamId: draftPicks.teamId, originalTeamId: draftPicks.originalTeamId, round: draftPicks.round, overall: draftPicks.overall,
      used: sql<boolean>`${draftPicks.playerName} is not null or ${draftPicks.playerId} is not null or ${draftPicks.skipped}`, status: drafts.status, draftName: drafts.name })
      .from(draftPicks).innerJoin(drafts, eq(drafts.id, draftPicks.draftId)).where(and(eq(draftPicks.id, i.pickId ?? 0), eq(drafts.leagueId, leagueId))).limit(1);
    if (!k || k.teamId !== i.fromTeamId) throw new TradeError(`${abbr(i.fromTeamId)} no longer owns that draft pick.`);
    if (k.used || k.status === 'complete') throw new TradeError(`That pick (${pickLabel(k, abbr)}) has been used.`);
    return pickLabel(k, abbr);
  }
  if (i.kind === 'list') {
    const [e] = await ex.select({ teamId: listEntries.teamId, listName: playerLists.name, first: sql<string>`coalesce(${players.firstName}, ${listEntries.firstName})`,
      last: sql<string>`coalesce(${players.lastName}, ${listEntries.lastName})` })
      .from(listEntries).innerJoin(playerLists, eq(playerLists.id, listEntries.listId)).leftJoin(players, eq(players.id, listEntries.playerId))
      .where(and(eq(listEntries.id, i.entryId ?? 0), eq(listEntries.leagueId, leagueId))).limit(1);
    if (!e || e.teamId !== i.fromTeamId) throw new TradeError(`${abbr(i.fromTeamId)} no longer holds those rights.`);
    const [w] = await ex.select({ id: waivers.id }).from(waivers).where(and(eq(waivers.entryId, i.entryId ?? 0), inArray(waivers.status, OPEN_WAIVER))).limit(1);
    if (w) throw new TradeError(`${e.first} ${e.last} is on waivers, so those rights can’t be traded.`);
    return `Rights to ${e.first} ${e.last} (${e.listName})`;
  }
  const d = String(i.description ?? '').trim();
  if (!d) throw new TradeError('Describe the other item (future considerations, for example).');
  return d.slice(0, 300);
}

/** Players serving or about to serve a suspension, by player: the team it is served with now. */
export async function servingTeams(leagueId: number): Promise<Map<number, { suspensionId: number; teamId: number }>> {
  const m = new Map<number, { suspensionId: number; teamId: number }>();
  for (const s of await leagueSuspensions(leagueId)) {
    if (s.current && s.playerId && !m.has(s.playerId)) m.set(s.playerId, { suspensionId: s.id, teamId: s.servingTeamId });
  }
  return m;
}

/** Make every move of an approved trade. Items are checked again first: nothing moves if one is no longer valid. */
export async function executeTrade(
  tx: Tx, leagueId: number, seasonId: number, items: TradeItemRow[], date: string, userId: number,
  serving: Map<number, { suspensionId: number; teamId: number }>, abbr: (id: number) => string,
): Promise<Executed> {
  for (const i of items) await describeItem(tx, leagueId, seasonId, { ...i, kind: i.kind as ItemInput['kind'], playerId: i.playerId ?? undefined, pickId: i.pickId ?? undefined, entryId: i.entryId ?? undefined }, abbr);
  const ex: Executed = { date, seasonId, rosters: [], moves: [], picks: [], entries: [], suspensionMoves: [] };
  for (const i of items) {
    if (i.kind === 'player' && i.playerId) {
      const [old] = await tx.select().from(rosterEntries).where(and(eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, i.fromTeamId),
        eq(rosterEntries.playerId, i.playerId), notInArray(rosterEntries.status, OFF))).limit(1);
      ex.rosters.push({ id: old.id, before: { status: old.status, letter: old.letter, number: old.number } });
      await tx.update(rosterEntries).set({ status: 'traded', letter: null }).where(eq(rosterEntries.id, old.id));
      const taken = old.number ? (await tx.select({ id: rosterEntries.id }).from(rosterEntries).where(and(eq(rosterEntries.seasonId, seasonId),
        eq(rosterEntries.teamId, i.toTeamId), eq(rosterEntries.number, old.number), notInArray(rosterEntries.status, OFF), ne(rosterEntries.playerId, i.playerId))).limit(1)).length > 0 : false;
      const status = old.status === 'ap' ? 'ap' : 'active';
      const [there] = await tx.select().from(rosterEntries).where(and(eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, i.toTeamId), eq(rosterEntries.playerId, i.playerId))).limit(1);
      if (there) {
        ex.rosters.push({ id: there.id, before: { status: there.status, letter: there.letter, number: there.number } });
        await tx.update(rosterEntries).set({ status, number: taken ? there.number : old.number ?? there.number }).where(eq(rosterEntries.id, there.id));
      } else {
        const [n] = await tx.insert(rosterEntries).values({ leagueId, seasonId, teamId: i.toTeamId, playerId: i.playerId, number: taken ? null : old.number, status }).returning({ id: rosterEntries.id });
        ex.rosters.push({ id: n.id, created: true });
      }
      const [mv] = await tx.insert(rosterMoves).values({ leagueId, seasonId, teamId: i.toTeamId, playerId: i.playerId, kind: 'moved', otherTeamId: i.fromTeamId, date, createdBy: userId })
        .returning({ id: rosterMoves.id });
      ex.moves.push(mv.id);
      // the player's rights held by the old team go with him (not rights on waivers)
      const rights = await tx.select({ id: listEntries.id }).from(listEntries).where(and(eq(listEntries.leagueId, leagueId), eq(listEntries.playerId, i.playerId), eq(listEntries.teamId, i.fromTeamId),
        sql`not exists (select 1 from ${waivers} w where w.entry_id = ${listEntries.id} and w.status in ('on', 'decide'))`));
      for (const r of rights) {
        ex.entries.push({ id: r.id, teamId: i.fromTeamId });
        await tx.update(listEntries).set({ teamId: i.toTeamId }).where(eq(listEntries.id, r.id));
      }
      // so does the rest of a suspension he is serving
      const s = serving.get(i.playerId);
      if (s && s.teamId === i.fromTeamId) {
        const done = await tx.insert(suspensionMoves).values({ suspensionId: s.suspensionId, teamId: i.toTeamId, fromDate: date }).onConflictDoNothing().returning({ id: suspensionMoves.suspensionId });
        if (done.length) ex.suspensionMoves.push({ suspensionId: s.suspensionId, fromDate: date });
      }
    } else if (i.kind === 'pick' && i.pickId) {
      ex.picks.push({ id: i.pickId, teamId: i.fromTeamId });
      await tx.update(draftPicks).set({ teamId: i.toTeamId }).where(eq(draftPicks.id, i.pickId));
    } else if (i.kind === 'list' && i.entryId) {
      ex.entries.push({ id: i.entryId, teamId: i.fromTeamId });
      await tx.update(listEntries).set({ teamId: i.toTeamId }).where(eq(listEntries.id, i.entryId));
    }
  }
  return ex;
}

/** Why an approved trade can't be undone (something moved since), or null. */
export async function undoProblem(ex: Tx | typeof db, t: TradeView, done: Executed): Promise<string | null> {
  const ids = done.rosters.map(r => r.id);
  const rows = ids.length ? await ex.select({ id: rosterEntries.id, teamId: rosterEntries.teamId, playerId: rosterEntries.playerId, status: rosterEntries.status }).from(rosterEntries).where(inArray(rosterEntries.id, ids)) : [];
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const r of done.rosters) {
    const now = byId.get(r.id);
    const gaveUp = r.before && !OFF.includes(r.before.status) && t.items.some(i => i.kind === 'player' && i.playerId === now?.playerId && i.fromTeamId === now?.teamId);
    if (!now) return 'A roster entry this trade made is gone.';
    if (gaveUp ? now.status !== 'traded' : OFF.includes(now.status)) return 'A player in this trade has moved since. Undo that first, or fix the rosters by hand.';
  }
  if (done.picks.length) {
    const ps = await ex.select({ id: draftPicks.id, teamId: draftPicks.teamId, used: sql<boolean>`${draftPicks.playerName} is not null or ${draftPicks.playerId} is not null or ${draftPicks.skipped}` })
      .from(draftPicks).where(inArray(draftPicks.id, done.picks.map(p => p.id)));
    for (const p of done.picks) {
      const now = ps.find(x => x.id === p.id);
      const item = t.items.find(i => i.pickId === p.id);
      if (!now || now.used || (item && now.teamId !== item.toTeamId)) return 'A pick in this trade has been used or traded again since.';
    }
  }
  if (done.entries.length) {
    const es = await ex.select({ id: listEntries.id, teamId: listEntries.teamId }).from(listEntries).where(inArray(listEntries.id, done.entries.map(e => e.id)));
    if (es.length !== done.entries.length) return 'Rights in this trade have been released since.';
  }
  return null;
}

/** Put back what approving the trade changed. */
export async function revertTrade(tx: Tx, done: Executed): Promise<void> {
  for (const r of [...done.rosters].reverse()) {
    if (r.created) await tx.delete(rosterEntries).where(eq(rosterEntries.id, r.id));
    else if (r.before) await tx.update(rosterEntries).set(r.before).where(eq(rosterEntries.id, r.id));
  }
  if (done.moves.length) await tx.delete(rosterMoves).where(inArray(rosterMoves.id, done.moves));
  for (const p of done.picks) await tx.update(draftPicks).set({ teamId: p.teamId }).where(eq(draftPicks.id, p.id));
  for (const e of done.entries) await tx.update(listEntries).set({ teamId: e.teamId }).where(eq(listEntries.id, e.id));
  for (const s of done.suspensionMoves) {
    await tx.delete(suspensionMoves).where(and(eq(suspensionMoves.suspensionId, s.suspensionId), eq(suspensionMoves.fromDate, s.fromDate)));
  }
}

export function readExecuted(v: unknown): Executed | null {
  if (!v || typeof v !== 'object') return null;
  const e = v as Executed;
  return typeof e.date === 'string' && Array.isArray(e.rosters)
    ? { ...e, moves: e.moves ?? [], picks: e.picks ?? [], entries: e.entries ?? [], suspensionMoves: e.suspensionMoves ?? [] } : null;
}

// ---- Proposing and answering ----
// A team manager proposes a trade for their own team: their side is accepted as they send it, the
// other teams' managers accept or turn it down, and once every team accepts it waits for the league,
// which approves it (executeTrade) or turns it down. The office can also send a trade for the teams.

/** Who acts: the league's admins for every team, a team manager for their own teams. */
export interface TradeOffice extends PeopleOffice {
  isAdmin: boolean;
  teamIds: number[];
}

export type TradeResult = { ok: string; id: number } | { error: string };

const manages = (o: TradeOffice, teamId: number | null | undefined) => !!teamId && (o.isAdmin || o.teamIds.includes(teamId));

/**
 * Send a trade to the teams to answer. byTeamId is the team proposing it (a team manager's own):
 * its side, and any other side the same person runs, is accepted at once. The office sends it for
 * the teams with byTeamId null. Every item is checked against what its team holds now.
 */
export async function proposeTrade(
  o: TradeOffice, d: { teamIds: number[]; items: ItemInput[]; notes: string | null }, byTeamId: number | null, abbr: (id: number) => string,
): Promise<TradeResult> {
  if (!o.isAdmin) {
    if (!byTeamId || !manages(o, byTeamId)) return { error: 'Pick your team: a trade is proposed for a team you run.' };
  }
  if (byTeamId && !d.teamIds.includes(byTeamId)) return { error: 'Your team has to be in the trade.' };
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId && d.items.some(i => i.kind === 'player')) return { error: 'Players move between this season’s rosters: there is no current season yet.' };
  const now = new Date();
  // the proposing team, and every other team in it this person runs, agree as they send it
  const agreed = new Set(byTeamId ? d.teamIds.filter(t => t === byTeamId || (!o.isAdmin && o.teamIds.includes(t))) : []);
  try {
    const id = await audited(o, 'movement/trades', async tx => {
      const described = [];
      for (const i of d.items) described.push({ ...i, description: await describeItem(tx, o.league.id, seasonId, i, abbr) });
      const [t] = await tx.insert(trades).values({
        leagueId: o.league.id, status: agreed.size === d.teamIds.length ? 'league' : 'pending', seasonId, proposedByTeamId: byTeamId,
        createdBy: o.viewer.id, notes: d.notes,
      }).returning({ id: trades.id });
      await tx.insert(tradeTeams).values(d.teamIds.map(teamId => ({
        tradeId: t.id, teamId, status: agreed.has(teamId) ? 'accepted' : 'pending',
        decidedBy: agreed.has(teamId) ? o.viewer.id : null, decidedAt: agreed.has(teamId) ? now : null,
      })));
      await tx.insert(tradeItems).values(described.map(i => ({
        tradeId: t.id, fromTeamId: i.fromTeamId, toTeamId: i.toTeamId, kind: i.kind, playerId: i.playerId ?? null, pickId: i.pickId ?? null,
        entryId: i.entryId ?? null, description: i.description,
      })));
      return t.id;
    });
    return {
      id,
      ok: agreed.size === d.teamIds.length ? 'Trade sent: it waits for the league’s approval.'
        : byTeamId ? 'Trade proposed: it waits for the other team’s answer, then for the league.' : 'Trade saved: it waits for each team’s answer.',
    };
  } catch (e) {
    if (e instanceof TradeError) return { error: e.message };
    throw e;
  }
}

/** A team's answer to a trade sent to it: from its manager, or recorded by the office. */
export async function answerTradeFor(o: TradeOffice, tradeId: number, teamId: number, accept: boolean, teamName: (id: number) => string): Promise<TradeResult> {
  const t = await getTrade(o.league.id, tradeId);
  if (!t) return { error: 'That trade is gone.' };
  if (!manages(o, teamId)) return { error: 'You can only answer for your own team.' };
  if (t.status !== 'pending') return { error: 'This trade no longer waits for the teams.' };
  const side = t.teams.find(x => x.teamId === teamId);
  if (!side) return { error: 'That team isn’t in this trade.' };
  if (side.status !== 'pending') return { error: 'That team has answered already.' };
  const now = new Date();
  const last = t.teams.every(x => x.teamId === teamId || x.status === 'accepted');
  const done = await audited(o, `movement/trades/${t.id}`, async tx => {
    const changed = await tx.update(tradeTeams).set({ status: accept ? 'accepted' : 'rejected', decidedBy: o.viewer.id, decidedAt: now })
      .where(and(eq(tradeTeams.tradeId, t.id), eq(tradeTeams.teamId, teamId), eq(tradeTeams.status, 'pending'))).returning({ id: tradeTeams.teamId });
    if (!changed.length) return false;
    if (!accept) {
      await tx.update(trades).set({ status: 'rejected', decidedAt: now, leagueNote: `Turned down by the ${teamName(teamId)}` })
        .where(and(eq(trades.id, t.id), eq(trades.status, 'pending')));
    } else if (last) {
      await tx.update(trades).set({ status: 'league' }).where(and(eq(trades.id, t.id), eq(trades.status, 'pending')));
    }
    return true;
  });
  if (!done) return { error: 'That team has answered already.' };
  const by = o.isAdmin ? 'Recorded: the' : 'The';
  return {
    id: t.id,
    ok: !accept ? `${by} ${teamName(teamId)} turned it down, so the trade is off.`
      : last ? `${by} ${teamName(teamId)} accept. Every team agreed: the trade waits for the league’s approval.` : `${by} ${teamName(teamId)} accept.`,
  };
}

/** Withdraw a trade not decided yet: the league, or the team that proposed it. */
export async function withdrawTradeAs(o: TradeOffice, tradeId: number): Promise<TradeResult> {
  const t = await getTrade(o.league.id, tradeId);
  if (!t) return { error: 'That trade is gone.' };
  if (!o.isAdmin && !(t.proposedByTeamId && manages(o, t.proposedByTeamId))) return { error: 'Only the team that proposed the trade, or the league, can withdraw it.' };
  if (t.status !== 'pending' && t.status !== 'league') return { error: 'This trade has been decided already.' };
  await audited(o, `movement/trades/${t.id}`, tx => tx.update(trades).set({ status: 'cancelled', decidedBy: o.viewer.id, decidedAt: new Date() })
    .where(and(eq(trades.id, t.id), inArray(trades.status, ['pending', 'league']))));
  return { id: t.id, ok: 'Trade withdrawn.' };
}

/** May this person see the trade: the league, or a team in it. */
export const seesTrade = (o: TradeOffice, t: Pick<TradeView, 'teams'>) => o.isAdmin || t.teams.some(x => o.teamIds.includes(x.teamId));
