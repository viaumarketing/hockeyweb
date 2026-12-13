// Changing a player list: adding players (one at a time or from a spreadsheet), releasing them
// (onto waivers when the rule covers them), giving an outside player a profile, calling a listed
// player up as an affiliate, and moving an entry to another team. The league's admins change every
// team's part of a list; a team manager changes their own team's part of a list the league lets
// teams edit, while it isn't locked.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { listEntries, players, rosterEntries, teams, waivers } from '@/db/schema';
import { todayIn } from '@/lib/dates';
import { parseCsvObjects } from '@/lib/office/csv';
import { OFF_ROSTER, recordJoined } from '@/lib/office/rosters';
import { playerSearchName } from '@/lib/text';
import { audited, type TeamsOffice } from './context';
import { getEntry, getList, holder, listSize, openWaiverOf, type ListRow } from './lists';
import { POSITIONS } from './movement-text';
import { currentSeasonId } from './trades';
import { checkWaiver, closesAt } from './waiver-rule';
import { leagueRule } from './waivers';

export type ListOffice = Pick<TeamsOffice, 'league' | 'viewer' | 'base' | 'isAdmin' | 'teamIds'>;
export type ListResult = { ok: string; field?: undefined; waiverId?: number; playerId?: number } | { error: string; field?: string };

/** May this person change the team's part of the list? */
export function canEditList(o: Pick<ListOffice, 'isAdmin' | 'teamIds'>, list: Pick<ListRow, 'teamEditable' | 'locked'>, teamId: number): boolean {
  if (o.isAdmin) return true;
  return o.teamIds.includes(teamId) && list.teamEditable && !list.locked;
}

const noEdit = (list: Pick<ListRow, 'locked'>): ListResult => ({ error: list.locked ? 'The league has locked this list.' : 'Only the league changes this list.' });

const day = (v: string | null | undefined) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '').trim()) ? String(v).trim() : null);
const clean = (v: unknown, max: number) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

export interface EntryInput {
  playerId?: number | null;
  firstName?: string | null;
  lastName?: string | null;
  position?: string | null;
  birthdate?: string | null;
  hometown?: string | null;
  currentTeam?: string | null;
  notes?: string | null;
}

async function teamLabel(teamId: number): Promise<string> {
  const [t] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(eq(teams.id, teamId)).limit(1);
  return t ? `${t.city} ${t.name}`.trim() : 'team';
}

/**
 * Put a player on a team's part of a list. The league may go over the list's size (force); nobody
 * adds a player another team holds on an exclusive list, or one on waivers (that's a claim).
 */
