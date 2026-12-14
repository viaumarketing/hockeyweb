// Changing drafts from the league office: setting a draft up (its order, its picks, its prospects),
// running it (start, pause, the pick clock, skip, undo, finish) and making picks. The league office
// can do all of it; a team manager can make their team's pick while it is on the clock.
//
// Every change runs in one transaction with the draft row locked, so two people pressing at the
// same moment can't make the same pick twice. A refusal throws a DraftError inside the transaction
// (nothing is saved) and comes back as { error }. After a change, open draft pages hear about it
// on the draft's live topic.
import 'server-only';
import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '@/db';
import { withActor } from '@/db/actor';
import { draftOrder, draftPicks, draftProspects, drafts, listEntries, playerLists, players, seasons } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { leagueTeams, standingsFor } from '@/lib/hockey/queries';
import { publish } from '@/lib/live/publish';
import { actorFor, canTeam, type Office } from '@/lib/office/context';
import { holder, openWaiverOf } from '@/lib/people/lists';
import { POSITIONS } from '@/lib/people/movement-text';
import { playerSearchName, plural, slugify, teamName, words } from '@/lib/text';
import {
  MAX_PICK_SECONDS, MAX_ROUNDS, MIN_PICK_SECONDS, clockForNextPick, clockOnPause, clockOnStart, lotteryOrder, matchPlayer, mayPick, pickUsed,
  planPicks, reverseStandings, samePerson, type OrderType,
} from './logic';
import { pickTrades, sameNamePlayers, type DraftRow } from './read';
import type { ProspectInput } from './sheet';
import { queueOnTheClock } from './on-the-clock';

export class DraftError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

export interface Done {
  ok?: string;
  error?: string;
  /** the form field an error is about */
  field?: string;
  /** the draft just created */
  id?: number;
}

const STALE = 'That pick is no longer on the clock. The board has been refreshed.';
const USED = sql`(${draftPicks.playerName} is not null or ${draftPicks.playerId} is not null or ${draftPicks.skipped})`;
const MADE = sql`(${draftPicks.playerName} is not null or ${draftPicks.playerId} is not null)`;

/**
 * Run a change as this person. `clock` changes (start, pause, the clock) only move the draft
 * along; `data` changes also clear the league's cached pages.
 */
async function write(o: Office, draftId: number | null, change: 'clock' | 'data', fn: (tx: Tx) => Promise<string | Done>): Promise<Done> {
  let out: Done;
  try {
    const r = await withActor(await actorFor(o, draftId ? `drafts/${draftId}` : 'drafts'), fn);
    out = typeof r === 'string' ? { ok: r } : r;
  } catch (e) {
    if (e instanceof DraftError) return { error: e.message, field: e.field };
    throw e;
  }
  if (change === 'data') invalidateLeague(o.league.id);
  const id = draftId ?? out.id;
  if (id) await publish([`draft:${id}`], 'draft', { draftId: id, change });
  // the team on the clock now hears about it, once per pick (./on-the-clock.ts)
  if (id) await queueOnTheClock(id);
  return out;
}

function adminOnly(o: Office): void {
  if (!o.isAdmin) throw new DraftError('Only the league office can do that.');
}

async function lockDraft(tx: Tx, o: Office, id: number): Promise<DraftRow> {
  const [d] = await tx.select().from(drafts).where(and(eq(drafts.id, id), eq(drafts.leagueId, o.league.id))).for('update');
  if (!d) throw new DraftError('That draft was not found. It may have been deleted.');
  return d;
}

async function usedPicks(tx: Tx, draftId: number): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(draftPicks).where(and(eq(draftPicks.draftId, draftId), USED));
  return r?.n ?? 0;
}

async function hasPicks(tx: Tx, draftId: number): Promise<boolean> {
  const [r] = await tx.select({ id: draftPicks.id }).from(draftPicks).where(eq(draftPicks.draftId, draftId)).limit(1);
  return !!r;
}

async function orderOf(tx: Tx, draftId: number): Promise<number[]> {
  const rows = await tx.select({ teamId: draftOrder.teamId }).from(draftOrder).where(eq(draftOrder.draftId, draftId)).orderBy(asc(draftOrder.position));
  return rows.map(r => r.teamId);
}

/** The pick on the clock (the first one not made or passed), locked. */
async function pickOnClock(tx: Tx, draftId: number) {
  const [k] = await tx.select().from(draftPicks).where(and(eq(draftPicks.draftId, draftId), sql`not ${USED}`))
    .orderBy(asc(draftPicks.overall)).limit(1).for('update');
  return k ?? null;
}

