// The league's officials and their game assignments (crews). Pure crew rules live in crews.ts.
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { gameOfficials, games, officials, venues } from '@/db/schema';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { actorFor, type Office } from './context';
import { allClashes, crewProblems, suggestCrews, type Assignment, type CrewGame } from './crews';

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

/** An official's games, newest last. */
export async function officialGames(leagueId: number, officialId: number) {
  return db.select({ game: games, role: gameOfficials.role, slot: gameOfficials.slot })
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
}

/** The crews of these games. */
export async function crewsFor(gameIds: number[]): Promise<CrewMember[]> {
  if (!gameIds.length) return [];
  return db.select({
    gameId: gameOfficials.gameId, officialId: gameOfficials.officialId, role: gameOfficials.role, slot: gameOfficials.slot,
    firstName: officials.firstName, lastName: officials.lastName, number: officials.number, active: officials.active,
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
    .where(and(eq(gameOfficials.officialId, off.id), eq(games.status, 'final')));
  if (Number(worked?.n ?? 0) > 0) return { error: `${off.firstName} ${off.lastName} has worked games, which keep their name. Make them inactive instead.` };
  await withActor(await actorFor(o, `officials/${off.id}`), async tx => {
    await tx.delete(officials).where(and(eq(officials.id, off.id), eq(officials.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  return {};
}

/**
 * Save the crews of several games at once. picks: gameId → the officials in each place.
 * Games and officials must belong to the league; inactive officials can keep games they had, not
 * get new ones; nobody twice on one game.
 */
export async function saveCrews(o: Office, picks: Map<number, { officialId: number; role: string; slot: number }[]>): Promise<{ error?: string; changed: number }> {
  const gameIds = [...picks.keys()];
  if (!gameIds.length) return { changed: 0 };
  const [owned, offs, before] = await Promise.all([
    db.select({ id: games.id }).from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds))),
    db.select().from(officials).where(eq(officials.leagueId, o.league.id)),
    crewsFor(gameIds),
  ]);
  const ownedIds = new Set(owned.map(g => g.id));
  const offMap = new Map(offs.map(x => [x.id, { ...x, name: `${x.firstName} ${x.lastName}` }]));
  const problems: string[] = [];
  const changes: { gameId: number; list: { officialId: number; role: string; slot: number }[] }[] = [];
  for (const [gameId, list] of picks) {
    if (!ownedIds.has(gameId)) continue;
    const had = before.filter(b => b.gameId === gameId);
    problems.push(...crewProblems(list, offMap, new Set(had.map(h => h.officialId))));
    const key = (l: { officialId: number; role: string; slot: number }[]) => l.map(x => `${x.role}:${x.slot}:${x.officialId}`).sort().join('|');
    if (key(had) !== key(list)) changes.push({ gameId, list });
  }
  if (problems.length) return { error: [...new Set(problems)].join(' '), changed: 0 };
  if (!changes.length) return { changed: 0 };
  await withActor(await actorFor(o, 'officials/assign'), async tx => {
    for (const c of changes) {
      await tx.delete(gameOfficials).where(eq(gameOfficials.gameId, c.gameId));
      if (c.list.length) await tx.insert(gameOfficials).values(c.list.map(x => ({ gameId: c.gameId, ...x })));
    }
  });
  invalidate(scopes.league(o.league.id), ...changes.map(c => scopes.game(c.gameId)));
  return { changed: changes.length };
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
}

export async function crewBoard(leagueId: number, from: string, to: string, suggest: boolean): Promise<CrewBoard> {
  const rows = await db.select({
    id: games.id, seasonId: games.seasonId, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
    status: games.status, venueName: games.venueName, venue: venues.name,
  }).from(games).leftJoin(venues, eq(venues.id, games.venueId))
    .where(and(eq(games.leagueId, leagueId), sql`${games.date} between ${from} and ${to}`, ne(games.status, 'cancelled'), eq(games.autoCancelled, false)))
    .orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(400);
  const list: BoardGame[] = rows.map(r => ({ ...r, time: r.time ? r.time.slice(0, 5) : null, venue: r.venueName || r.venue || null }));
  const [crew, offs] = await Promise.all([
    crewsFor(list.map(g => g.id)),
    db.select().from(officials).where(eq(officials.leagueId, leagueId)).orderBy(asc(officials.lastName), asc(officials.firstName)),
  ]);
  const saved: Assignment[] = crew.map(c => ({ gameId: c.gameId, officialId: c.officialId, role: c.role, slot: c.slot }));
  const open = list.filter(g => g.status === 'scheduled' || g.status === 'postponed');
  const added = suggest ? suggestCrews(open, offs, saved) : [];
  const assignments = [...saved, ...added];
  const byId = new Map(list.map(g => [g.id, g as CrewGame]));
  const clash = new Map<string, CrewGame[]>();
  for (const c of allClashes(assignments, byId)) {
    for (const [g, other] of [[c.a, c.b], [c.b, c.a]] as const) {
      const k = `${g.id}:${c.officialId}`;
      clash.set(k, [...(clash.get(k) || []), other]);
    }
  }
  return { games: list, officials: offs, assignments, suggested: new Set(added.map(a => `${a.gameId}:${a.role}:${a.slot}`)), clash };
}
