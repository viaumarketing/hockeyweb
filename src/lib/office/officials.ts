// The league's officials: the list, their game assignments (crews), the days they can't work, their
// pay, and the invitation that links an official to their own account. Pure crew rules live in
// crews.ts; the pay and availability rules in lib/people/official-pay.ts and official-availability.ts.
import { and, asc, between, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { withActor } from '@/db/actor';
import { gameOfficials, games, leagues, officialBlackouts, officials, teams, users, userTokens, venues } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { displayName } from '@/lib/auth/permissions';
import { issueUserToken } from '@/lib/auth/user-tokens';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { addDays, formatDay, formatTime, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { resolveSettings } from '@/lib/hockey/settings';
import type { League } from '@/lib/leagues';
import { sendMail } from '@/lib/mail';
import { formatMoney } from '@/lib/money';
import { awayLookup, type Away } from '@/lib/people/official-availability';
import {
  leagueFee, officiatingSettings, payFor, payReport, resolveOfficiating, rolesInUse, unpaidLines, type Officiating, type PayLine, type PayRow,
} from '@/lib/people/official-pay';
import { actorFor, type Office } from './context';
import { allClashes, crewProblems, sameDayGames, suggestCrews, type Assignment, type CrewGame } from './crews';

export type OfficialRow = typeof officials.$inferSelect;
export type OfficialListRow = OfficialRow & { worked: number; upcoming: number; nextDate: string | null };

/** Every official of the league, with games worked and to come. */
export async function officialList(leagueId: number, timezone: string): Promise<OfficialListRow[]> {
  const today = todayIn(timezone);
  const rows = await db.select({
    o: officials,
    worked: sql<number>`count(${games.id}) filter (where ${games.status} = 'final')`,
    upcoming: sql<number>`count(${games.id}) filter (where ${games.status} in ('scheduled', 'postponed') and ${games.date} >= ${today} and not ${games.autoCancelled})`,
    nextDate: sql<string | null>`min(${games.date}) filter (where ${games.status} = 'scheduled' and ${games.date} >= ${today} and not ${games.autoCancelled})`,
  }).from(officials)
    .leftJoin(gameOfficials, eq(gameOfficials.officialId, officials.id))
    .leftJoin(games, eq(games.id, gameOfficials.gameId))
    .where(eq(officials.leagueId, leagueId))
    .groupBy(officials.id)
    .orderBy(sql`${officials.active} desc`, asc(officials.lastName), asc(officials.firstName));
  return rows.map(r => ({ ...r.o, worked: Number(r.worked), upcoming: Number(r.upcoming), nextDate: r.nextDate }));
}

export async function leagueOfficial(leagueId: number, id: number | null): Promise<OfficialRow | null> {
  if (!id) return null;
  const [r] = await db.select().from(officials).where(and(eq(officials.id, id), eq(officials.leagueId, leagueId))).limit(1);
  return r ?? null;
}

/** An official's games, newest last, with what each pays (fee and expenses set on the crew) and whether it was paid. */
export async function officialGames(leagueId: number, officialId: number) {
  return db.select({
    game: games, role: gameOfficials.role, slot: gameOfficials.slot, fee: gameOfficials.fee, expenses: gameOfficials.expenses, paidAt: gameOfficials.paidAt,
  })
    .from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(gameOfficials.officialId, officialId), eq(games.leagueId, leagueId)))
    .orderBy(asc(games.date), asc(games.time), asc(games.id));
}

export interface CrewMember {
  gameId: number;
  officialId: number;
  role: string;
  slot: number;
  firstName: string;
  lastName: string;
  number: string | null;
  active: boolean;
  /** what the game pays them, set on the crew (null: the league's fee) */
  fee: number | null;
  expenses: number | null;
  paidAt: Date | null;
}

/** The crews of these games. */
export async function crewsFor(gameIds: number[]): Promise<CrewMember[]> {
  if (!gameIds.length) return [];
  return db.select({
    gameId: gameOfficials.gameId, officialId: gameOfficials.officialId, role: gameOfficials.role, slot: gameOfficials.slot,
    firstName: officials.firstName, lastName: officials.lastName, number: officials.number, active: officials.active,
    fee: gameOfficials.fee, expenses: gameOfficials.expenses, paidAt: gameOfficials.paidAt,
  }).from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId))
    .where(inArray(gameOfficials.gameId, gameIds))
    .orderBy(asc(gameOfficials.role), asc(gameOfficials.slot));
}

/** Assignments of these officials in a date range (to see clashes with other games). */
export async function assignmentsAround(leagueId: number, from: string, to: string) {
  return db.select({ gameId: gameOfficials.gameId, officialId: gameOfficials.officialId, role: gameOfficials.role, slot: gameOfficials.slot })
    .from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(games.leagueId, leagueId), sql`${games.date} between ${from} and ${to}`, ne(games.status, 'cancelled')));
}

export interface OfficialInput {
  firstName: string;
  lastName: string;
  role: 'referee' | 'linesman';
  number: string | null;
  email: string | null;
  phone: string | null;
  level: string | null;
  notes: string | null;
  active: boolean;
}