/** A fresh clock for the pick on it, when the draft is running. */
async function freshClock(tx: Tx, d: DraftRow): Promise<void> {
  if (d.status === 'live' || d.status === 'paused') await tx.update(drafts).set(clockForNextPick(d.status)).where(eq(drafts.id, d.id));
}

/** After a pick or a skip: the next team is on the clock, or the draft is complete. True when complete. */
async function advance(tx: Tx, d: DraftRow): Promise<boolean> {
  const next = await pickOnClock(tx, d.id);
  if (!next) {
    await tx.update(drafts).set({ status: 'complete', clockStartedAt: null, pausedRemaining: null }).where(eq(drafts.id, d.id));
    return true;
  }
  await freshClock(tx, d);
  return false;
}

/**
 * Make the draft's picks follow its order, rounds and kind of order. A pick that is still in the
 * draft keeps its id and its owner (a traded pick stays traded); a traded pick can't be dropped.
 * Returns the number of picks.
 */
async function applyPlan(tx: Tx, d: Pick<DraftRow, 'id' | 'rounds' | 'orderType'>, order: number[]): Promise<number> {
  const existing = await tx.select({ id: draftPicks.id, round: draftPicks.round, originalTeamId: draftPicks.originalTeamId })
    .from(draftPicks).where(eq(draftPicks.draftId, d.id));
  const plan = planPicks(existing, order, d.rounds, d.orderType);
  if (plan.drop.length) {
    const traded = await pickTrades(tx, plan.drop.map(k => k.id));
    if (traded.size) {
      throw new DraftError('Some picks that would go away are part of a trade. Keep their teams and rounds in the draft, or undo the trade first.');
    }
    await tx.delete(draftPicks).where(inArray(draftPicks.id, plan.drop.map(k => k.id)));
  }
  if (plan.keep.length) {
    // out of the way first: (draft, overall) is unique
    await tx.update(draftPicks).set({ overall: sql`(0 - ${draftPicks.id})` }).where(inArray(draftPicks.id, plan.keep.map(k => k.id)));
    for (const k of plan.keep) await tx.update(draftPicks).set({ round: k.round, pick: k.pick, overall: k.overall }).where(eq(draftPicks.id, k.id));
  }
  for (let i = 0; i < plan.add.length; i += 500) {
    await tx.insert(draftPicks).values(plan.add.slice(i, i + 500).map(p => ({
      draftId: d.id, round: p.round, pick: p.pick, overall: p.overall, teamId: p.teamId, originalTeamId: p.teamId,
    })));
  }
  return plan.keep.length + plan.add.length;
}

// ---------------------------------------------------------------------------------------------
// Setting a draft up
// ---------------------------------------------------------------------------------------------

export interface DraftInput {
  name: string;
  /** the draft's web address; made from the name when empty */
  slug: string;
  seasonId: number | null;
  draftAt: Date | null;
  rounds: number;
  orderType: OrderType;
  pickSeconds: number | null;
  /** the list drafted players go on */
  listId: number | null;
  public: boolean;
  description: string | null;
}

async function checkInput(tx: Tx, o: Office, v: DraftInput, exceptId = 0): Promise<string> {
  if (!v.name.trim()) throw new DraftError('Give the draft a name.', 'name');
  if (!Number.isInteger(v.rounds) || v.rounds < 1 || v.rounds > MAX_ROUNDS) throw new DraftError(`Choose from 1 to ${MAX_ROUNDS} rounds.`, 'rounds');
  if (v.pickSeconds != null && (v.pickSeconds < MIN_PICK_SECONDS || v.pickSeconds > MAX_PICK_SECONDS)) {
    throw new DraftError(`The pick clock goes from ${MIN_PICK_SECONDS} seconds to ${MAX_PICK_SECONDS / 60} minutes.`, 'pickSeconds');
  }
  const slug = slugify(v.slug || v.name, 60);
  const [taken] = await tx.select({ id: drafts.id }).from(drafts)
    .where(and(eq(drafts.leagueId, o.league.id), eq(drafts.slug, slug), ne(drafts.id, exceptId))).limit(1);
  if (taken) throw new DraftError('Another draft already uses this web address. Change it a little.', 'slug');
  if (v.seasonId) {
    const [s] = await tx.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.id, v.seasonId), eq(seasons.leagueId, o.league.id))).limit(1);
    if (!s) throw new DraftError('Choose a season of this league.', 'seasonId');
  }
  if (v.listId) {
    const [l] = await tx.select({ id: playerLists.id }).from(playerLists).where(and(eq(playerLists.id, v.listId), eq(playerLists.leagueId, o.league.id))).limit(1);
    if (!l) throw new DraftError('Choose a list of this league.', 'listId');
  }
  return slug;
}

