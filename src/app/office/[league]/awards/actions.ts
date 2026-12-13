'use server';
// Season awards in the league office: the award list, and the winners the league names. League admins only.
import { and, eq, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { awards, awardTypes, players, seasons } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { withFlash, type FormState } from '@/lib/forms';
import { leagueTeams } from '@/lib/hockey/queries';
import { AUTO, isAuto, WINNERS, type WinnerKind } from '@/lib/people/award-rules';
import { nextSortOrder, seasonTeamOf } from '@/lib/people/awards';
import { adminOffice, audited, idOf } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';

const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? '').trim().slice(0, max);

async function ownType(leagueId: number, id: number) {
  const [t] = await db.select().from(awardTypes).where(and(eq(awardTypes.id, id), eq(awardTypes.leagueId, leagueId))).limit(1);
  return t ?? null;
}

export async function nameWinner(slug: string, typeId: number, seasonId: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const [type, [season]] = await Promise.all([
    ownType(o.league.id, typeId),
    db.select({ id: seasons.id, name: seasons.name }).from(seasons).where(and(eq(seasons.id, seasonId), eq(seasons.leagueId, o.league.id))).limit(1),
  ]);
  const back = `${o.base}/awards?season=${seasonId}`;
  if (!type || !season) redirect(withFlash(`${o.base}/awards`, { err: 'That award or season is gone.' }));
  const teams = await leagueTeams(o.league.id);
  const chosenTeam = idOf(fd.get('teamId'));
  const teamId = chosenTeam && teams.has(chosenTeam) ? chosenTeam : null;
  const note = multiline(text(fd, 'note', 300));
  const row = { leagueId: o.league.id, seasonId: season.id, awardTypeId: type.id, playerId: null as number | null, teamId: null as number | null, personName: null as string | null, note, createdBy: o.viewer.id };
  let who = '';
  if (type.winner === 'player') {
    const pid = idOf(fd.get('playerId'));
    const [p] = pid ? await db.select({ id: players.id, first: players.firstName, last: players.lastName }).from(players).where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1) : [];
    if (!p) redirect(withFlash(back, { err: `Pick the player who won the ${type.name}.` }));
    row.playerId = p.id;
    row.teamId = await seasonTeamOf(season.id, p.id, teamId);
    who = `${p.first} ${p.last}`;
  } else if (type.winner === 'team') {
    if (!teamId) redirect(withFlash(back, { err: `Pick the team that won the ${type.name}.` }));
    row.teamId = teamId;
    const t = teams.get(teamId)!;
    who = `the ${t.city} ${t.name}`.trim();
  } else {
    row.personName = text(fd, 'personName', 100) || null;
    if (!row.personName) redirect(withFlash(back, { err: `Type the name of the person who won the ${type.name}.` }));
    row.teamId = teamId;
    who = row.personName;
  }
  const [dup] = await db.select({ id: awards.id }).from(awards).where(and(
    eq(awards.awardTypeId, type.id), eq(awards.seasonId, season.id),
    row.playerId ? eq(awards.playerId, row.playerId) : row.personName ? sql`lower(${awards.personName}) = lower(${row.personName})` : and(eq(awards.teamId, row.teamId!), sql`${awards.playerId} is null and ${awards.personName} is null`),
  )).limit(1);
  if (dup) redirect(withFlash(back, { err: `${who[0].toUpperCase()}${who.slice(1)} already won the ${type.name} in ${season.name}.` }));
  await audited(o, 'awards', tx => tx.insert(awards).values(row));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${who[0].toUpperCase()}${who.slice(1)}: ${type.name}, ${season.name}.` }));
}

export async function removeWinner(slug: string, awardId: number): Promise<void> {
  const o = await adminOffice(slug);
  const [a] = await db.select({ id: awards.id, seasonId: awards.seasonId }).from(awards).where(and(eq(awards.id, awardId), eq(awards.leagueId, o.league.id))).limit(1);
  if (!a) redirect(withFlash(`${o.base}/awards`, { err: 'That winner was removed already.' }));
  await audited(o, 'awards', tx => tx.delete(awards).where(and(eq(awards.id, a.id), eq(awards.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/awards?season=${a.seasonId}`, { ok: 'Winner removed.' }));
}

function typeFields(fd: FormData) {
  const auto = text(fd, 'auto', 30);
  const winner = text(fd, 'winner', 10);
  const sort = Number(text(fd, 'sortOrder', 6));
  const a = isAuto(auto) ? auto : null;
  return {
    name: text(fd, 'name', 80) || (a ? AUTO[a].name : ''),
    description: multiline(text(fd, 'description', 500)),
    auto: a,
    winner: (a ? AUTO[a].winner : Object.hasOwn(WINNERS, winner) ? winner : 'player') as WinnerKind,
    sortOrder: Number.isInteger(sort) && sort >= 0 && sort < 100000 ? sort : null,
    active: fd.get('active') === 'on',
  };
}

export async function createAwardType(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const f = typeFields(fd);
  if (!f.name) return refuse(fd, 'Give the award a name.', 'name');
  const [same] = await db.select({ id: awardTypes.id }).from(awardTypes).where(and(eq(awardTypes.leagueId, o.league.id), sql`lower(${awardTypes.name}) = lower(${f.name})`)).limit(1);
  if (same) return refuse(fd, 'The league has an award with that name already.', 'name');
  await audited(o, 'awards/types', async tx => tx.insert(awardTypes).values({ ...f, leagueId: o.league.id, sortOrder: f.sortOrder ?? await nextSortOrder(o.league.id), active: true }));
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: `${f.name} is added.` };
}

export async function saveAwardType(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const t = await ownType(o.league.id, id);
  if (!t) return refuse(fd, 'That award is gone.');
  const f = typeFields(fd);
  if (!f.name) return refuse(fd, 'Give the award a name.', 'name');
  const [same] = await db.select({ id: awardTypes.id }).from(awardTypes)
    .where(and(eq(awardTypes.leagueId, o.league.id), sql`lower(${awardTypes.name}) = lower(${f.name})`, sql`${awardTypes.id} <> ${t.id}`)).limit(1);
  if (same) return refuse(fd, 'The league has another award with that name.', 'name');
  if (f.winner !== t.winner) {
    const [won] = await db.select({ id: awards.id }).from(awards).where(eq(awards.awardTypeId, t.id)).limit(1);
    if (won) return refuse(fd, `${t.name} has winners already, so who wins it can’t change. Add a new award instead.`, 'winner');
  }
  await audited(o, 'awards/types', tx => tx.update(awardTypes).set({ ...f, sortOrder: f.sortOrder ?? t.sortOrder }).where(eq(awardTypes.id, t.id)));
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: `${f.name} is saved.` };
}

export async function deleteAwardType(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const t = await ownType(o.league.id, id);
  if (!t) redirect(withFlash(`${o.base}/awards/types`, { err: 'That award is gone already.' }));
  await audited(o, 'awards/types', tx => tx.delete(awardTypes).where(and(eq(awardTypes.id, t.id), eq(awardTypes.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/awards/types`, { ok: `${t.name} is deleted, with its winners.` }));
}
