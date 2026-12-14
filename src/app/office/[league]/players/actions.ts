'use server';
// Players: their details and photo, and their place on their teams this season (number, status,
// captaincy, rookie). League admins edit every player; team managers edit the players on their
// current rosters. Only the league office marks a player as an import. The league's roster limits
// are checked when a player goes on a roster or counts again (refused or warned, as the league
// says), and warned about when a player's details change what they count as.
import { and, eq } from 'drizzle-orm';
import { forbidden, redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { players, rosterEntries, rosterMoves, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { ROSTER_STATUSES } from '@/lib/hockey/format';
import type { RosterProblem } from '@/lib/hockey/roster-rules';
import { getCurrentSeason } from '@/lib/leagues';
import { actorFor, office, officeAdmin, toId, type Office } from '@/lib/office/context';
import { failed } from '@/lib/office/form';
import { counts, limitRefusal, limitWarning, problemsAfter, withPlayer } from '@/lib/office/roster-limits';
import {
  addExisting, leagueSeason, playerHasGames, playerOnTeams, rosterLocked, type RosterRowInput, sameNamePlayers, saveRoster,
} from '@/lib/office/rosters';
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
  isImport: f.bool(),
  removePhoto: f.bool(),
  force: f.bool(),
});

const teamLabel = async (leagueId: number, teamId: number) => {
  const [t] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, leagueId))).limit(1);
  return t ? `${t.city || ''} ${t.name}`.trim() : null;
};

