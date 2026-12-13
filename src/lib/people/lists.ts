// Player lists: protected lists, affiliate lists and any list the league keeps. Each team keeps its
// own entries: a player already in the league, or someone from outside (a name and details) who can
// be added to the league later. On an exclusive list a player can be on one team's list only.
import 'server-only';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { listEntries, playerLists, players, users, waivers } from '@/db/schema';
import { OPEN_WAIVER } from './movement-text';

export type ListRow = typeof playerLists.$inferSelect;
type Ex = Tx | typeof db;

export interface EntryView {
  id: number;
  listId: number;
  teamId: number;
  playerId: number | null;
  /** someone not (yet) a player of the league */
  external: boolean;
  first: string;
  last: string;
  name: string;
  position: string | null;
  birthdate: string | null;
  hometown: string | null;
  currentTeam: string | null;
  notes: string | null;
  addedAt: Date;
  addedByName: string | null;
  waiver: { id: number; status: string; clearsAt: Date } | null;
}

/** Waivers still open for an entry. */
const WAIVED = sql`exists (select 1 from ${waivers} w where w.entry_id = ${listEntries.id} and w.status in ('on', 'decide'))`;

export async function leagueLists(leagueId: number): Promise<Array<ListRow & { counts: Map<number, number>; total: number }>> {
  const [lists, counts] = await Promise.all([
    db.select().from(playerLists).where(eq(playerLists.leagueId, leagueId)).orderBy(asc(playerLists.sortOrder), asc(playerLists.name)),
    db.select({ listId: listEntries.listId, teamId: listEntries.teamId, n: sql<number>`count(*) filter (where not ${WAIVED})`.mapWith(Number) })
      .from(listEntries).where(eq(listEntries.leagueId, leagueId)).groupBy(listEntries.listId, listEntries.teamId),
  ]);
  return lists.map(l => {
    const mine = counts.filter(c => c.listId === l.id);
    return { ...l, counts: new Map(mine.map(c => [c.teamId, c.n])), total: mine.reduce((s, c) => s + c.n, 0) };
  });
}

export async function getList(leagueId: number, id: number): Promise<ListRow | null> {
  const [l] = await db.select().from(playerLists).where(and(eq(playerLists.id, id), eq(playerLists.leagueId, leagueId))).limit(1);
  return l ?? null;
}

const ENTRY = {
  id: listEntries.id, listId: listEntries.listId, teamId: listEntries.teamId, playerId: listEntries.playerId,
  firstName: listEntries.firstName, lastName: listEntries.lastName, position: listEntries.position, birthdate: listEntries.birthdate,
  hometown: listEntries.hometown, currentTeam: listEntries.currentTeam, notes: listEntries.notes, addedAt: listEntries.addedAt,
  pFirst: players.firstName, pLast: players.lastName, pPos: players.position, pBirth: players.birthdate, pHome: players.hometown,
  addedByName: users.name,
};

type EntryRaw = { [K in keyof typeof ENTRY]: unknown };

function view(e: EntryRaw, w: { id: number; status: string; clearsAt: Date } | undefined): EntryView {
  const sys = e.playerId != null && e.pLast != null;
  const first = String((sys ? e.pFirst : e.firstName) ?? '');
  const last = String((sys ? e.pLast : e.lastName) ?? '');
  return {
    id: e.id as number, listId: e.listId as number, teamId: e.teamId as number, playerId: (e.playerId as number | null) ?? null, external: !sys,
    first, last, name: `${first} ${last}`.trim(),
    position: ((sys ? e.pPos : e.position) as string | null) ?? null,
    birthdate: ((sys ? e.pBirth : e.birthdate) as string | null) ?? null,
    hometown: ((sys ? e.pHome : e.hometown) as string | null) ?? null,
    currentTeam: (e.currentTeam as string | null) ?? null, notes: (e.notes as string | null) ?? null,
    addedAt: e.addedAt as Date, addedByName: (e.addedByName as string | null) ?? null, waiver: w ?? null,
  };
}