/** Add or change an official. Two officials with the same name need different numbers. */
export async function saveOfficial(o: Office, id: number | null, input: OfficialInput): Promise<{ error?: string; field?: string; id?: number }> {
  const same = await db.select({ id: officials.id, number: officials.number }).from(officials)
    .where(and(
      eq(officials.leagueId, o.league.id), sql`lower(${officials.firstName}) = lower(${input.firstName})`, sql`lower(${officials.lastName}) = lower(${input.lastName})`,
      id ? ne(officials.id, id) : undefined,
    ));
  if (same.some(s => (s.number || '') === (input.number || ''))) {
    return { error: `There is already an official named ${input.firstName} ${input.lastName}${input.number ? ` wearing #${input.number}` : ''}. Give them different numbers to tell them apart.`, field: 'number' };
  }
  const savedId = await withActor(await actorFor(o, id ? `officials/${id}` : 'officials'), async tx => {
    if (id) {
      await tx.update(officials).set(input).where(and(eq(officials.id, id), eq(officials.leagueId, o.league.id)));
      return id;
    }
    const [r] = await tx.insert(officials).values({ ...input, leagueId: o.league.id }).returning({ id: officials.id });
    return r.id;
  });
  invalidateLeague(o.league.id);
  return { id: savedId };
}

/** Delete an official who never worked a game; otherwise they can only be made inactive. */
export async function removeOfficial(o: Office, off: OfficialRow): Promise<{ error?: string }> {
  const [worked] = await db.select({ n: sql<number>`count(*)` }).from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(gameOfficials.officialId, off.id), or(eq(games.status, 'final'), isNotNull(gameOfficials.paidAt))));
  if (Number(worked?.n ?? 0) > 0) return { error: `${off.firstName} ${off.lastName} has worked games, which keep their name. Make them inactive instead.` };
  await withActor(await actorFor(o, `officials/${off.id}`), async tx => {
    await tx.delete(officials).where(and(eq(officials.id, off.id), eq(officials.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  return {};
}

type Pick3 = { officialId: number; role: string; slot: number };

/**
 * Save the crews of several games at once. picks: gameId → the officials in each place.
 * Games and officials must belong to the league; inactive officials can keep games they had, not
 * get new ones; nobody twice on one game; an official already paid for a game stays on its crew.
 * Officials who stay on a crew keep the fee, expenses and payment set for them.
 */
export async function saveCrews(o: Office, picks: Map<number, Pick3[]>): Promise<{ error?: string; changed: number }> {
  const gameIds = [...picks.keys()];
  if (!gameIds.length) return { changed: 0 };
  const [owned, offs, before] = await Promise.all([
    db.select({ id: games.id, date: games.date }).from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds))),
    db.select().from(officials).where(eq(officials.leagueId, o.league.id)),
    crewsFor(gameIds),
  ]);
  const ownedDate = new Map(owned.map(g => [g.id, g.date]));
  const offMap = new Map(offs.map(x => [x.id, { ...x, name: `${x.firstName} ${x.lastName}` }]));
  const problems: string[] = [];
  const changes: { gameId: number; list: Pick3[]; had: CrewMember[] }[] = [];
  for (const [gameId, list] of picks) {
    if (!ownedDate.has(gameId)) continue;
    const had = before.filter(b => b.gameId === gameId);
    problems.push(...crewProblems(list, offMap, new Set(had.map(h => h.officialId))));
    for (const h of had) {
      if (h.paidAt && !list.some(x => x.officialId === h.officialId)) {
        problems.push(`${h.firstName} ${h.lastName} was paid for the game on ${formatDay(ownedDate.get(gameId), 'short')}: mark it unpaid on the Pay tab before taking them off its crew.`);
      }
    }
    const key = (l: Pick3[]) => l.map(x => `${x.role}:${x.slot}:${x.officialId}`).sort().join('|');
    if (key(had) !== key(list)) changes.push({ gameId, list, had });
  }
  if (problems.length) return { error: [...new Set(problems)].join(' '), changed: 0 };
  if (!changes.length) return { changed: 0 };
  await withActor(await actorFor(o, 'officials/assign'), async tx => {
    for (const c of changes) {
      const gone = c.had.filter(h => !c.list.some(x => x.officialId === h.officialId)).map(h => h.officialId);
      if (gone.length) await tx.delete(gameOfficials).where(and(eq(gameOfficials.gameId, c.gameId), inArray(gameOfficials.officialId, gone)));
      for (const x of c.list) {
        const was = c.had.find(h => h.officialId === x.officialId);
        if (!was) await tx.insert(gameOfficials).values({ gameId: c.gameId, ...x });
        else if (was.role !== x.role || was.slot !== x.slot) {
          await tx.update(gameOfficials).set({ role: x.role, slot: x.slot }).where(and(eq(gameOfficials.gameId, c.gameId), eq(gameOfficials.officialId, x.officialId)));
        }
      }
    }
  });
  invalidate(scopes.league(o.league.id), ...changes.map(c => scopes.game(c.gameId)));
  return { changed: changes.length };
}

/**
 * What to check before saving crews: officials newly put on a game on a day they're away, or who
 * would work another game that day. (Officials already on a game aren't asked about again.)
 */
export async function crewWarnings(leagueId: number, picks: Map<number, Pick3[]>): Promise<string[]> {
  const gameIds = [...picks.keys()];
  if (!gameIds.length) return [];
  const before = await crewsFor(gameIds);
  const newly = [...picks].flatMap(([gameId, list]) => list.filter(x => !before.some(b => b.gameId === gameId && b.officialId === x.officialId)).map(x => ({ gameId, officialId: x.officialId })));
  if (!newly.length) return [];
  const picked = await db.select({ date: games.date }).from(games).where(and(eq(games.leagueId, leagueId), inArray(games.id, gameIds)));
  const dates = picked.map(r => r.date).sort();
  if (!dates.length) return [];
  const [from, to] = [dates[0], dates.at(-1)!];
  const [away, around, offs, teamRows] = await Promise.all([
    leagueBlackouts(leagueId, { from, to }),
    assignmentsAround(leagueId, from, to),
    db.select({ id: officials.id, firstName: officials.firstName, lastName: officials.lastName }).from(officials).where(eq(officials.leagueId, leagueId)),
    db.select({ id: teams.id, abbr: teams.abbr }).from(teams).where(eq(teams.leagueId, leagueId)),
  ]);
  // the crews as they will be: the saved ones, with the picked games' crews as picked
  const after = [...around.filter(a => !picks.has(a.gameId)), ...[...picks].flatMap(([gameId, list]) => list.map(x => ({ gameId, officialId: x.officialId })))];
  const ids = [...new Set([...gameIds, ...after.map(a => a.gameId)])];
  const gameRows = await db.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
    .from(games).where(and(eq(games.leagueId, leagueId), inArray(games.id, ids), notInArray(games.status, ['cancelled', 'postponed']), eq(games.autoCancelled, false)));
  const byId = new Map<number, CrewGame>(gameRows.map(g => [g.id, { ...g, time: g.time ? g.time.slice(0, 5) : null }]));
  const abbr = new Map(teamRows.map(t => [t.id, t.abbr]));
  const name = new Map(offs.map(x => [x.id, `${x.firstName} ${x.lastName}`]));
  const label = (g: CrewGame) => `${abbr.get(g.awayTeamId) ?? '?'} at ${abbr.get(g.homeTeamId) ?? '?'}, ${formatTime(g.time)}`;
  const isAway = awayLookup(away);
  const out: string[] = [];
  for (const n of newly) {
    const g = byId.get(n.gameId);
    if (!g) continue;
    const who = name.get(n.officialId) ?? 'An official';
    const a = isAway(n.officialId, g.date);
    if (a) out.push(`${who} is away on ${formatDay(g.date, 'short')}${a.note ? ` (${a.note})` : ''}.`);
    const others = sameDayGames(n.officialId, g, byId, after);
    if (others.length) out.push(`${who} is also on ${others.map(label).join(' and ')} on ${formatDay(g.date, 'short')}.`);
  }
  return [...new Set(out)];
}

/** Add suggested officials to empty places (checked again: the crews may have changed). */
export async function addAssignments(o: Office, list: Assignment[]): Promise<number> {
  if (!list.length) return 0;
  const gameIds = [...new Set(list.map(a => a.gameId))];
  const [owned, offs, current] = await Promise.all([
    db.select({ id: games.id }).from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds))),
    db.select({ id: officials.id, role: officials.role, active: officials.active }).from(officials).where(eq(officials.leagueId, o.league.id)),
    crewsFor(gameIds),
  ]);
  const ownedIds = new Set(owned.map(g => g.id));
  const offMap = new Map(offs.map(x => [x.id, x]));
  const rows = list.filter(a => {
    const off = offMap.get(a.officialId);
    return ownedIds.has(a.gameId) && off?.active && off.role === a.role
      && !current.some(c => c.gameId === a.gameId && (c.officialId === a.officialId || (c.role === a.role && c.slot === a.slot)));
  });
  if (!rows.length) return 0;
  await withActor(await actorFor(o, 'officials/assign'), async tx => {
    await tx.insert(gameOfficials).values(rows).onConflictDoNothing();
  });
  invalidate(scopes.league(o.league.id), ...gameIds.map(id => scopes.game(id)));
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// The crews board: every game in a date range with its places to fill
// ---------------------------------------------------------------------------------------------