export async function addListEntry(o: ListOffice, list: ListRow, teamId: number, d: EntryInput, opts: { force?: boolean } = {}): Promise<ListResult> {
  if (!canEditList(o, list, teamId)) return noEdit(list);
  const force = o.isAdmin && !!opts.force;
  const row = {
    leagueId: o.league.id, listId: list.id, teamId, playerId: null as number | null, firstName: null as string | null, lastName: null as string | null,
    position: null as string | null, birthdate: null as string | null, hometown: null as string | null,
    currentTeam: clean(d.currentTeam, 80) || null, notes: String(d.notes ?? '').trim().slice(0, 500) || null, addedBy: o.viewer.id,
  };
  if (d.playerId) {
    const [p] = await db.select({ id: players.id }).from(players).where(and(eq(players.id, d.playerId), eq(players.leagueId, o.league.id))).limit(1);
    if (!p) return { error: 'That player isn’t in this league.', field: 'playerId' };
    row.playerId = p.id;
  } else {
    row.firstName = clean(d.firstName, 60);
    row.lastName = clean(d.lastName, 60);
    if (!row.firstName) return { error: 'Type the first name, or pick a player of the league.', field: 'firstName' };
    if (!row.lastName) return { error: 'Type the last name.', field: 'lastName' };
    const pos = clean(d.position, 3).toUpperCase();
    row.position = POSITIONS.includes(pos) ? pos : null;
    if (d.birthdate && !day(d.birthdate)) return { error: 'Pick a birth date, or leave it empty.', field: 'birthdate' };
    row.birthdate = day(d.birthdate);
    row.hometown = clean(d.hometown, 80) || null;
  }
  const mine = await db.select({ playerId: listEntries.playerId, first: listEntries.firstName, last: listEntries.lastName, birthdate: listEntries.birthdate })
    .from(listEntries).where(and(eq(listEntries.listId, list.id), eq(listEntries.teamId, teamId)));
  const low = (v: unknown) => String(v ?? '').toLowerCase();
  if (row.playerId ? mine.some(e => e.playerId === row.playerId)
    : mine.some(e => !e.playerId && low(e.first) === low(row.firstName) && low(e.last) === low(row.lastName) && (!e.birthdate || !row.birthdate || e.birthdate === row.birthdate))) {
    return { error: 'That player is on this team’s list already.' };
  }
  const team = await teamLabel(teamId);
  if (list.maxSize && !force && (await listSize(db, list.id, teamId)) >= list.maxSize) {
    return { error: `The ${team} part of this list is full (${list.maxSize} players).${o.isAdmin ? ' Tick “Over the limit” to add the player anyway.' : ' Release someone first.'}` };
  }
  const other = await holder(db, list, teamId, { playerId: row.playerId, first: row.firstName, last: row.lastName, birthdate: row.birthdate });
  if (other) {
    if (await openWaiverOf(db, other.id)) return { error: 'That player is on waivers: make a claim on the Waivers page instead.' };
    return { error: o.isAdmin || list.public ? `Already on the ${await teamLabel(other.teamId)} ${list.name}.` : `That player is on another team’s ${list.name} already.` };
  }
  await audited(o, `movement/lists/${list.id}`, tx => tx.insert(listEntries).values(row));
  return { ok: `Added to the ${team} ${list.name}.` };
}

/**
 * Let a player on a list go. From a protected list, a player the waiver rule covers goes on waivers;
 * anyone else is released at once. The league may release a player at once anyway (skip).
 */
export async function releaseListEntry(o: ListOffice, entryId: number, opts: { skip?: boolean } = {}): Promise<ListResult> {
  const e = await getEntry(o.league.id, entryId);
  if (!e) return { error: 'That player is off the list already.' };
  const list = await getList(o.league.id, e.listId);
  if (!list) return { error: 'That list is gone.' };
  if (!canEditList(o, list, e.teamId)) return noEdit(list);
  if (e.waiver) return { error: `${e.name} is on waivers already.` };
  const rule = await leagueRule(o.league);
  const check = list.kind === 'protected' ? checkWaiver({ birthdate: e.birthdate, hometown: e.hometown }, rule, todayIn(o.league.timezone)) : { applies: false, text: '' };
  if (check.applies && !(o.isAdmin && opts.skip)) {
    const now = new Date();
    const season = await currentSeasonId(o.league.id);
    const id = await audited(o, `movement/lists/${e.listId}`, async tx => {
      const [w] = await tx.insert(waivers).values({
        leagueId: o.league.id, entryId: e.id, listId: e.listId, teamId: e.teamId, seasonId: season, playerId: e.external ? null : e.playerId,
        firstName: e.first, lastName: e.last, position: e.position, birthdate: e.birthdate, hometown: e.hometown, reason: check.text,
        placedAt: now, placedBy: o.viewer.id, clearsAt: closesAt(now, rule, o.league.timezone).at, status: 'on',
      }).returning({ id: waivers.id });
      return w.id;
    });
    return { ok: `${e.name} is on waivers (${check.text.toLowerCase()}).`, waiverId: id };
  }
  await audited(o, `movement/lists/${e.listId}`, tx => tx.delete(listEntries).where(and(eq(listEntries.id, e.id), eq(listEntries.leagueId, o.league.id))));
  return { ok: `${e.name} is released.` };
}