/**
 * The order from a season's standings, last place first. `teams` are the teams in the draft (the
 * league's active teams when not given); teams without a standing come last.
 */
export async function standingsOrder(o: Office, seasonId: number | null, teams?: number[]): Promise<number[]> {
  const pool = teams?.length ? teams : [...(await leagueTeams(o.league.id)).values()].filter(t => t.active).map(t => t.id);
  if (!seasonId) return pool;
  const st = await standingsFor(o.league, seasonId);
  return reverseStandings(st.rows.map(r => r.team.id), pool);
}

/** A new draft, its order set from the standings of its season (the league can change it). */
export async function createDraft(o: Office, v: DraftInput): Promise<Done> {
  if (!o.isAdmin) return { error: 'Only the league office can do that.' };
  const order = await standingsOrder(o, v.seasonId);
  return write(o, null, 'data', async tx => {
    const slug = await checkInput(tx, o, v);
    const [d] = await tx.insert(drafts).values({
      leagueId: o.league.id, name: v.name.trim(), slug, seasonId: v.seasonId, draftAt: v.draftAt, rounds: v.rounds, orderType: v.orderType,
      pickSeconds: v.pickSeconds, listId: v.listId, public: v.public, description: v.description,
    }).returning({ id: drafts.id });
    if (order.length) await tx.insert(draftOrder).values(order.map((teamId, i) => ({ draftId: d.id, teamId, position: i + 1 })));
    return { ok: 'Draft created. Check the order and add your prospects, then start it when you’re ready.', id: d.id };
  });
}

/** Save a draft's settings. New rounds or a new kind of order rebuild the picks, while none are made. */
export async function updateDraft(o: Office, id: number, v: DraftInput): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    const slug = await checkInput(tx, o, v, id);
    const reshape = v.rounds !== d.rounds || v.orderType !== d.orderType;
    const rebuild = reshape && (await hasPicks(tx, id));
    if (rebuild && (await usedPicks(tx, id))) throw new DraftError('Picks have been made: the rounds and the kind of order can’t change now.', 'rounds');
    // a new pick clock starts over for the pick on it
    const clock = v.pickSeconds !== d.pickSeconds && (d.status === 'live' || d.status === 'paused') ? clockForNextPick(d.status) : {};
    await tx.update(drafts).set({
      name: v.name.trim(), slug, seasonId: v.seasonId, draftAt: v.draftAt, rounds: v.rounds, orderType: v.orderType, pickSeconds: v.pickSeconds,
      listId: v.listId, public: v.public, description: v.description, ...clock,
    }).where(eq(drafts.id, id));
    if (!rebuild) return 'Draft saved.';
    const n = await applyPlan(tx, { id, rounds: v.rounds, orderType: v.orderType }, await orderOf(tx, id));
    await freshClock(tx, d);
    return `Draft saved. The picks were rebuilt: ${plural(n, 'pick')}.`;
  });
}

/** Delete a draft that isn't running and whose picks aren't part of a trade. */
export async function deleteDraft(o: Office, id: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'live') throw new DraftError('Pause or finish the draft before deleting it.');
    const ids = (await tx.select({ id: draftPicks.id }).from(draftPicks).where(eq(draftPicks.draftId, id))).map(r => r.id);
    const traded = await pickTrades(tx, ids);
    if ([...traded.values()].includes('approved')) throw new DraftError('Picks from this draft were traded. Mark it complete instead of deleting it.');
    if (traded.size) throw new DraftError('Picks from this draft are part of a trade that is waiting. Decide or withdraw that trade first.');
    await tx.delete(drafts).where(eq(drafts.id, id));
    return `${d.name} was deleted. Players already drafted stay on their team’s list.`;
  });
}

export type OrderHow = 'manual' | 'standings' | 'lottery';

/**
 * Set the order: as given (manual), from the standings (last place first), or by lottery (a
 * random draw; `seed` makes it repeatable). The picks follow, while none are made.
 */
