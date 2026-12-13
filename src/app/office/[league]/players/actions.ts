'use server';
// Players: their details and photo. League admins edit every player; team managers edit the
// players on their current rosters.
import { and, eq } from 'drizzle-orm';
import { forbidden, redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { players, rosterMoves, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { actorFor, office, officeAdmin, toId } from '@/lib/office/context';
import { failed } from '@/lib/office/form';
import { addExisting, leagueSeason, playerHasGames, playerOnTeams, sameNamePlayers } from '@/lib/office/rosters';
import { saveImage, UploadError } from '@/lib/storage';
import { playerSearchName } from '@/lib/text';

const playerSchema = z.object({
  firstName: f.required('The first name', 60),
  lastName: f.required('The last name', 60),
  position: z.enum(['C', 'LW', 'RW', 'F', 'D', 'G']),
  shoots: z.enum(['', 'L', 'R']).optional().transform(v => v || null),
  birthdate: f.optDay(),
  height: z.string().trim().max(12).optional().transform(v => v || null),
  weight: f.optInt(50, 400),
  hometown: f.optional(80),
  nationality: f.optional(60),
  bio: f.optional(4000),
  removePhoto: f.bool(),
  force: f.bool(),
});

async function photoFrom(fd: FormData, leagueId: number): Promise<{ key?: string; error?: string }> {
  const file = fd.get('photo');
  if (!(file instanceof File) || !file.size) return {};
  try {
    const saved = await saveImage(file, `leagues/${leagueId}/players`, 6 * 1024 * 1024);
    return { key: saved?.key };
  } catch (err) {
    if (err instanceof UploadError) return { error: err.message };
    throw err;
  }
}

export async function createPlayer(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(playerSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  if (!d.force) {
    const same = await sameNamePlayers(o.league.id, d.firstName, d.lastName);
    if (same.length) {
      return failed(fd, 'A player with this name is already in the league.', {}, {
        confirm: same.map(s => `${s.firstName} ${s.lastName}${s.birthdate ? `, born ${s.birthdate}` : ''} (player #${s.id})`),
      });
    }
  }
  const photo = await photoFrom(fd, o.league.id);
  if (photo.error) return failed(fd, photo.error);
  const id = await withActor(await actorFor(o, 'players/new'), async tx => {
    const [p] = await tx.insert(players).values({
      leagueId: o.league.id, firstName: d.firstName, lastName: d.lastName, searchName: playerSearchName(d.firstName, d.lastName), position: d.position,
      shoots: d.shoots, birthdate: d.birthdate, height: d.height, weight: d.weight, hometown: d.hometown, nationality: d.nationality, bio: d.bio,
      photoKey: photo.key ?? null,
    }).returning({ id: players.id });
    return p.id;
  });
  invalidateLeague(o.league.id);
  // optionally straight onto a roster
  const teamId = toId(fd.get('teamId'));
  const season = await leagueSeason(o.league.id, toId(fd.get('seasonId')));
  if (teamId && season) {
    const [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
    if (team) {
      const number = String(fd.get('number') ?? '').trim();
      const res = await addExisting(o, season, team.id, id, { number: /^\d{1,2}$/.test(number) ? number : null, status: 'active', letter: null });
      if (res.error) redirect(withFlash(`${o.base}/players/${id}`, { err: `${d.firstName} ${d.lastName} was added to the league, but not to the roster: ${res.error}` }));
    }
  }
  redirect(withFlash(`${o.base}/players/${id}`, { ok: `${d.firstName} ${d.lastName} added.` }));
}

export async function updatePlayer(slug: string, playerId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await office(slug);
  const [p] = await db.select().from(players).where(and(eq(players.id, playerId), eq(players.leagueId, o.league.id))).limit(1);
  if (!p) return failed(fd, 'That player is gone.');
  if (!o.isAdmin && !(await playerOnTeams(o.league.id, p.id, o.teamIds))) forbidden();
  const r = parseForm(playerSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  const photo = await photoFrom(fd, o.league.id);
  if (photo.error) return failed(fd, photo.error);
  await withActor(await actorFor(o, `players/${p.id}`), async tx => {
    await tx.update(players).set({
      firstName: d.firstName, lastName: d.lastName, searchName: playerSearchName(d.firstName, d.lastName), position: d.position, shoots: d.shoots,
      birthdate: d.birthdate, height: d.height, weight: d.weight, hometown: d.hometown, nationality: d.nationality, bio: d.bio,
      ...(photo.key ? { photoKey: photo.key } : d.removePhoto ? { photoKey: null } : {}),
    }).where(and(eq(players.id, p.id), eq(players.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/players/${p.id}`, { ok: 'Player saved.' }));
}

export async function deletePlayer(slug: string, playerId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const [p] = await db.select().from(players).where(and(eq(players.id, playerId), eq(players.leagueId, o.league.id))).limit(1);
  if (!p) redirect(withFlash(`${o.base}/players`, { err: 'That player is gone.' }));
  if (await playerHasGames(p.id)) {
    redirect(withFlash(`${o.base}/players/${p.id}`, { err: `${p.firstName} ${p.lastName} has played games, which keep their name. Release them from the roster instead.` }));
  }
  await withActor(await actorFor(o, `players/${p.id}`), async tx => {
    await tx.delete(players).where(and(eq(players.id, p.id), eq(players.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/players`, { ok: `${p.firstName} ${p.lastName} deleted.` }));
}

/** Take a roster move off the league's Transactions page (one entered by mistake). The roster itself doesn't change. */
export async function removeRosterMove(slug: string, playerId: number, moveId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const back = `${o.base}/players/${playerId}`;
  const gone = await withActor(await actorFor(o, `players/${playerId}`), tx => tx.delete(rosterMoves)
    .where(and(eq(rosterMoves.id, moveId), eq(rosterMoves.leagueId, o.league.id), eq(rosterMoves.playerId, playerId))).returning({ id: rosterMoves.id }));
  if (!gone.length) redirect(withFlash(back, { err: 'That move is gone already.' }));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: 'Move taken off the Transactions page. The roster didn’t change.' }));
}