/** Notes and where the player plays now. */
export async function saveEntryNotes(o: ListOffice, entryId: number, d: { notes: string | null; currentTeam: string | null }): Promise<ListResult> {
  const e = await getEntry(o.league.id, entryId);
  if (!e) return { error: 'That player is off the list.' };
  const list = await getList(o.league.id, e.listId);
  if (!list || !canEditList(o, list, e.teamId)) return noEdit(list ?? { locked: false });
  await audited(o, `movement/lists/${e.listId}`, tx => tx.update(listEntries)
    .set({ notes: String(d.notes ?? '').trim().slice(0, 500) || null, currentTeam: clean(d.currentTeam, 80) || null }).where(eq(listEntries.id, e.id)));
  return { ok: `Saved ${e.name}’s notes.` };
}

/** Give an outside player on a list a player profile in the league (the entry now points to it). */
export async function linkEntry(o: ListOffice, entryId: number): Promise<ListResult> {
  const e = await getEntry(o.league.id, entryId);
  if (!e) return { error: 'That player is off the list.' };
  const list = await getList(o.league.id, e.listId);
  if (!list || !canEditList(o, list, e.teamId)) return noEdit(list ?? { locked: false });
  if (!e.external && e.playerId) return { ok: `${e.name} has a player profile already.`, playerId: e.playerId };
  const playerId = await audited(o, `movement/lists/${e.listId}`, async tx => {
    const [p] = await tx.insert(players).values({
      leagueId: o.league.id, firstName: e.first, lastName: e.last, searchName: playerSearchName(e.first, e.last),
      position: e.position || 'F', birthdate: e.birthdate, hometown: e.hometown,
    }).returning({ id: players.id });
    await tx.update(listEntries).set({ playerId: p.id }).where(eq(listEntries.id, e.id));
    return p.id;
  });
  return { ok: `${e.name} has a player profile now.`, playerId };
}

/**
 * Call a listed player up: on the team's roster this season as an affiliate (AP). The team's manager
 * may, even on a list only the league edits. An outside player gets a profile first. A player who
 * was released or traded from that roster comes back as AP; one on it already keeps their status.
 */
export async function callUpEntry(o: ListOffice, entryId: number, number: string | null): Promise<ListResult> {
  const e = await getEntry(o.league.id, entryId);
  if (!e) return { error: 'That player is off the list.' };
  if (!o.isAdmin && !o.teamIds.includes(e.teamId)) return { error: 'Only the team’s manager or the league can call this player up.' };
  if (e.waiver) return { error: `${e.name} is on waivers.` };
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId) return { error: 'There is no current season to call the player up for.' };
  const no = clean(number, 3).replace(/[^0-9]/g, '') || null;
  const date = todayIn(o.league.timezone);
  const playerId = await audited(o, `movement/lists/${e.listId}`, async tx => {
    let pid = e.external ? null : e.playerId;
    if (!pid) {
      const [p] = await tx.insert(players).values({
        leagueId: o.league.id, firstName: e.first, lastName: e.last, searchName: playerSearchName(e.first, e.last),
        position: e.position || 'F', birthdate: e.birthdate, hometown: e.hometown,
      }).returning({ id: players.id });
      await tx.update(listEntries).set({ playerId: p.id }).where(eq(listEntries.id, e.id));
      pid = p.id;
    }
    const [cur] = await tx.select().from(rosterEntries)
      .where(and(eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, e.teamId), eq(rosterEntries.playerId, pid))).limit(1);
    if (cur && !OFF_ROSTER.includes(cur.status)) {
      if (no && !cur.number) await tx.update(rosterEntries).set({ number: no }).where(eq(rosterEntries.id, cur.id));
      return -pid;
    }
    if (cur) await tx.update(rosterEntries).set({ status: 'ap', letter: null, number: no ?? cur.number }).where(eq(rosterEntries.id, cur.id));
    else await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId, teamId: e.teamId, playerId: pid, number: no, status: 'ap' });
    await recordJoined(tx, { leagueId: o.league.id, seasonId, teamId: e.teamId, playerId: pid, status: 'ap', date, userId: o.viewer.id });
    return pid;
  });
  if (playerId < 0) return { ok: `${e.name} is on the roster already.`, playerId: -playerId };
  return { ok: `${e.name} is on the ${await teamLabel(e.teamId)} roster as an affiliate player (AP).`, playerId };
}

