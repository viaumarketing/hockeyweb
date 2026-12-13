// Waivers. A player released from a protected list who fits the league's rule goes on waivers for a
// few business days, and every other team may claim the player. When claims close the league
// decides them in waiver order: the claim it approves takes the player's rights onto that team's
// list; with none approved the player is released. While on waivers the player stays on the list
// (no other team can add them) but doesn't count against its size and can't be traded.
import 'server-only';
import { and, asc, desc, eq, inArray, isNull, lte, notExists, or, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { listEntries, playerLists, seasons, users, waiverClaims, waivers } from '@/db/schema';
import { todayIn } from '@/lib/dates';
import { standingsFor } from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';
import { audited, type Office as PeopleOffice } from './context';
import { getList, listSize } from './lists';
import { OPEN_WAIVER } from './movement-text';
import { orderClaims, waiverRule, whenText, type WaiverRule, type WaiverSettings } from './waiver-rule';

export type WaiverRow = typeof waivers.$inferSelect;
export type ClaimRow = typeof waiverClaims.$inferSelect;

export class WaiverError extends Error {}

export async function leagueRule(league: League): Promise<WaiverRule> {
  const [s] = await db.select({ startDate: seasons.startDate }).from(seasons).where(and(eq(seasons.leagueId, league.id), eq(seasons.isCurrent, true))).limit(1);
  const settings = (league.settings as { waivers?: WaiverSettings } | null)?.waivers;
  return waiverRule(settings, { seasonStart: s?.startDate ?? null, today: todayIn(league.timezone) });
}

/**
 * Waivers whose claims have closed: with claims waiting, they go to the league to decide; with none,
 * the player is released (the list entry goes). Waivers whose player left the list some other way end.
 * Runs every few minutes and before each waivers page; gives the leagues it changed.
 */
export async function settleWaivers(leagueId: number | null, now = new Date()): Promise<number[]> {
  const changed = new Set<number>();
  const scope = leagueId ? eq(waivers.leagueId, leagueId) : undefined;
  const orphans = await db.select({ id: waivers.id, leagueId: waivers.leagueId }).from(waivers).where(and(scope, inArray(waivers.status, OPEN_WAIVER), or(isNull(waivers.entryId),
    notExists(db.select({ x: sql`1` }).from(listEntries).where(eq(listEntries.id, waivers.entryId))))));
  for (const w of orphans) {
    await db.transaction(async tx => {
      await tx.update(waiverClaims).set({ status: 'closed', decidedAt: now }).where(and(eq(waiverClaims.waiverId, w.id), eq(waiverClaims.status, 'pending')));
      await tx.update(waivers).set({ status: 'cancelled', endedAt: now, note: sql`coalesce(${waivers.note}, 'The player was no longer on the list')` }).where(eq(waivers.id, w.id));
    });
    changed.add(w.leagueId);
  }
  const due = await db.select().from(waivers).where(and(scope, inArray(waivers.status, OPEN_WAIVER), lte(waivers.clearsAt, now)));
  for (const w of due) {
    const [claim] = await db.select({ id: waiverClaims.id }).from(waiverClaims).where(and(eq(waiverClaims.waiverId, w.id), eq(waiverClaims.status, 'pending'))).limit(1);
    if (claim) {
      if (w.status === 'on') {
        await db.update(waivers).set({ status: 'decide' }).where(and(eq(waivers.id, w.id), eq(waivers.status, 'on')));
        changed.add(w.leagueId);
      }
      continue;
    }
    await db.transaction(tx => clearWaiver(tx, w, now, null));
    changed.add(w.leagueId);
  }
  return [...changed];
}

/** No claim approved: the player is released (the list entry goes). */
export async function clearWaiver(tx: Tx, w: WaiverRow, now: Date, userId: number | null): Promise<void> {
  if (w.entryId) await tx.delete(listEntries).where(eq(listEntries.id, w.entryId));
  await tx.update(waiverClaims).set({ status: 'closed', decidedAt: now }).where(and(eq(waiverClaims.waiverId, w.id), eq(waiverClaims.status, 'pending')));
  await tx.update(waivers).set({ status: 'cleared', endedAt: now, endedBy: userId }).where(eq(waivers.id, w.id));
}

export interface WaiverView extends WaiverRow {
  name: string;
  listName: string | null;
  listPublic: boolean;
  placedByName: string | null;
  endedByName: string | null;
  claims: Array<ClaimRow & { createdByName: string | null; decidedByName: string | null }>;
  won: ClaimRow | null;
  pendingClaims: number;
}

async function decorate(rows: Array<WaiverRow & { listName: string | null; listPublic: boolean | null }>): Promise<WaiverView[]> {
  if (!rows.length) return [];
  const claims = await db.select().from(waiverClaims).where(inArray(waiverClaims.waiverId, rows.map(w => w.id))).orderBy(asc(waiverClaims.createdAt), asc(waiverClaims.id));
  const ids = [...new Set([...rows.flatMap(w => [w.placedBy, w.endedBy]), ...claims.flatMap(c => [c.createdBy, c.decidedBy])].filter((x): x is number => !!x))];
  const names = new Map((ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map(u => [u.id, u.name]));
  const nm = (id: number | null) => (id ? names.get(id) ?? null : null);
  return rows.map(w => {
    const mine = claims.filter(c => c.waiverId === w.id).map(c => ({ ...c, createdByName: nm(c.createdBy), decidedByName: nm(c.decidedBy) }));
    return {
      ...w, name: `${w.firstName} ${w.lastName}`.trim(), listName: w.listName, listPublic: !!w.listPublic,
      placedByName: nm(w.placedBy), endedByName: nm(w.endedBy), claims: mine,
      won: w.claimId ? mine.find(c => c.id === w.claimId) ?? null : null, pendingClaims: mine.filter(c => c.status === 'pending').length,
    };
  });
}

export async function leagueWaivers(leagueId: number, o: { statuses?: string[]; teamId?: number | null; publicOnly?: boolean; since?: Date | null; limit?: number } = {}): Promise<WaiverView[]> {
  const rows = await db.select({ w: waivers, listName: playerLists.name, listPublic: playerLists.public }).from(waivers).leftJoin(playerLists, eq(playerLists.id, waivers.listId))
    .where(and(
      eq(waivers.leagueId, leagueId),
      o.statuses?.length ? inArray(waivers.status, o.statuses) : undefined,
      o.teamId ? or(eq(waivers.teamId, o.teamId), sql`exists (select 1 from ${waiverClaims} c where c.waiver_id = ${waivers.id} and c.team_id = ${o.teamId} and c.status = 'approved')`) : undefined,
      o.publicOnly ? eq(playerLists.public, true) : undefined,
      o.since ? or(sql`${waivers.placedAt} >= ${o.since}`, sql`${waivers.endedAt} >= ${o.since}`) : undefined,
    ))
    .orderBy(desc(sql`coalesce(${waivers.endedAt}, ${waivers.placedAt})`), desc(waivers.id)).limit(o.limit ?? 200);
  return decorate(rows.map(r => ({ ...r.w, listName: r.listName, listPublic: r.listPublic })));
}

export async function getWaiver(leagueId: number, id: number): Promise<WaiverView | null> {
  const [r] = await db.select({ w: waivers, listName: playerLists.name, listPublic: playerLists.public }).from(waivers).leftJoin(playerLists, eq(playerLists.id, waivers.listId))
    .where(and(eq(waivers.id, id), eq(waivers.leagueId, leagueId))).limit(1);
  return r ? (await decorate([{ ...r.w, listName: r.listName, listPublic: r.listPublic }]))[0] : null;
}

/** Each team's place in this season's standings (1: first), for waiver order. */
export async function standingsRanks(league: League): Promise<Map<number, number>> {
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, league.id), eq(seasons.isCurrent, true))).limit(1);
  if (!s) return new Map();
  const st = await standingsFor(league, s.id);
  return new Map(st.rows.map((r, i) => [r.team.id, r.rank || i + 1]));
}