export interface BoardGame extends CrewGame {
  seasonId: number;
  status: string;
  gameType: string;
  venue: string | null;
}

export interface CrewBoard {
  games: BoardGame[];
  officials: OfficialRow[];
  /** saved crews, plus suggestions when asked for */
  assignments: Assignment[];
  /** "gameId:role:slot" of the suggested places */
  suggested: Set<string>;
  /** "gameId:officialId" of officials working another game too close to this one */
  clash: Map<string, CrewGame[]>;
  /** the days officials can't work, among these dates */
  away: BlackoutRow[];
}

export async function crewBoard(leagueId: number, from: string, to: string, suggest: boolean): Promise<CrewBoard> {
  const rows = await db.select({
    id: games.id, seasonId: games.seasonId, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
    status: games.status, gameType: games.gameType, venueName: games.venueName, venue: venues.name,
  }).from(games).leftJoin(venues, eq(venues.id, games.venueId))
    .where(and(eq(games.leagueId, leagueId), sql`${games.date} between ${from} and ${to}`, ne(games.status, 'cancelled'), eq(games.autoCancelled, false)))
    .orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(400);
  const list: BoardGame[] = rows.map(r => ({ ...r, time: r.time ? r.time.slice(0, 5) : null, venue: r.venueName || r.venue || null }));
  const [crew, offs, away] = await Promise.all([
    crewsFor(list.map(g => g.id)),
    db.select().from(officials).where(eq(officials.leagueId, leagueId)).orderBy(asc(officials.lastName), asc(officials.firstName)),
    leagueBlackouts(leagueId, { from, to }),
  ]);
  const saved: Assignment[] = crew.map(c => ({ gameId: c.gameId, officialId: c.officialId, role: c.role, slot: c.slot }));
  const open = list.filter(g => g.status === 'scheduled' || g.status === 'postponed');
  const isAway = awayLookup(away);
  const added = suggest ? suggestCrews(open, offs, saved, (id, date) => !!isAway(id, date)) : [];
  const assignments = [...saved, ...added];
  const byId = new Map(list.map(g => [g.id, g as CrewGame]));
  const clash = new Map<string, CrewGame[]>();
  for (const c of allClashes(assignments, byId)) {
    for (const [g, other] of [[c.a, c.b], [c.b, c.a]] as const) {
      const k = `${g.id}:${c.officialId}`;
      clash.set(k, [...(clash.get(k) || []), other]);
    }
  }
  return { games: list, officials: offs, assignments, suggested: new Set(added.map(a => `${a.gameId}:${a.role}:${a.slot}`)), clash, away };
}