/** Before a player's details change (import, position, birth date) is saved: the limits their teams this season go over because of it. */
async function detailWarnings(o: Office, playerId: number, after: { position: string; birthdate: string | null; isImport: boolean }): Promise<string> {
  const season = await getCurrentSeason(o.league.id);
  if (!season) return '';
  const on = await db.select({ teamId: rosterEntries.teamId, status: rosterEntries.status }).from(rosterEntries)
    .where(and(eq(rosterEntries.leagueId, o.league.id), eq(rosterEntries.seasonId, season.id), eq(rosterEntries.playerId, playerId)));
  let out = '';
  for (const e of on.filter(x => counts(x.status))) {
    const ps = await problemsAfter(o.league, season, e.teamId, roster => roster.map(r => (r.playerId === playerId ? { ...r, ...after } : r)));
    if (ps.length) out += limitWarning(ps, await teamLabel(o.league.id, e.teamId));
  }
  return out;
}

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
      photoKey: photo.key ?? null, isImport: d.isImport,
    }).returning({ id: players.id });
    return p.id;
  });
  invalidateLeague(o.league.id);
  // optionally straight onto a roster
  const teamId = toId(fd.get('teamId'));
  const season = await leagueSeason(o.league.id, toId(fd.get('seasonId')));
  let warning = '';
  if (teamId && season) {
    const [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
    if (team) {
      // the roster limits
      const over = await problemsAfter(o.league, season, team.id, withPlayer({ playerId: id, position: d.position, birthdate: d.birthdate, isImport: d.isImport, status: 'active' }));
      if (over.length && o.league.rules.roster.enforce === 'block') {
        redirect(withFlash(`${o.base}/players/${id}`, { err: `${d.firstName} ${d.lastName} was added to the league, but not to the roster: ${limitRefusal('adding them', over, o.isAdmin)}` }));
      }
      const number = String(fd.get('number') ?? '').trim();
      const res = await addExisting(o, season, team.id, id, { number: /^\d{1,2}$/.test(number) ? number : null, status: 'active', letter: null });
      if (res.error) redirect(withFlash(`${o.base}/players/${id}`, { err: `${d.firstName} ${d.lastName} was added to the league, but not to the roster: ${res.error}` }));
      warning = limitWarning(over);
    }
  }
  redirect(withFlash(`${o.base}/players/${id}`, { ok: `${d.firstName} ${d.lastName} added.${warning}` }));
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
  // an import player counts toward the league's limit: only the league office marks one
  const isImport = o.isAdmin ? d.isImport : p.isImport;
  // what the player counts as changes: a warning (they are on the roster already, and the details
  // are facts), worked out against the roster as it is before the save
  const changed = isImport !== p.isImport || d.position !== p.position || d.birthdate !== p.birthdate;
  const warning = changed ? await detailWarnings(o, p.id, { position: d.position, birthdate: d.birthdate, isImport }) : '';
  await withActor(await actorFor(o, `players/${p.id}`), async tx => {
    await tx.update(players).set({
      firstName: d.firstName, lastName: d.lastName, searchName: playerSearchName(d.firstName, d.lastName), position: d.position, shoots: d.shoots,
      birthdate: d.birthdate, height: d.height, weight: d.weight, hometown: d.hometown, nationality: d.nationality, bio: d.bio, isImport,
      ...(photo.key ? { photoKey: photo.key } : d.removePhoto ? { photoKey: null } : {}),
    }).where(and(eq(players.id, p.id), eq(players.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/players/${p.id}`, { ok: `Player saved.${warning}` }));
}

const rosterNumber = z.string().trim().regex(/^(\d{1,2})?$/).optional().transform(v => v || null);
const rosterStatus = z.enum(ROSTER_STATUSES);
const rosterLetter = z.enum(['', 'C', 'A']).optional().transform(v => v || null);

/**
 * A player's place on their teams in a season: number, status (affiliate player included), captain
 * or assistant captain, and whether they are a rookie. Team managers: their teams, the current season.
 */
export async function savePlayerSeason(slug: string, playerId: number, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await office(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) return failed(fd, 'That season is gone. Reload the page.');
  const locked = rosterLocked(o, season);
  if (locked) return failed(fd, locked);
  const entries = await db.select().from(rosterEntries)
    .where(and(eq(rosterEntries.leagueId, o.league.id), eq(rosterEntries.seasonId, season.id), eq(rosterEntries.playerId, playerId)));
  const mine = entries.filter(e => o.isAdmin || o.teamIds.includes(e.teamId));
  if (!mine.length) return failed(fd, entries.length ? 'Only the league office changes this player’s place on other teams.' : 'This player isn’t on a roster this season.');
  const rookie = fd.get('rookie') === 'on';
  const byTeam = new Map<number, RosterRowInput[]>();
  for (const e of mine) {
    const n = rosterNumber.safeParse(fd.get(`number_${e.id}`) ?? '');
    if (!n.success) return failed(fd, 'A number is from 0 to 99.', { [`number_${e.id}`]: 'A number from 0 to 99' });
    const st = rosterStatus.safeParse(fd.get(`status_${e.id}`) || e.status);
    const le = rosterLetter.safeParse(fd.get(`letter_${e.id}`) ?? '');
    if (!st.success || !le.success) return failed(fd, 'Pick the status and the captaincy from the lists.');
    byTeam.set(e.teamId, [...(byTeam.get(e.teamId) ?? []), { rosterId: e.id, number: n.data, status: st.data, letter: le.data, remove: false, rookie }]);
  }
  // the roster limits: a status that makes the player count again
  const over: { teamId: number; problems: RosterProblem[] }[] = [];
  for (const [teamId, rows] of byTeam) {
    const status = new Map(rows.map(r => [r.rosterId, r.status]));
    const ps = await problemsAfter(o.league, season, teamId, roster => roster.map(e => (status.has(e.rosterId) ? { ...e, status: status.get(e.rosterId)! } : e)));
    if (ps.length) over.push({ teamId, problems: ps });
  }
  if (over.length && o.league.rules.roster.enforce === 'block') {
    return failed(fd, over.map(x => limitRefusal('This status', x.problems, o.isAdmin)).join(' '));
  }
  let changed = 0;
  for (const [teamId, rows] of byTeam) changed += (await saveRoster(o, season, teamId, rows)).changed;
  let warning = '';
  for (const x of over) warning += limitWarning(x.problems, await teamLabel(o.league.id, x.teamId));
  redirect(withFlash(`${o.base}/players/${playerId}`, { ok: `${changed ? 'Saved.' : 'Nothing to change.'}${warning}` }));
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