/** The claims still waiting, in the order the league decides them. */
export async function claimOrder(league: League, rule: WaiverRule, w: WaiverView) {
  const ranks = rule.order === 'standings' ? await standingsRanks(league) : new Map<number, number>();
  return orderClaims(w.claims, rule.order, ranks);
}

/** Waivers to act on: claims to decide, and players on waivers now. */
export async function waiverCounts(leagueId: number): Promise<{ on: number; decide: number }> {
  const rows = await db.select({ status: waivers.status, n: sql<number>`count(*)`.mapWith(Number) }).from(waivers)
    .where(and(eq(waivers.leagueId, leagueId), inArray(waivers.status, OPEN_WAIVER))).groupBy(waivers.status);
  const m = Object.fromEntries(rows.map(r => [r.status, r.n]));
  return { on: m.on ?? 0, decide: m.decide ?? 0 };
}

// ---- Claims ----
// A team claims a player on waivers while claims are open: its manager, or the office recording what
// the team told it. A team may take its claim back until the league decides it.

export interface WaiverOffice extends PeopleOffice {
  isAdmin: boolean;
  teamIds: number[];
}

export type ClaimResult = { ok: string } | { error: string };

/** Claim a player off waivers for a team. */
export async function claimOffWaivers(o: WaiverOffice, waiverId: number, teamId: number, note: string | null, teamName: (id: number) => string): Promise<ClaimResult> {
  if (!o.isAdmin && !o.teamIds.includes(teamId)) return { error: 'You can only claim for your own team.' };
  const w = await getWaiver(o.league.id, waiverId);
  if (!w) return { error: 'Those waivers are gone.' };
  if (w.status !== 'on' || w.clearsAt.getTime() <= Date.now()) return { error: `Claims for ${w.name} are closed.` };
  if (w.teamId === teamId) return { error: `The ${teamName(teamId)} released ${w.name}, so they can’t claim the player.` };
  const list = w.listId ? await getList(o.league.id, w.listId) : null;
  if (list?.maxSize && (await listSize(db, list.id, teamId)) >= list.maxSize) {
    return { error: `The ${teamName(teamId)} ${list.name} is full (${list.maxSize} players): release someone first.` };
  }
  const old = w.claims.find(c => c.teamId === teamId);
  if (old?.status === 'pending') return { error: `The ${teamName(teamId)} have claimed ${w.name} already.` };
  if (old?.status === 'rejected') return { error: `The league turned down the ${teamName(teamId)}’ claim.` };
  const row = { status: 'pending', note, createdAt: new Date(), createdBy: o.viewer.id, decidedAt: null, decidedBy: null, leagueNote: null };
  await audited(o, `movement/waivers/${w.id}`, tx => (old
    ? tx.update(waiverClaims).set(row).where(eq(waiverClaims.id, old.id))
    : tx.insert(waiverClaims).values({ waiverId: w.id, teamId, ...row })));
  return { ok: o.isAdmin ? `Claim recorded for the ${teamName(teamId)}.` : `Claim made. Claims close ${whenText(w.clearsAt, o.league.timezone)}: the league decides them then.` };
}

/** Take back a claim not decided yet: the team that made it, or the league. */
export async function withdrawWaiverClaim(o: WaiverOffice, waiverId: number, claimId: number): Promise<ClaimResult> {
  const w = await getWaiver(o.league.id, waiverId);
  const c = w?.claims.find(x => x.id === claimId);
  if (!w || !c) return { error: 'That claim is gone.' };
  if (!o.isAdmin && !o.teamIds.includes(c.teamId)) return { error: 'You can only withdraw your own team’s claim.' };
  if (c.status !== 'pending') return { error: 'That claim has been decided already.' };
  await audited(o, `movement/waivers/${w.id}`, tx => tx.update(waiverClaims).set({ status: 'withdrawn', decidedAt: new Date(), decidedBy: o.viewer.id })
    .where(and(eq(waiverClaims.id, c.id), eq(waiverClaims.status, 'pending'))));
  return { ok: 'Claim withdrawn.' };
}