// ---------------------------------------------------------------------------------------------
// Days officials can't work
// ---------------------------------------------------------------------------------------------

export type BlackoutRow = typeof officialBlackouts.$inferSelect & {
  firstName: string;
  lastName: string;
  number: string | null;
  active: boolean;
  /** the official's own account: a period they marked themselves has createdBy = officialUserId */
  officialUserId: number | null;
  byName: string | null;
  byEmail: string | null;
};

/** The league's periods away: of one official, or of everyone; those that end from `from` on and start by `to`. */
export async function leagueBlackouts(leagueId: number, opts: { id?: number; officialId?: number; from?: string; to?: string; before?: string; limit?: number } = {}): Promise<BlackoutRow[]> {
  return db.select({
    ...getTableColumns(officialBlackouts),
    firstName: officials.firstName, lastName: officials.lastName, number: officials.number, active: officials.active, officialUserId: officials.userId,
    byName: users.name, byEmail: users.email,
  }).from(officialBlackouts)
    .innerJoin(officials, eq(officials.id, officialBlackouts.officialId))
    .leftJoin(users, eq(users.id, officialBlackouts.createdBy))
    .where(and(
      eq(officialBlackouts.leagueId, leagueId),
      opts.id ? eq(officialBlackouts.id, opts.id) : undefined,
      opts.officialId ? eq(officialBlackouts.officialId, opts.officialId) : undefined,
      opts.from ? gte(officialBlackouts.endsOn, opts.from) : undefined,
      opts.to ? lte(officialBlackouts.startsOn, opts.to) : undefined,
      opts.before ? sql`${officialBlackouts.endsOn} < ${opts.before}` : undefined,
    ))
    .orderBy(...(opts.before ? [desc(officialBlackouts.endsOn), desc(officialBlackouts.id)] : [asc(officialBlackouts.startsOn), asc(officialBlackouts.endsOn), asc(officialBlackouts.id)]))
    .limit(opts.limit ?? 2000);
}

/** Who marked a period: "Marked by Alex" (the official) or the office person's name. */
export function markedBy(b: Pick<BlackoutRow, 'createdBy' | 'officialUserId' | 'firstName' | 'byName' | 'byEmail'>): string {
  if (b.createdBy && b.createdBy === b.officialUserId) return `Marked by ${b.firstName}`;
  if (b.byName || b.byEmail) return `Added by ${b.byName?.trim() || b.byEmail!.split('@')[0]}`;
  return 'Added by the league office';
}

/** The league office marks days an official can't work. The same days marked again only change the note. */
export async function addBlackout(o: Office, off: OfficialRow, away: Away): Promise<{ id: number; same: boolean }> {
  const [same] = await db.select({ id: officialBlackouts.id, note: officialBlackouts.note }).from(officialBlackouts)
    .where(and(eq(officialBlackouts.officialId, off.id), eq(officialBlackouts.startsOn, away.startsOn), eq(officialBlackouts.endsOn, away.endsOn))).limit(1);
  const id = await withActor(await actorFor(o, 'officials/availability'), async tx => {
    if (same) {
      if (away.note && away.note !== same.note) await tx.update(officialBlackouts).set({ note: away.note }).where(eq(officialBlackouts.id, same.id));
      return same.id;
    }
    const [r] = await tx.insert(officialBlackouts).values({ leagueId: o.league.id, officialId: off.id, ...away, createdBy: o.viewer.id }).returning({ id: officialBlackouts.id });
    return r.id;
  });
  return { id, same: !!same };
}

/** Take a period off (the league office). Null when it isn't one of the league's. */
export async function removeBlackout(o: Office, id: number): Promise<BlackoutRow | null> {
  const [row] = await leagueBlackouts(o.league.id, { id, limit: 1 });
  if (!row) return null;
  await withActor(await actorFor(o, 'officials/availability'), tx => tx.delete(officialBlackouts)
    .where(and(eq(officialBlackouts.id, id), eq(officialBlackouts.leagueId, o.league.id))));
  return row;
}

/** Games officials are on the crew of while they are away (games that are still on, in these dates). */
export async function awayConflicts(leagueId: number, from: string, to: string, officialId?: number) {
  const rows = await db.select({
    blackoutId: officialBlackouts.id, officialId: gameOfficials.officialId, gameId: games.id, date: games.date, time: games.time,
    homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, status: games.status,
  }).from(gameOfficials)
    .innerJoin(games, eq(games.id, gameOfficials.gameId))
    .innerJoin(officialBlackouts, and(eq(officialBlackouts.officialId, gameOfficials.officialId), lte(officialBlackouts.startsOn, games.date), gte(officialBlackouts.endsOn, games.date)))
    .where(and(
      eq(games.leagueId, leagueId), between(games.date, from, to), notInArray(games.status, ['cancelled', 'postponed']), eq(games.autoCancelled, false),
      officialId ? eq(gameOfficials.officialId, officialId) : undefined,
    ))
    .orderBy(asc(games.date), asc(games.time), asc(games.id), asc(officialBlackouts.id));
  // two periods away that overlap give the same assignment twice: once is enough
  const seen = new Set<string>();
  return rows.filter(r => !seen.has(`${r.gameId}:${r.officialId}`) && !!seen.add(`${r.gameId}:${r.officialId}`));
}

