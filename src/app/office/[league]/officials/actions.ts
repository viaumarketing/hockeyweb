'use server';
// Officials and their crews. League admins keep the list of officials; admins and scorekeepers
// put crews on games.
import { and, eq, inArray } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { games, officials } from '@/db/schema';
import { addDays, formatDay, formatTime, isIsoDay } from '@/lib/dates';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { officeAdmin, officeScorekeeper, toId } from '@/lib/office/context';
import { allClashes, OFFICIAL_ROLES, PLACES } from '@/lib/office/crews';
import { failed, fieldIds } from '@/lib/office/form';
import { assignmentsAround, leagueOfficial, removeOfficial, saveCrews, saveOfficial } from '@/lib/office/officials';

const officialSchema = z.object({
  firstName: f.required('The first name', 60),
  lastName: f.required('The last name', 60),
  role: z.enum(OFFICIAL_ROLES, { message: 'Pick a role' }),
  number: z.string().trim().max(6, 'At most 6 characters').optional().transform(v => v || null),
  email: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  phone: f.optional(30),
  level: f.optional(40),
  notes: f.optional(1000),
  active: f.bool(),
});

export async function createOfficial(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(officialSchema, fd);
  if (!r.ok) return r.state;
  const res = await saveOfficial(o, null, r.data);
  if (res.error) return failed(fd, res.error, res.field ? { [res.field]: res.error } : {});
  redirect(withFlash(`${o.base}/officials`, { ok: `${r.data.firstName} ${r.data.lastName} added.` }));
}

export async function updateOfficial(slug: string, officialId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) return failed(fd, 'This official was removed.');
  const r = parseForm(officialSchema, fd);
  if (!r.ok) return r.state;
  const res = await saveOfficial(o, off.id, r.data);
  if (res.error) return failed(fd, res.error, res.field ? { [res.field]: res.error } : {});
  redirect(withFlash(`${o.base}/officials/${off.id}`, { ok: 'Saved.' }));
}

export async function deleteOfficial(slug: string, officialId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) redirect(withFlash(`${o.base}/officials`, { err: 'That official was already removed.' }));
  const res = await removeOfficial(o, off);
  if (res.error) redirect(withFlash(`${o.base}/officials/${off.id}`, { err: res.error }));
  redirect(withFlash(`${o.base}/officials`, { ok: `${off.firstName} ${off.lastName} removed.` }));
}

/**
 * Save the crews board: for each game on the page (g), its places crew_<game>_<role>_<slot>.
 * Afterwards, officials who now work two games too close together are named in the message.
 */
export async function saveCrewBoard(slug: string, fd: FormData): Promise<void> {
  const o = await officeScorekeeper(slug);
  const from = isIsoDay(fd.get('from')) ? String(fd.get('from')) : null;
  const days = [7, 14, 28].includes(Number(fd.get('days'))) ? Number(fd.get('days')) : 7;
  const back = `${o.base}/officials/assign${from ? `?from=${from}&days=${days}` : ''}`;
  let gameIds = fieldIds(fd, 'g').slice(0, 400);
  if (!gameIds.length) redirect(withFlash(back, { err: 'There were no games on the page to save.' }));
  if (!o.isAdmin) {
    // a played game's crew is on its signed sheet: only the league office changes it
    const played = await db.select({ id: games.id }).from(games)
      .where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds), inArray(games.status, ['live', 'final'])));
    const lockedIds = new Set(played.map(g => g.id));
    gameIds = gameIds.filter(id => !lockedIds.has(id));
  }
  const picks = new Map<number, { officialId: number; role: string; slot: number }[]>();
  for (const gameId of gameIds) {
    const list: { officialId: number; role: string; slot: number }[] = [];
    for (const role of OFFICIAL_ROLES) {
      for (let slot = 1; slot <= PLACES[role]; slot++) {
        const officialId = toId(fd.get(`crew_${gameId}_${role}_${slot}`));
        if (officialId) list.push({ officialId, role, slot });
      }
    }
    picks.set(gameId, list);
  }
  const res = await saveCrews(o, picks);
  if (res.error) redirect(withFlash(back, { err: res.error }));
  let note = '';
  if (res.changed) {
    const rows = await db.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
      .from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds)));
    const dates = rows.map(r => r.date).sort();
    if (dates.length) {
      const around = await assignmentsAround(o.league.id, addDays(dates[0], -1), addDays(dates.at(-1)!, 1));
      const ids = [...new Set(around.map(a => a.gameId))];
      const more = ids.length
        ? await db.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId }).from(games).where(inArray(games.id, ids))
        : [];
      const byId = new Map(more.map(g => [g.id, { ...g, time: g.time ? g.time.slice(0, 5) : null }]));
      const clashes = allClashes(around.filter(a => picks.has(a.gameId)), byId);
      if (clashes.length) {
        const offs = new Map((await db.select({ id: officials.id, firstName: officials.firstName, lastName: officials.lastName }).from(officials)
          .where(eq(officials.leagueId, o.league.id))).map(x => [x.id, `${x.firstName} ${x.lastName}`]));
        note = ` Check: ${clashes.slice(0, 3).map(c => `${offs.get(c.officialId) ?? 'An official'} works ${formatTime(c.a.time)} and ${formatTime(c.b.time)} on ${formatDay(c.a.date, 'short')}`).join('; ')}${clashes.length > 3 ? '…' : ''}.`;
      }
    }
  }
  redirect(withFlash(back, res.changed ? { ok: `Crews saved for ${res.changed} game${res.changed === 1 ? '' : 's'}.${note}` } : { ok: 'No crews changed.' }));
}