/** The league moves an entry to another team's part of the list (not while on waivers). */
export async function moveEntry(o: ListOffice, entryId: number, toTeamId: number): Promise<ListResult> {
  if (!o.isAdmin) return { error: 'Only the league moves a player to another team’s list.' };
  const e = await getEntry(o.league.id, entryId);
  if (!e) return { error: 'That player is off the list.' };
  const list = await getList(o.league.id, e.listId);
  if (!list) return { error: 'That list is gone.' };
  if (e.waiver) return { error: `${e.name} is on waivers: decide the claims, or cancel the waivers first.` };
  if (toTeamId === e.teamId) return { error: 'Pick another team.' };
  const [to] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, toTeamId), eq(teams.leagueId, o.league.id))).limit(1);
  if (!to) return { error: 'Pick a team of the league.' };
  const other = await holder(db, list, toTeamId, { playerId: e.external ? null : e.playerId, first: e.first, last: e.last, birthdate: e.birthdate }, e.id);
  if (other && other.teamId !== e.teamId && other.teamId !== toTeamId) return { error: `${e.name} is on the ${await teamLabel(other.teamId)} ${list.name}.` };
  const dup = await db.select({ id: listEntries.id }).from(listEntries)
    .where(and(eq(listEntries.listId, list.id), eq(listEntries.teamId, toTeamId), e.external ? sql`false` : eq(listEntries.playerId, e.playerId ?? 0))).limit(1);
  if (dup.length) return { error: `${e.name} is on that team’s list already.` };
  await audited(o, `movement/lists/${list.id}`, tx => tx.update(listEntries).set({ teamId: toTeamId }).where(eq(listEntries.id, e.id)));
  return { ok: `${e.name} moved to the ${await teamLabel(toTeamId)} ${list.name}.` };
}

/**
 * Players from a spreadsheet onto a team's part of the list: first_name and last_name (or name),
 * and position, birthdate, hometown, current_team, notes when known. A row naming a player of the
 * league (same name, and birth date when both are known) adds that player.
 */
export async function importEntries(o: ListOffice, list: ListRow, teamId: number, csv: string): Promise<{ added: number; problems: string[] } | { error: string }> {
  if (!canEditList(o, list, teamId)) return noEdit(list) as { error: string };
  const rows = parseCsvObjects(csv);
  if (!rows.length) return { error: 'The file has no rows under its header line.' };
  if (rows.length > 500) return { error: 'Import at most 500 players at a time.' };
  const known = await db.select({ id: players.id, searchName: players.searchName, birthdate: players.birthdate }).from(players).where(eq(players.leagueId, o.league.id));
  let added = 0;
  const problems: string[] = [];
  for (const r of rows) {
    const name = (r.name || '').trim();
    const first = (r.first_name || r.first || r.firstname || name.split(/\s+/)[0] || '').trim();
    const last = (r.last_name || r.last || r.lastname || name.split(/\s+/).slice(1).join(' ') || '').trim();
    if (!first || !last) continue;
    const dob = day(r.birthdate || r.dob || r.born || '');
    const search = playerSearchName(first, last);
    const sys = known.find(p => p.searchName === search && (!dob || !p.birthdate || p.birthdate === dob));
    const res = await addListEntry(o, list, teamId, sys
      ? { playerId: sys.id, notes: r.notes, currentTeam: r.current_team || r.team }
      : { firstName: first, lastName: last, position: r.position || r.pos, birthdate: dob, hometown: r.hometown, currentTeam: r.current_team || r.team, notes: r.notes });
    if ('error' in res) problems.push(`${first} ${last}: ${res.error}`);
    else added++;
  }
  return { added, problems };
}