/** How many games of the next two weeks have an official on their crew who is away that day (for the dashboard). */
export async function crewsWithAwayOfficial(leagueId: number, today: string): Promise<number> {
  return new Set((await awayConflicts(leagueId, today, addDays(today, 13))).map(r => r.gameId)).size;
}

// ---------------------------------------------------------------------------------------------
// Pay
// ---------------------------------------------------------------------------------------------

/** The league's fees and currency (settings.officiating), the currency defaulting to the store's. */
export const officiatingOf = (league: Pick<League, 'settings' | 'rules'>): Officiating =>
  resolveOfficiating(league.settings, league.rules?.video?.gamePass?.currency);

/** Roles with a fee to set: referee and linesman, and any other the league's crews or settings have. */
export async function leagueRoles(leagueId: number, o: Officiating): Promise<string[]> {
  const [crewRoles, offRoles] = await Promise.all([
    db.selectDistinct({ role: gameOfficials.role }).from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId)).where(eq(games.leagueId, leagueId)),
    db.selectDistinct({ role: officials.role }).from(officials).where(eq(officials.leagueId, leagueId)),
  ]);
  return rolesInUse(Object.keys(o.fees), crewRoles.map(r => r.role), offRoles.map(r => r.role));
}

/** Save the league's fees and currency. */
export async function saveOfficiating(o: Office, value: Officiating): Promise<void> {
  await withActor(await actorFor(o, 'officials/pay'), async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}), officiating: officiatingSettings(value) };
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
  });
  invalidateLeague(o.league.id);
}

export interface PayGameRow extends PayRow {
  slot: number;
  homeTeamId: number;
  awayTeamId: number;
  paidBy: number | null;
  paidByName: string | null;
}

/** Every official on a crew of a game in these dates (or one official's), with the game. */
export async function payRows(leagueId: number, from: string, to: string, officialId?: number | null): Promise<PayGameRow[]> {
  const rows = await db.select({
    gameId: gameOfficials.gameId, officialId: gameOfficials.officialId, role: gameOfficials.role, slot: gameOfficials.slot,
    fee: gameOfficials.fee, expenses: gameOfficials.expenses, paidAt: gameOfficials.paidAt, paidBy: gameOfficials.paidBy, paidByName: users.name,
    date: games.date, time: games.time, gameType: games.gameType, status: games.status, autoCancelled: games.autoCancelled,
    homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(gameOfficials)
    .innerJoin(games, eq(games.id, gameOfficials.gameId))
    .leftJoin(users, eq(users.id, gameOfficials.paidBy))
    .where(and(eq(games.leagueId, leagueId), between(games.date, from, to), officialId ? eq(gameOfficials.officialId, officialId) : undefined))
    .orderBy(asc(games.date), asc(games.time), asc(games.id), asc(gameOfficials.role), asc(gameOfficials.slot));
  return rows.map(r => ({ ...r, time: r.time ? r.time.slice(0, 5) : null }));
}

/**
 * Mark the games worked in these dates and not paid yet as paid (one official's, or everyone's): when
 * and by whom. The fee each one paid is kept on the crew, so a later change to the league's fees
 * doesn't change what was paid.
 */
export async function markPaid(o: Office, opts: { officialId: number | null; from: string; to: string }): Promise<{ games: number; total: number; officials: number }> {
  const today = todayIn(o.league.timezone);
  const report = payReport(await payRows(o.league.id, opts.from, opts.to, opts.officialId), officiatingOf(o.league), today);
  const lines = unpaidLines(report, opts.officialId);
  if (!lines.length) return { games: 0, total: 0, officials: 0 };
  const now = new Date();
  const done = await withActor(await actorFor(o, 'officials/pay'), async tx => {
    const marked: PayLine<PayGameRow>[] = [];
    for (const l of lines) {
      const r = await tx.update(gameOfficials).set({ paidAt: now, paidBy: o.viewer.id, fee: l.row.fee ?? l.pay.fee })
        .where(and(eq(gameOfficials.gameId, l.row.gameId), eq(gameOfficials.officialId, l.row.officialId), isNull(gameOfficials.paidAt)))
        .returning({ gameId: gameOfficials.gameId });
      if (r.length) marked.push(l);
    }
    return marked;
  });
  return { games: done.length, total: done.reduce((n, l) => n + l.pay.total, 0), officials: new Set(done.map(l => l.row.officialId)).size };
}

/**
 * Take a payment back (marked by mistake). A fee that is the league's own goes back to following the
 * league's fees.
 */
export async function markUnpaid(o: Office, gameId: number, officialId: number): Promise<{ error?: string }> {
  const [row] = await db.select({ role: gameOfficials.role, fee: gameOfficials.fee, paidAt: gameOfficials.paidAt, gameType: games.gameType })
    .from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(gameOfficials.gameId, gameId), eq(gameOfficials.officialId, officialId), eq(games.leagueId, o.league.id))).limit(1);
  if (!row) return { error: 'That official is no longer on the game’s crew.' };
  if (!row.paidAt) return { error: 'That game isn’t marked paid.' };
  const fee = row.fee != null && row.fee === leagueFee(officiatingOf(o.league), row.role, row.gameType) ? null : row.fee;
  await withActor(await actorFor(o, 'officials/pay'), tx => tx.update(gameOfficials).set({ paidAt: null, paidBy: null, fee })
    .where(and(eq(gameOfficials.gameId, gameId), eq(gameOfficials.officialId, officialId))));
  return {};
}

/**
 * Fees and expenses for each official on one game's crew (null fee: the league's). An official already
 * paid keeps what they were paid.
 */