export async function saveOrder(o: Office, id: number, how: OrderHow, opts: { teamIds?: number[]; seed?: number } = {}): Promise<Done> {
  const teams = await leagueTeams(o.league.id);
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'complete') throw new DraftError('The draft is complete: its order can’t change.');
    if (await usedPicks(tx, id)) throw new DraftError('Picks have been made: the order can’t change now. You can still give a single pick to another team.');
    const now = await orderOf(tx, id);
    const inDraft = now.length ? now : [...teams.values()].filter(t => t.active).map(t => t.id);
    let order: number[];
    if (how === 'manual') order = [...new Set(opts.teamIds ?? [])].filter(t => teams.has(t));
    else if (how === 'standings') order = await standingsOrder(o, d.seasonId, inDraft);
    else order = lotteryOrder(inDraft, opts.seed ?? randomInt(0, 2 ** 32));
    if (!order.length) throw new DraftError('Choose at least one team for the draft.');
    await tx.delete(draftOrder).where(eq(draftOrder.draftId, id));
    await tx.insert(draftOrder).values(order.map((teamId, i) => ({ draftId: id, teamId, position: i + 1 })));
    let note = '';
    if (await hasPicks(tx, id)) {
      await applyPlan(tx, d, order);
      await freshClock(tx, d);
      note = ' The picks follow the new order.';
    }
    const msg = { manual: 'Draft order saved.', standings: 'The order now follows the standings: the last-place team picks first.', lottery: 'The lottery is done: the order is set.' };
    return msg[how] + note;
  });
}

/** Make (or rebuild) the picks from the order, while none are made. */
export async function createPicks(o: Office, id: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'complete') throw new DraftError('The draft is complete.');
    if (await usedPicks(tx, id)) throw new DraftError('Picks have been made: the picks can’t be rebuilt now.');
    const order = await orderOf(tx, id);
    if (!order.length) throw new DraftError('Set the draft order first.');
    const n = await applyPlan(tx, d, order);
    await freshClock(tx, d);
    return `${plural(n, 'pick')} ${n === 1 ? 'is' : 'are'} ready.`;
  });
}

/** Give a pick that hasn't been used to another team (a trade made outside the site, a correction). */
export async function reassignPick(o: Office, id: number, pickId: number, teamId: number): Promise<Done> {
  const team = (await leagueTeams(o.league.id)).get(teamId);
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (!team) throw new DraftError('Choose a team of this league.', 'teamId');
    if (d.status === 'complete') throw new DraftError('The draft is complete.');
    const [k] = await tx.select().from(draftPicks).where(and(eq(draftPicks.id, pickId), eq(draftPicks.draftId, id))).for('update');
    if (!k) throw new DraftError('That pick was not found.');
    if (pickUsed(k)) throw new DraftError('That pick has been used. Undo it first to give it to another team.');
    if (k.teamId === teamId) return `Pick ${k.overall} already belongs to ${teamName(team)}.`;
    if ((await pickTrades(tx, [k.id])).get(k.id) === 'open') throw new DraftError('This pick is part of a trade that is waiting. Decide or withdraw the trade first.');
    await tx.update(draftPicks).set({ teamId }).where(eq(draftPicks.id, k.id));
    const cur = await pickOnClock(tx, id);
    if (cur?.id === k.id) await freshClock(tx, d);
    return `Pick ${k.overall} now belongs to ${teamName(team)}.`;
  });
}

// ---------------------------------------------------------------------------------------------
// The prospect pool
// ---------------------------------------------------------------------------------------------

const low = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase();
const poolKey = (p: { firstName: string; lastName: string; birthdate: string | null }) => `${low(p.firstName)}|${low(p.lastName)}|${p.birthdate ?? ''}`;

/** The player profile each prospect is, when exactly one player of the league fits (same name, birth dates agree). */
async function profilesFor(tx: Tx, leagueId: number, rows: ProspectInput[]): Promise<Array<number | null>> {
  const names = [...new Set(rows.map(p => playerSearchName(p.firstName, p.lastName)).filter(Boolean))];
  if (!names.length) return rows.map(() => null);
  const found = await tx.select({ id: players.id, birthdate: players.birthdate, searchName: players.searchName }).from(players)
    .where(and(eq(players.leagueId, leagueId), inArray(players.searchName, names))).orderBy(asc(players.id));
  return rows.map(p => matchPlayer(p.birthdate, found.filter(f => f.searchName === playerSearchName(p.firstName, p.lastName)))?.id ?? null);
}