async function openWaivers(entryIds: number[]) {
  if (!entryIds.length) return new Map<number, { id: number; status: string; clearsAt: Date }>();
  const rows = await db.select({ entryId: waivers.entryId, id: waivers.id, status: waivers.status, clearsAt: waivers.clearsAt }).from(waivers)
    .where(and(inArray(waivers.entryId, entryIds), inArray(waivers.status, OPEN_WAIVER)));
  return new Map(rows.map(r => [r.entryId!, { id: r.id, status: r.status, clearsAt: r.clearsAt }]));
}

export async function entriesOf(leagueId: number, listId: number, teamId?: number | null): Promise<EntryView[]> {
  const rows = await db.select(ENTRY).from(listEntries).leftJoin(players, eq(players.id, listEntries.playerId)).leftJoin(users, eq(users.id, listEntries.addedBy))
    .where(and(eq(listEntries.leagueId, leagueId), eq(listEntries.listId, listId), teamId ? eq(listEntries.teamId, teamId) : undefined))
    .orderBy(asc(listEntries.teamId), sql`coalesce(${players.lastName}, ${listEntries.lastName})`, sql`coalesce(${players.firstName}, ${listEntries.firstName})`);
  const w = await openWaivers(rows.map(r => r.id));
  return rows.map(r => view(r, w.get(r.id)));
}

export async function getEntry(leagueId: number, id: number): Promise<EntryView | null> {
  const [r] = await db.select(ENTRY).from(listEntries).leftJoin(players, eq(players.id, listEntries.playerId)).leftJoin(users, eq(users.id, listEntries.addedBy))
    .where(and(eq(listEntries.id, id), eq(listEntries.leagueId, leagueId))).limit(1);
  if (!r) return null;
  return view(r, (await openWaivers([r.id])).get(r.id));
}

/** Players on a team's part of a list (players on waivers don't count against its size). */
export async function listSize(ex: Ex, listId: number, teamId: number): Promise<number> {
  const [r] = await ex.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(listEntries)
    .where(and(eq(listEntries.listId, listId), eq(listEntries.teamId, teamId), sql`not ${WAIVED}`));
  return r?.n ?? 0;
}

const low = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** Who else holds this person on an exclusive list: same player, or same name (and birth date, when both are known). */
export async function holder(ex: Ex, list: ListRow, teamId: number, who: { playerId?: number | null; first?: string | null; last?: string | null; birthdate?: string | null }, exceptId = 0) {
  if (!list.exclusive) return null;
  const others = await ex.select({
    id: listEntries.id, teamId: listEntries.teamId, playerId: listEntries.playerId,
    first: sql<string>`coalesce(${players.firstName}, ${listEntries.firstName})`, last: sql<string>`coalesce(${players.lastName}, ${listEntries.lastName})`,
    birthdate: sql<string | null>`coalesce(${players.birthdate}, ${listEntries.birthdate})`,
  }).from(listEntries).leftJoin(players, eq(players.id, listEntries.playerId))
    .where(and(eq(listEntries.listId, list.id), ne(listEntries.teamId, teamId), ne(listEntries.id, exceptId)));
  let name = { f: low(who.first), l: low(who.last), d: who.birthdate || '' };
  if (who.playerId) {
    const [p] = await ex.select({ f: players.firstName, l: players.lastName, d: players.birthdate }).from(players).where(eq(players.id, who.playerId)).limit(1);
    if (p) name = { f: low(p.f), l: low(p.l), d: p.d || '' };
  }
  for (const o of others) {
    if (who.playerId && o.playerId === who.playerId) return o;
    if (name.f && low(o.first) === name.f && low(o.last) === name.l && (!o.birthdate || !name.d || o.birthdate === name.d)) return o;
  }
  return null;
}

export async function openWaiverOf(ex: Ex, entryId: number) {
  const [w] = await ex.select({ id: waivers.id, clearsAt: waivers.clearsAt }).from(waivers)
    .where(and(eq(waivers.entryId, entryId), inArray(waivers.status, OPEN_WAIVER))).limit(1);
  return w ?? null;
}

/** "u18-protected", "u18-protected-2"... */
export async function freeListSlug(leagueId: number, base: string, exceptId = 0): Promise<string> {
  const rows = await db.select({ slug: playerLists.slug }).from(playerLists).where(and(eq(playerLists.leagueId, leagueId), ne(playerLists.id, exceptId)));
  const taken = new Set(rows.map(r => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 500; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now().toString(36)}`;
}