export async function saveCrewPay(o: Office, gameId: number, entries: { officialId: number; fee: number | null; expenses: number | null }[]): Promise<{ error?: string; changed: number }> {
  const [g] = await db.select({ id: games.id }).from(games).where(and(eq(games.id, gameId), eq(games.leagueId, o.league.id))).limit(1);
  if (!g) return { error: 'This game was deleted.', changed: 0 };
  const crew = await crewsFor([gameId]);
  const changes: typeof entries = [];
  for (const e of entries) {
    const m = crew.find(c => c.officialId === e.officialId);
    if (!m) continue;
    if (m.fee === e.fee && (m.expenses ?? null) === e.expenses) continue;
    if (m.paidAt) return { error: `${m.firstName} ${m.lastName} was paid for this game already. Mark it unpaid on the Pay tab to change the amount.`, changed: 0 };
    changes.push(e);
  }
  if (!changes.length) return { changed: 0 };
  await withActor(await actorFor(o, `officials/games/${gameId}`), async tx => {
    for (const e of changes) {
      await tx.update(gameOfficials).set({ fee: e.fee, expenses: e.expenses })
        .where(and(eq(gameOfficials.gameId, gameId), eq(gameOfficials.officialId, e.officialId), isNull(gameOfficials.paidAt)));
    }
  });
  return { changed: changes.length };
}

/** One official's pay: everything unpaid (worked), and what was paid since `paidSince`, with the games. */
export async function officialPaySummary(league: Pick<League, 'id' | 'timezone' | 'settings' | 'rules'>, officialId: number, paidSince: string) {
  const today = todayIn(league.timezone);
  const rows = await payRows(league.id, addDays(today, -730), today, officialId);
  const report = payReport(rows, officiatingOf(league), today);
  const lines = report.officials[0]?.lines.filter(l => l.state === 'worked') ?? [];
  const since = new Date(`${paidSince}T00:00:00Z`).getTime();
  const unpaid = lines.filter(l => !l.row.paidAt);
  const paid = lines.filter(l => l.row.paidAt && l.row.paidAt.getTime() >= since);
  return {
    unpaid: { total: unpaid.reduce((n, l) => n + l.pay.total, 0), games: unpaid.length, lines: unpaid },
    paid: { total: paid.reduce((n, l) => n + l.pay.total, 0), games: paid.length, lines: paid.reverse() },
  };
}

// ---------------------------------------------------------------------------------------------
// An official's own account: the invitation that links it, and their page (My officiating)
// ---------------------------------------------------------------------------------------------

/** What an invitation to sign in as an official carries (a user token of kind invite). */
export interface OfficialInviteData {
  kind: 'official';
  leagueId: number;
  officialId: number;
  invitedBy: number | null;
  invitedByName: string | null;
}

export function readOfficialInvite(data: unknown): OfficialInviteData | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const leagueId = Number(d.leagueId);
  const officialId = Number(d.officialId);
  if (d.kind !== 'official' || !Number.isInteger(leagueId) || leagueId <= 0 || !Number.isInteger(officialId) || officialId <= 0) return null;
  return { kind: 'official', leagueId, officialId, invitedBy: Number(d.invitedBy) || null, invitedByName: d.invitedByName == null ? null : String(d.invitedByName) };
}

const officialInviteOf = (leagueId: number, officialId: number) => and(
  eq(userTokens.kind, 'invite'), isNull(userTokens.usedAt),
  sql`${userTokens.data} ->> 'kind' = 'official'`,
  sql`${userTokens.data} ->> 'officialId' = ${String(officialId)}`,
  sql`${userTokens.data} ->> 'leagueId' = ${String(leagueId)}`,
);

/** The official's invitation that still works, if any. */
export async function pendingOfficialInvite(leagueId: number, officialId: number) {
  const [row] = await db.select({ email: userTokens.email, createdAt: userTokens.createdAt, expiresAt: userTokens.expiresAt, data: userTokens.data })
    .from(userTokens).where(and(officialInviteOf(leagueId, officialId), gt(userTokens.expiresAt, new Date())))
    .orderBy(desc(userTokens.createdAt)).limit(1);
  return row ? { email: row.email, createdAt: row.createdAt, expiresAt: row.expiresAt, invitedByName: readOfficialInvite(row.data)?.invitedByName ?? null } : null;
}

/** The official's invitations stop working. */
export async function revokeOfficialInvites(leagueId: number, officialId: number): Promise<number> {
  const r = await db.update(userTokens).set({ usedAt: new Date() }).where(officialInviteOf(leagueId, officialId)).returning({ email: userTokens.email });
  return r.length;
}

/**
 * Invite an official to sign in: a link to their email address (it works once, for two weeks; an
 * earlier one stops working). Following it, they sign in or create their account, and their account
 * is linked to the official.
 */
export async function inviteOfficial(o: Office, off: OfficialRow & { email: string }): Promise<{ token: string; mailId: number | null }> {
  const email = off.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  const by = { id: o.viewer.id, name: displayName(o.viewer) };
  const data: OfficialInviteData = { kind: 'official', leagueId: o.league.id, officialId: off.id, invitedBy: by.id, invitedByName: by.name };
  const token = await db.transaction(async tx => {
    await tx.update(userTokens).set({ usedAt: new Date() }).where(officialInviteOf(o.league.id, off.id));
    return issueUserToken({ kind: 'invite', email, userId: existing?.id ?? null, data: { ...data } }, tx);
  });
  const mailId = await sendMail({
    to: email,
    subject: `${o.league.name}: sign in to see your games and pay`,
    heading: `Your officiating in ${o.league.name}`,
    lines: [
      `${by.name} invited you to sign in to ${o.league.name} as an official.`,
      'With your account you see your coming games and crews, mark the days you can’t work, and follow your pay.',
      existing
        ? 'Accept with the button below; you’ll sign in with your account if you aren’t signed in already.'
        : 'Accept with the button below and choose a password: that creates your account.',
    ],
    button: { label: 'Accept the invitation', url: `${env.appUrl}/my/officiating/join/${token}` },
    after: ['The link works once, for 14 days. If you weren’t expecting this, you can ignore it.'],
    leagueId: o.league.id,
    userId: existing?.id ?? null,
    kind: 'invite',
  });
  return { token, mailId };
}