/** Add one prospect: typed in, or a player of the league (their profile fills the rest). */
export async function addProspect(o: Office, id: number, p: ProspectInput): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    await lockDraft(tx, o, id);
    let row: ProspectInput = { ...p, firstName: p.firstName.trim().slice(0, 60), lastName: p.lastName.trim().slice(0, 60) };
    if (p.playerId) {
      const [pl] = await tx.select().from(players).where(and(eq(players.id, p.playerId), eq(players.leagueId, o.league.id))).limit(1);
      if (!pl) throw new DraftError('That player isn’t in this league.', 'playerId');
      row = {
        ...row, playerId: pl.id, firstName: pl.firstName, lastName: pl.lastName, position: p.position ?? pl.position, shoots: p.shoots ?? pl.shoots,
        birthdate: pl.birthdate, hometown: p.hometown ?? pl.hometown, height: p.height ?? pl.height, weight: p.weight ?? pl.weight,
      };
    }
    if (!row.firstName) throw new DraftError('Type the first name, or pick a player of the league.', 'firstName');
    if (!row.lastName) throw new DraftError('Type the last name.', 'lastName');
    const pool = await tx.select({ firstName: draftProspects.firstName, lastName: draftProspects.lastName, birthdate: draftProspects.birthdate, playerId: draftProspects.playerId })
      .from(draftProspects).where(eq(draftProspects.draftId, id));
    if (pool.some(e => poolKey(e) === poolKey(row) || (row.playerId && e.playerId === row.playerId))) {
      throw new DraftError(`${row.firstName} ${row.lastName} is already in the pool.`);
    }
    const playerId = row.playerId ?? (await profilesFor(tx, o.league.id, [row]))[0];
    await tx.insert(draftProspects).values({ ...prospectValues(row), draftId: id, playerId });
    const linked = playerId && !p.playerId ? ' It is linked to their player profile.' : '';
    return `${row.firstName} ${row.lastName} was added to the pool.${linked}`;
  });
}

function prospectValues(p: ProspectInput) {
  return {
    firstName: p.firstName, lastName: p.lastName, position: p.position, shoots: p.shoots, birthdate: p.birthdate, hometown: p.hometown,
    currentTeam: p.currentTeam, height: p.height, weight: p.weight, rank: p.rank, notes: p.notes,
  };
}

/** Add the rows of a prospect sheet; people already in the pool are skipped. */
export async function importProspects(o: Office, id: number, rows: ProspectInput[]): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    await lockDraft(tx, o, id);
    const pool = await tx.select({ firstName: draftProspects.firstName, lastName: draftProspects.lastName, birthdate: draftProspects.birthdate })
      .from(draftProspects).where(eq(draftProspects.draftId, id));
    const seen = new Set(pool.map(poolKey));
    const fresh: ProspectInput[] = [];
    for (const p of rows) {
      if (seen.has(poolKey(p))) continue;
      seen.add(poolKey(p));
      fresh.push(p);
    }
    const skipped = rows.length - fresh.length;
    if (!fresh.length) return skipped ? `Everyone on the list is already in the pool (${skipped}).` : 'There was nobody to add.';
    const links = await profilesFor(tx, o.league.id, fresh);
    const values = fresh.map((p, i) => ({ ...prospectValues(p), draftId: id, playerId: links[i] }));
    for (let i = 0; i < values.length; i += 500) await tx.insert(draftProspects).values(values.slice(i, i + 500));
    const linked = links.filter(Boolean).length;
    return [
      `Imported ${plural(fresh.length, 'prospect')}.`,
      skipped ? `Skipped ${skipped} already in the pool.` : '',
      linked ? `${plural(linked, 'prospect')} matched a player profile.` : '',
    ].filter(Boolean).join(' ');
  });
}

async function prospectOf(tx: Tx, draftId: number, prospectId: number) {
  const [p] = await tx.select().from(draftProspects).where(and(eq(draftProspects.id, prospectId), eq(draftProspects.draftId, draftId))).limit(1);
  if (!p) throw new DraftError('That prospect was not found.');
  const [k] = await tx.select({ overall: draftPicks.overall }).from(draftPicks)
    .where(and(eq(draftPicks.draftId, draftId), eq(draftPicks.prospectId, prospectId))).limit(1);
  return { p, drafted: k?.overall ?? null };
}

export async function removeProspect(o: Office, id: number, prospectId: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    await lockDraft(tx, o, id);
    const { p, drafted } = await prospectOf(tx, id, prospectId);
    if (drafted) throw new DraftError(`${p.firstName} ${p.lastName} was drafted (pick ${drafted}). Undo that pick first.`);
    await tx.delete(draftProspects).where(eq(draftProspects.id, prospectId));
    return `${p.firstName} ${p.lastName} was removed from the pool.`;
  });
}

/** The prospect is not that player after all. */
export async function unlinkProspect(o: Office, id: number, prospectId: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    await lockDraft(tx, o, id);
    const { p, drafted } = await prospectOf(tx, id, prospectId);
    if (drafted) throw new DraftError(`${p.firstName} ${p.lastName} was drafted (pick ${drafted}). Undo that pick first.`);
    await tx.update(draftProspects).set({ playerId: null }).where(eq(draftProspects.id, prospectId));
    return `${p.firstName} ${p.lastName} is no longer linked to a player profile.`;
  });
}