export interface OfficialInviteView {
  email: string;
  data: OfficialInviteData;
  league: { id: number; slug: string; name: string; timezone: string };
  official: { id: number; firstName: string; lastName: string; userId: number | null };
  hasAccount: boolean;
  expiresAt: Date;
}

/** What the person following an invitation link is offered (null: not an official's invitation, or nothing left to link). */
export async function describeOfficialInvite(row: { email: string; data: unknown; expiresAt: Date } | null): Promise<OfficialInviteView | null> {
  const data = readOfficialInvite(row?.data);
  if (!row || !data) return null;
  const [found] = await db.select({
    leagueId: leagues.id, slug: leagues.slug, name: leagues.name, timezone: leagues.timezone, status: leagues.status,
    id: officials.id, firstName: officials.firstName, lastName: officials.lastName, userId: officials.userId,
  }).from(officials).innerJoin(leagues, eq(leagues.id, officials.leagueId))
    .where(and(eq(officials.id, data.officialId), eq(officials.leagueId, data.leagueId))).limit(1);
  if (!found || found.status === 'archived') return null;
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, row.email)).limit(1);
  return {
    email: row.email, data, expiresAt: row.expiresAt, hasAccount: !!u,
    league: { id: found.leagueId, slug: found.slug, name: found.name, timezone: found.timezone },
    official: { id: found.id, firstName: found.firstName, lastName: found.lastName, userId: found.userId },
  };
}

/** Link an account to the official an accepted invitation names. Returns why it can't, or null when done. */
export async function linkOfficial(tx: Tx, data: OfficialInviteData, userId: number): Promise<string | null> {
  const [off] = await tx.select({ id: officials.id, userId: officials.userId }).from(officials)
    .where(and(eq(officials.id, data.officialId), eq(officials.leagueId, data.leagueId))).for('update').limit(1);
  if (!off) return 'The league removed this official. Ask the league office for a new invitation.';
  if (off.userId === userId) return null;
  if (off.userId) return 'This official is already linked to another account. Ask the league office.';
  const [other] = await tx.select({ id: officials.id }).from(officials)
    .where(and(eq(officials.leagueId, data.leagueId), eq(officials.userId, userId), ne(officials.id, off.id))).limit(1);
  if (other) return 'Your account is already linked to another official of this league. Ask the league office.';
  await tx.update(officials).set({ userId }).where(eq(officials.id, off.id));
  return null;
}

/** The office unlinks an official's account: they no longer see the league's games and pay. */
export async function unlinkOfficial(o: Office, off: OfficialRow): Promise<void> {
  await withActor(await actorFor(o, `officials/${off.id}`), tx => tx.update(officials).set({ userId: null })
    .where(and(eq(officials.id, off.id), eq(officials.leagueId, o.league.id))));
}

/** The account's email, for the official's office page. */
export async function accountOf(userId: number | null) {
  if (!userId) return null;
  const [u] = await db.select({ id: users.id, email: users.email, name: users.name, lastLoginAt: users.lastLoginAt }).from(users).where(eq(users.id, userId)).limit(1);
  return u ?? null;
}

export interface MyOfficial {
  official: OfficialRow;
  league: { id: number; slug: string; name: string; shortName: string | null; timezone: string; settings: LeagueSettings; rules: League['rules'] };
  /** today in the league's time zone */
  today: string;
  officiating: Officiating;
}

/** The official records linked to an account, in every league that is still running. */
export async function myOfficials(userId: number): Promise<MyOfficial[]> {
  const rows = await db.select({
    official: officials,
    league: { id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, timezone: leagues.timezone, settings: leagues.settings },
  }).from(officials).innerJoin(leagues, eq(leagues.id, officials.leagueId))
    .where(and(eq(officials.userId, userId), ne(leagues.status, 'archived')))
    .orderBy(asc(leagues.sortOrder), asc(leagues.name));
  return rows.map(r => {
    const league = { ...r.league, rules: resolveSettings(r.league.settings) };
    return { official: r.official, league, today: todayIn(league.timezone), officiating: officiatingOf(league) };
  });
}

/** Is the account linked to an official (for the link on My Hockey)? */
export async function isOfficialUser(userId: number): Promise<boolean> {
  const [r] = await db.select({ id: officials.id }).from(officials).innerJoin(leagues, eq(leagues.id, officials.leagueId))
    .where(and(eq(officials.userId, userId), ne(leagues.status, 'archived'))).limit(1);
  return !!r;
}

export interface MyGame {
  leagueId: number;
  officialId: number;
  gameId: number;
  date: string;
  time: string | null;
  gameType: string;
  status: string;
  venue: string | null;
  home: { city: string; name: string; abbr: string };
  away: { city: string; name: string; abbr: string };
  role: string;
  /** what the game pays (the fee set on the crew, else the league's) and the expenses */
  fee: number;
  expenses: number;
  feeKnown: boolean;
  crew: { officialId: number; name: string; role: string; slot: number; me: boolean }[];
}

/** The account's coming games in every league (today on), each with its crew and venue. */
export async function myUpcoming(mine: MyOfficial[], limit = 60): Promise<MyGame[]> {
  if (!mine.length) return [];
  const out: MyGame[] = [];
  for (const m of mine) {
    const rows = await db.select({
      gameId: games.id, date: games.date, time: games.time, gameType: games.gameType, status: games.status,
      venueName: games.venueName, venue: venues.name, venueCity: venues.city, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
      role: gameOfficials.role, fee: gameOfficials.fee, expenses: gameOfficials.expenses,
    }).from(gameOfficials)
      .innerJoin(games, eq(games.id, gameOfficials.gameId))
      .leftJoin(venues, eq(venues.id, games.venueId))
      .where(and(eq(gameOfficials.officialId, m.official.id), eq(games.leagueId, m.league.id), gte(games.date, m.today), ne(games.status, 'cancelled'), eq(games.autoCancelled, false)))
      .orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(limit);
    if (!rows.length) continue;
    const teamIds = [...new Set(rows.flatMap(r => [r.homeTeamId, r.awayTeamId]))];
    const [teamRows, crew] = await Promise.all([
      db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(inArray(teams.id, teamIds)),
      crewsFor(rows.map(r => r.gameId)),
    ]);
    const team = new Map(teamRows.map(t => [t.id, t]));
    const unknown = { city: '', name: 'To be decided', abbr: 'TBD' };
    for (const r of rows) {
      const pay = payFor({ role: r.role, gameType: r.gameType, fee: r.fee, expenses: r.expenses }, m.officiating);
      out.push({
        leagueId: m.league.id, officialId: m.official.id, gameId: r.gameId, date: r.date, time: r.time ? r.time.slice(0, 5) : null,
        gameType: r.gameType, status: r.status,
        venue: r.venueName || (r.venue ? `${r.venue}${r.venueCity ? `, ${r.venueCity}` : ''}` : null),
        home: team.get(r.homeTeamId) ?? unknown, away: team.get(r.awayTeamId) ?? unknown,
        role: r.role, fee: pay.fee, expenses: pay.expenses, feeKnown: pay.source !== 'none',
        crew: crew.filter(c => c.gameId === r.gameId).map(c => ({
          officialId: c.officialId, name: `${c.firstName} ${c.lastName}`, role: c.role, slot: c.slot, me: c.officialId === m.official.id,
        })),
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.gameId - b.gameId).slice(0, limit);
}

/** The account's periods away that aren't over, in every league. */
export async function myBlackouts(mine: MyOfficial[]) {
  if (!mine.length) return [];
  const earliest = mine.map(m => m.today).sort()[0];
  const rows = await db.select(getTableColumns(officialBlackouts)).from(officialBlackouts)
    .where(and(inArray(officialBlackouts.officialId, mine.map(m => m.official.id)), gte(officialBlackouts.endsOn, earliest)))
    .orderBy(asc(officialBlackouts.startsOn), asc(officialBlackouts.endsOn), asc(officialBlackouts.id));
  const todayOf = new Map(mine.map(m => [m.official.id, m.today]));
  return rows.filter(r => r.endsOn >= (todayOf.get(r.officialId) ?? earliest));
}

/** Mark the account's days away in these of its leagues (the same days marked again only change the note). */
export async function addMyBlackouts(viewer: { id: number; name: string | null; email: string }, chosen: MyOfficial[], away: Away): Promise<number> {
  if (!chosen.length) return 0;
  const existing = await db.select({ id: officialBlackouts.id, officialId: officialBlackouts.officialId, note: officialBlackouts.note }).from(officialBlackouts)
    .where(and(inArray(officialBlackouts.officialId, chosen.map(m => m.official.id)), eq(officialBlackouts.startsOn, away.startsOn), eq(officialBlackouts.endsOn, away.endsOn)));
  let added = 0;
  await withActor({ userId: viewer.id, name: displayName(viewer), role: 'official', leagueId: chosen.length === 1 ? chosen[0].league.id : null, via: 'my officiating' }, async tx => {
    for (const m of chosen) {
      const same = existing.find(e => e.officialId === m.official.id);
      if (same) {
        if (away.note && away.note !== same.note) await tx.update(officialBlackouts).set({ note: away.note }).where(eq(officialBlackouts.id, same.id));
        continue;
      }
      await tx.insert(officialBlackouts).values({ leagueId: m.league.id, officialId: m.official.id, ...away, createdBy: viewer.id });
      added++;
    }
  });
  return added;
}

/** Take the account's own periods away off (only theirs). Returns how many went. */
export async function removeMyBlackouts(viewer: { id: number; name: string | null; email: string }, mine: MyOfficial[], ids: number[]): Promise<number> {
  const own = mine.map(m => m.official.id);
  if (!own.length || !ids.length) return 0;
  const rows = await db.select({ id: officialBlackouts.id, leagueId: officialBlackouts.leagueId }).from(officialBlackouts)
    .where(and(inArray(officialBlackouts.id, ids), inArray(officialBlackouts.officialId, own)));
  if (!rows.length) return 0;
  const leagueIds = [...new Set(rows.map(r => r.leagueId))];
  await withActor({ userId: viewer.id, name: displayName(viewer), role: 'official', leagueId: leagueIds.length === 1 ? leagueIds[0] : null, via: 'my officiating' },
    tx => tx.delete(officialBlackouts).where(inArray(officialBlackouts.id, rows.map(r => r.id))));
  return rows.length;
}

/** "$75.00" in the league's currency, for pages and messages. */
export const money = (cents: number, o: Pick<Officiating, 'currency'>) => formatMoney(cents, o.currency);