// ---------------------------------------------------------------------------------------------
// Running the draft
// ---------------------------------------------------------------------------------------------

/** Start the draft (its picks are made from the order if there are none), resume it, or open it again. */
export async function startDraft(o: Office, id: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'live') throw new DraftError('The draft is already live.');
    if (!(await hasPicks(tx, id))) {
      const order = await orderOf(tx, id);
      if (!order.length) throw new DraftError('Set the draft order first.');
      await applyPlan(tx, d, order);
    }
    if (!(await pickOnClock(tx, id))) throw new DraftError('Every pick has been made. There is nothing left to draft.');
    const clock = clockOnStart(d.status === 'paused' ? d : { ...d, status: 'setup' });
    await tx.update(drafts).set({ status: 'live', ...clock }).where(eq(drafts.id, id));
    return d.status === 'paused' ? 'The draft is back on.' : d.status === 'complete' ? 'The draft is open again.' : 'The draft is live.';
  });
}

export async function pauseDraft(o: Office, id: number): Promise<Done> {
  return write(o, id, 'clock', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status !== 'live') throw new DraftError('The draft isn’t live.');
    await tx.update(drafts).set({ status: 'paused', ...clockOnPause(d) }).where(eq(drafts.id, id));
    return 'Draft paused. The clock has stopped.';
  });
}

/** Give the team on the clock its full time again. */
export async function restartClock(o: Office, id: number): Promise<Done> {
  return write(o, id, 'clock', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status !== 'live' && d.status !== 'paused') throw new DraftError('The draft isn’t running.');
    if (!d.pickSeconds) throw new DraftError('This draft has no pick clock.');
    await tx.update(drafts).set(clockForNextPick(d.status)).where(eq(drafts.id, id));
    return 'Clock restarted.';
  });
}

/** Pass the pick on the clock: the next team is up. */
export async function skipPick(o: Office, id: number, pickId: number | null): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status !== 'live' && d.status !== 'paused') throw new DraftError('Start the draft first.');
    const cur = await pickOnClock(tx, id);
    if (!cur) throw new DraftError('Every pick has been made.');
    if (pickId && pickId !== cur.id) throw new DraftError(STALE);
    await tx.update(draftPicks).set({ skipped: true, madeBy: o.viewer.id, madeAt: new Date() }).where(eq(draftPicks.id, cur.id));
    return (await advance(tx, d)) ? 'Pick skipped. That was the last pick: the draft is complete.' : 'Pick skipped. The next team is on the clock.';
  });
}

/**
 * Take back the last pick made or passed: the player comes off the team's list (the player profile
 * stays) and the pick is on the clock again. A complete draft is paused.
 */
export async function undoPick(o: Office, id: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'setup') throw new DraftError('The draft hasn’t started.');
    const [k] = await tx.select().from(draftPicks).where(and(eq(draftPicks.draftId, id), USED)).orderBy(desc(draftPicks.overall)).limit(1).for('update');
    if (!k) throw new DraftError('There’s no pick to undo.');
    if (k.entryId) {
      const [e] = await tx.select({ id: listEntries.id, teamId: listEntries.teamId }).from(listEntries).where(eq(listEntries.id, k.entryId)).limit(1);
      if (e && (await openWaiverOf(tx, e.id))) throw new DraftError(`${k.playerName} is on waivers. Cancel the waiver before undoing the pick.`);
      // an entry that moved to another team since (a trade) stays where it is
      if (e && e.teamId === k.teamId) await tx.delete(listEntries).where(eq(listEntries.id, e.id));
    }
    await tx.update(draftPicks).set({
      prospectId: null, playerId: null, entryId: null, playerName: null, position: null, birthdate: null, hometown: null, currentTeam: null,
      skipped: false, madeBy: null, madeAt: null,
    }).where(eq(draftPicks.id, k.id));
    const status = d.status === 'complete' ? 'paused' : d.status;
    await tx.update(drafts).set({ status, ...clockForNextPick(status) }).where(eq(drafts.id, id));
    const note = d.status === 'complete' ? ' The draft is paused: start it again to go on.' : '';
    return (k.skipped ? `Pick ${k.overall} is back on the clock.` : `Pick ${k.overall} was undone: ${k.playerName} is back in the pool.`) + note;
  });
}

export async function finishDraft(o: Office, id: number): Promise<Done> {
  return write(o, id, 'data', async tx => {
    adminOnly(o);
    const d = await lockDraft(tx, o, id);
    if (d.status === 'complete') throw new DraftError('The draft is already complete.');
    await tx.update(drafts).set({ status: 'complete', clockStartedAt: null, pausedRemaining: null }).where(eq(drafts.id, id));
    return 'Draft marked complete.';
  });
}

// ---------------------------------------------------------------------------------------------
// Making a pick
// ---------------------------------------------------------------------------------------------

export interface PickInput {
  /** the pick the form was made for (it may have moved on since) */
  pickId: number | null;
  prospectId?: number | null;
  /** a player of the league */
  playerId?: number | null;
  /** someone typed in: "First Last" (or "Last, First") */
  name?: string | null;
  position?: string | null;
  birthdate?: string | null;
  hometown?: string | null;
  currentTeam?: string | null;
}

interface Who {
  prospectId: number | null;
  playerId: number | null;
  firstName: string;
  lastName: string;
  position: string | null;
  shoots: string | null;
  birthdate: string | null;
  hometown: string | null;
  currentTeam: string | null;
  height: string | null;
  weight: number | null;
}

const fromProspect = (p: typeof draftProspects.$inferSelect): Who => ({
  prospectId: p.id, playerId: p.playerId, firstName: p.firstName, lastName: p.lastName, position: p.position, shoots: p.shoots,
  birthdate: p.birthdate, hometown: p.hometown, currentTeam: p.currentTeam, height: p.height, weight: p.weight,
});

/** Who is being drafted: a prospect of the pool, a player of the league, or a name typed in. */
async function whoIs(tx: Tx, o: Office, draftId: number, v: PickInput): Promise<Who> {
  if (v.prospectId) {
    const [p] = await tx.select().from(draftProspects).where(and(eq(draftProspects.id, v.prospectId), eq(draftProspects.draftId, draftId))).limit(1);
    if (!p) throw new DraftError('That prospect isn’t in this draft’s pool.', 'prospectId');
    return fromProspect(p);
  }
  if (v.playerId) {
    const [pl] = await tx.select().from(players).where(and(eq(players.id, v.playerId), eq(players.leagueId, o.league.id))).limit(1);
    if (!pl) throw new DraftError('That player isn’t in this league.', 'playerId');
    const [p] = await tx.select().from(draftProspects).where(and(eq(draftProspects.draftId, draftId), eq(draftProspects.playerId, pl.id))).limit(1);
    return {
      prospectId: p?.id ?? null, playerId: pl.id, firstName: pl.firstName, lastName: pl.lastName, position: pl.position, shoots: pl.shoots,
      birthdate: pl.birthdate, hometown: pl.hometown, currentTeam: v.currentTeam || p?.currentTeam || null, height: pl.height, weight: pl.weight,
    };
  }
  const name = String(v.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!name) throw new DraftError('Choose a prospect, or type the player’s name.', 'name');
  let firstName = '';
  let lastName = '';
  if (name.includes(',')) {
    const [l, ...r] = name.split(',');
    lastName = l.trim();
    firstName = r.join(' ').trim();
  } else {
    const parts = name.split(' ');
    lastName = parts.length > 1 ? parts.at(-1)! : '';
    firstName = parts.slice(0, -1).join(' ');
  }
  if (!firstName || !lastName) throw new DraftError('Type the player’s first and last name.', 'name');
  const birthdate = v.birthdate || null;
  // the name of someone in the pool: draft that prospect
  const pool = await tx.select().from(draftProspects).where(eq(draftProspects.draftId, draftId));
  const same = pool.filter(p => words(`${p.firstName} ${p.lastName}`) === words(`${firstName} ${lastName}`)
    && (!birthdate || !p.birthdate || p.birthdate === birthdate));
  if (same.length === 1) return fromProspect(same[0]);
  const position = String(v.position ?? '').toUpperCase();
  return {
    prospectId: null, playerId: null, firstName: firstName.slice(0, 60), lastName: lastName.slice(0, 60), position: POSITIONS.includes(position) ? position : null,
    shoots: null, birthdate, hometown: v.hometown?.trim().slice(0, 80) || null, currentTeam: v.currentTeam?.trim().slice(0, 80) || null, height: null, weight: null,
  };
}

/**
 * Make the pick on the clock. The league office can make any team's pick while the draft is live
 * or paused; a team manager makes their own team's pick while it is live. The player gets a profile
 * if they have none, and goes on the team's part of the draft's list.
 */
export async function makePick(o: Office, id: number, v: PickInput): Promise<Done> {
  const teams = await leagueTeams(o.league.id);
  return write(o, id, 'data', async tx => {
    const d = await lockDraft(tx, o, id);
    if (d.status === 'setup') throw new DraftError('The draft hasn’t started yet.');
    const cur = d.status === 'complete' ? null : await pickOnClock(tx, id);
    if (!cur) throw new DraftError('The draft is complete.');
    if (v.pickId && v.pickId !== cur.id) throw new DraftError(STALE);
    if (!mayPick(d.status, o.isAdmin, canTeam(o, cur.teamId))) {
      if (d.status === 'paused') throw new DraftError('The draft is paused. You can pick when the league starts it again.');
      throw new DraftError(`It’s not your turn: the ${teamName(teams.get(cur.teamId))} are on the clock.`);
    }
    const who = await whoIs(tx, o, id, v);
    const name = `${who.firstName} ${who.lastName}`;

    const made = await tx.select({ overall: draftPicks.overall, prospectId: draftPicks.prospectId, playerId: draftPicks.playerId, playerName: draftPicks.playerName, birthdate: draftPicks.birthdate })
      .from(draftPicks).where(and(eq(draftPicks.draftId, id), MADE));
    const twice = made.find(m => samePerson(
      { prospectId: who.prospectId, playerId: who.playerId, name, birthdate: who.birthdate },
      { prospectId: m.prospectId, playerId: m.playerId, name: m.playerName ?? '', birthdate: m.birthdate },
    ));
    if (twice) throw new DraftError(`${name} was already drafted (pick ${twice.overall}).`);

    const [list] = d.listId ? await tx.select().from(playerLists).where(and(eq(playerLists.id, d.listId), eq(playerLists.leagueId, o.league.id))).limit(1) : [];
    if (list) {
      const other = await holder(tx, list, cur.teamId, { playerId: who.playerId, first: who.firstName, last: who.lastName, birthdate: who.birthdate });
      if (other) {
        if (await openWaiverOf(tx, other.id)) throw new DraftError(`${name} is on waivers from the ${teamName(teams.get(other.teamId))}. Wait until the waiver is decided.`);
        throw new DraftError(`${name} is already on the ${teamName(teams.get(other.teamId))} ${list.name}.`);
      }
    }

    // the player profile: the one linked, the one player of the league who fits, or a new one
    let playerId = who.playerId;
    if (!playerId) {
      playerId = matchPlayer(who.birthdate, await sameNamePlayers(tx, o.league.id, who.firstName, who.lastName))?.id ?? null;
      if (!playerId) {
        const [p] = await tx.insert(players).values({
          leagueId: o.league.id, firstName: who.firstName, lastName: who.lastName, searchName: playerSearchName(who.firstName, who.lastName),
          position: who.position && POSITIONS.includes(who.position) ? who.position : 'F', shoots: who.shoots, birthdate: who.birthdate,
          hometown: who.hometown, height: who.height, weight: who.weight,
        }).returning({ id: players.id });
        playerId = p.id;
      }
      if (who.prospectId) await tx.update(draftProspects).set({ playerId }).where(eq(draftProspects.id, who.prospectId));
    }

    // on the team's part of the list, unless they are on it already
    let entryId: number | null = null;
    if (list) {
      const mine = await tx.select({ playerId: listEntries.playerId, first: listEntries.firstName, last: listEntries.lastName, birthdate: listEntries.birthdate })
        .from(listEntries).where(and(eq(listEntries.listId, list.id), eq(listEntries.teamId, cur.teamId)));
      const already = mine.some(e => e.playerId === playerId
        || (!e.playerId && low(e.first) === low(who.firstName) && low(e.last) === low(who.lastName) && (!e.birthdate || !who.birthdate || e.birthdate === who.birthdate)));
      if (!already) {
        const [e] = await tx.insert(listEntries).values({
          leagueId: o.league.id, listId: list.id, teamId: cur.teamId, playerId, currentTeam: who.currentTeam,
          notes: `${d.name}: round ${cur.round}, pick ${cur.overall} overall`, addedBy: o.viewer.id,
        }).returning({ id: listEntries.id });
        entryId = e.id;
      }
    }

    await tx.update(draftPicks).set({
      prospectId: who.prospectId, playerId, entryId, playerName: name, position: who.position, birthdate: who.birthdate, hometown: who.hometown,
      currentTeam: who.currentTeam, skipped: false, madeBy: o.viewer.id, madeAt: new Date(),
    }).where(eq(draftPicks.id, cur.id));
    return (await advance(tx, d)) ? `Pick is in: ${name}. That was the last pick: the draft is complete.` : `Pick is in: ${name}.`;
  });
}
