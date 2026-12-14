'use server';
// Seasons, divisions, which teams play in a season (and where), and the playoff format.
import { and, count, eq, ne, notInArray } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { divisions, games, rosterEntries, seasons, seasonTeams, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { BEST_OF, normalizeFormat } from '@/lib/hockey/playoffs';
import { actorFor, officeAdmin, toId } from '@/lib/office/context';
import { failed, field } from '@/lib/office/form';
import { limitWarningAfter, problemsByTeam } from '@/lib/office/roster-limits';
import { leagueSeason } from '@/lib/office/rosters';

const seasonSchema = z.object({
  name: f.required('A name', 60),
  startDate: f.optDay(),
  endDate: f.optDay(),
  gamesPerTeam: f.optInt(1, 200),
  isCurrent: f.bool(),
  copyFrom: f.optInt(1, 2 ** 31 - 1),
  copyRosters: f.bool(),
}).refine(d => !d.startDate || !d.endDate || d.endDate >= d.startDate, { message: 'The season ends before it starts.', path: ['endDate'] });

export async function createSeason(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(seasonSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  const [dup] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.name, d.name))).limit(1);
  if (dup) return failed(fd, 'Another season has that name.', { name: 'Choose another name.' });
  const from = d.copyFrom ? await leagueSeason(o.league.id, d.copyFrom) : null;
  const [{ n }] = await db.select({ n: count() }).from(seasons).where(eq(seasons.leagueId, o.league.id));
  const id = await withActor(await actorFor(o, 'seasons'), async tx => {
    const makeCurrent = d.isCurrent || Number(n) === 0;
    if (makeCurrent) await tx.update(seasons).set({ isCurrent: false }).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.isCurrent, true)));
    const [s] = await tx.insert(seasons).values({
      leagueId: o.league.id, name: d.name, startDate: d.startDate, endDate: d.endDate, gamesPerTeam: d.gamesPerTeam, isCurrent: makeCurrent,
      playoffFormat: from?.playoffFormat ?? null,
    }).returning({ id: seasons.id });
    if (from) {
      const align = await tx.select().from(seasonTeams).where(eq(seasonTeams.seasonId, from.id));
      if (align.length) await tx.insert(seasonTeams).values(align.map(a => ({ seasonId: s.id, teamId: a.teamId, leagueId: o.league.id, divisionId: a.divisionId })));
      // last season's rosters come along, numbers, statuses and letters too; released and traded players stay behind
      const rows = d.copyRosters ? await tx.select().from(rosterEntries)
        .where(and(eq(rosterEntries.seasonId, from.id), eq(rosterEntries.leagueId, o.league.id), notInArray(rosterEntries.status, ['released', 'traded']))) : [];
      for (let i = 0; i < rows.length; i += 500) {
        await tx.insert(rosterEntries).values(rows.slice(i, i + 500).map(r => ({
          leagueId: o.league.id, seasonId: s.id, teamId: r.teamId, playerId: r.playerId, number: r.number, status: r.status, letter: r.letter,
        }))).onConflictDoNothing();
      }
    } else {
      const active = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.leagueId, o.league.id), eq(teams.active, true)));
      if (active.length) await tx.insert(seasonTeams).values(active.map(t => ({ seasonId: s.id, teamId: t.id, leagueId: o.league.id })));
    }
    return s.id;
  });
  invalidateLeague(o.league.id);
  // rosters copied from last season can be over this season's limits (a player a year older is overage)
  let over = '';
  if (from && d.copyRosters) {
    const made = await leagueSeason(o.league.id, id);
    const byTeam = made ? await problemsByTeam(o.league, made).catch(() => new Map()) : new Map();
    if (made && byTeam.size) over = await limitWarningAfter(o.league, made, [...byTeam.keys()], new Map()).catch(() => '');
  }
  redirect(withFlash(`${o.base}/seasons/${id}`, { ok: `${d.name} created. Check its teams and divisions below.${over}` }));
}

export async function saveSeason(slug: string, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const r = parseForm(seasonSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  const [dup] = await db.select({ id: seasons.id }).from(seasons)
    .where(and(eq(seasons.leagueId, o.league.id), eq(seasons.name, d.name), ne(seasons.id, season.id))).limit(1);
  if (dup) return failed(fd, 'Another season has that name.', { name: 'Choose another name.' });
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    if (d.isCurrent && !season.isCurrent) {
      await tx.update(seasons).set({ isCurrent: false }).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.isCurrent, true)));
    }
    await tx.update(seasons).set({
      name: d.name, startDate: d.startDate, endDate: d.endDate, gamesPerTeam: d.gamesPerTeam, isCurrent: d.isCurrent || season.isCurrent,
    }).where(eq(seasons.id, season.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons/${season.id}`, { ok: 'Season saved.' }));
}

export async function makeCurrent(slug: string, seasonId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) redirect(withFlash(`${o.base}/seasons`, { err: 'That season is gone.' }));
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    await tx.update(seasons).set({ isCurrent: false }).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.isCurrent, true)));
    await tx.update(seasons).set({ isCurrent: true }).where(eq(seasons.id, season.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons`, { ok: `${season.name} is now the current season: the league’s site shows it.` }));
}

export async function deleteSeason(slug: string, seasonId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) redirect(withFlash(`${o.base}/seasons`, { err: 'That season is gone.' }));
  const [[g], [r]] = await Promise.all([
    db.select({ n: count() }).from(games).where(eq(games.seasonId, season.id)),
    db.select({ n: count() }).from(rosterEntries).where(eq(rosterEntries.seasonId, season.id)),
  ]);
  if (Number(g.n) || Number(r.n)) {
    redirect(withFlash(`${o.base}/seasons/${season.id}`, { err: `${season.name} has ${Number(g.n)} games and ${Number(r.n)} roster entries, so it can’t be deleted.` }));
  }
  if (season.isCurrent) redirect(withFlash(`${o.base}/seasons/${season.id}`, { err: 'Make another season current before deleting this one.' }));
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    await tx.delete(seasons).where(and(eq(seasons.id, season.id), eq(seasons.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons`, { ok: `${season.name} deleted.` }));
}

/** Which teams play in the season, and in which division. */
export async function saveAlignment(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) redirect(withFlash(`${o.base}/seasons`, { err: 'That season is gone.' }));
  const [teamRows, divRows] = await Promise.all([
    db.select({ id: teams.id }).from(teams).where(eq(teams.leagueId, o.league.id)),
    db.select({ id: divisions.id }).from(divisions).where(eq(divisions.leagueId, o.league.id)),
  ]);
  const divIds = new Set(divRows.map(d => d.id));
  const chosen = teamRows.filter(t => fd.get(`in_${t.id}`) === 'on').map(t => {
    const div = toId(fd.get(`div_${t.id}`));
    return { teamId: t.id, divisionId: div && divIds.has(div) ? div : null };
  });
  const playing = await db.selectDistinct({ h: games.homeTeamId, a: games.awayTeamId }).from(games).where(eq(games.seasonId, season.id));
  const withGames = new Set(playing.flatMap(p => [p.h, p.a]));
  const dropped = teamRows.filter(t => !chosen.some(c => c.teamId === t.id) && withGames.has(t.id));
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    const keep = chosen.map(c => c.teamId);
    await tx.delete(seasonTeams).where(and(eq(seasonTeams.seasonId, season.id), keep.length ? notInArray(seasonTeams.teamId, keep) : undefined));
    for (const c of chosen) {
      await tx.insert(seasonTeams).values({ seasonId: season.id, teamId: c.teamId, leagueId: o.league.id, divisionId: c.divisionId })
        .onConflictDoUpdate({ target: [seasonTeams.seasonId, seasonTeams.teamId], set: { divisionId: c.divisionId } });
    }
  });
  invalidateLeague(o.league.id);
  const note = dropped.length ? ` ${dropped.length} unticked team${dropped.length === 1 ? ' still has' : 's still have'} games this season, so they still show in its standings.` : '';
  redirect(withFlash(`${o.base}/seasons/${season.id}`, { ok: `Teams saved: ${chosen.length} play this season.${note}` }));
}

const divisionSchema = z.object({
  name: f.required('A name', 60),
  conference: f.optional(60),
  sortOrder: f.optInt(0, 999),
});

export async function addDivision(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(divisionSchema, fd);
  if (!r.ok) return r.state;
  const [{ n }] = await db.select({ n: count() }).from(divisions).where(eq(divisions.leagueId, o.league.id));
  await withActor(await actorFor(o, 'seasons'), async tx => {
    await tx.insert(divisions).values({ leagueId: o.league.id, name: r.data.name, conference: r.data.conference, sortOrder: r.data.sortOrder ?? Number(n) });
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons#divisions`, { ok: `${r.data.name} added.` }));
}

export async function saveDivision(slug: string, divisionId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const name = field(fd, 'name', 60);
  if (!name) redirect(withFlash(`${o.base}/seasons#divisions`, { err: 'A division needs a name.' }));
  const order = Number.parseInt(field(fd, 'sortOrder', 4), 10);
  await withActor(await actorFor(o, 'seasons'), async tx => {
    await tx.update(divisions).set({ name, conference: field(fd, 'conference', 60) || null, sortOrder: Number.isFinite(order) ? Math.max(0, Math.min(999, order)) : 0 })
      .where(and(eq(divisions.id, divisionId), eq(divisions.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons#divisions`, { ok: `${name} saved.` }));
}

export async function deleteDivision(slug: string, divisionId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const [div] = await db.select().from(divisions).where(and(eq(divisions.id, divisionId), eq(divisions.leagueId, o.league.id))).limit(1);
  if (!div) redirect(withFlash(`${o.base}/seasons#divisions`, { err: 'That division is gone.' }));
  await withActor(await actorFor(o, 'seasons'), async tx => {
    await tx.delete(divisions).where(eq(divisions.id, div.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons#divisions`, { ok: `${div.name} deleted. Its teams have no division until you give them one.` }));
}

const formatSchema = z.object({
  qualify: z.enum(['division', 'conference', 'league', 'wildcard']),
  perGroup: f.int(1, 16),
  total: f.int(2, 32),
  wildcards: f.int(0, 8),
  bracket: z.enum(['division', 'conference', 'league']),
  winnersFirst: f.bool(),
  reseed: f.bool(),
  home: z.enum(['2-2-1-1-1', '2-3-2', 'alt']),
  rounds: f.int(0, 8),
});

export async function savePlayoffFormat(slug: string, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const r = parseForm(formatSchema, fd);
  if (!r.ok) return r.state;
  const rounds = Array.from({ length: r.data.rounds }, (_, i) => ({
    name: field(fd, `round_name_${i}`, 40),
    bestOf: BEST_OF.includes(Number(fd.get(`round_best_${i}`))) ? Number(fd.get(`round_best_${i}`)) : 7,
  }));
  const format = normalizeFormat({ ...r.data, rounds });
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    await tx.update(seasons).set({ playoffFormat: format }).where(and(eq(seasons.id, season.id), eq(seasons.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons/${season.id}#playoffs`, { ok: 'Playoff format saved.' }));
}

/** Teams in several seasons at once: copy one season's alignment to another. */
export async function copyAlignment(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const [season, from] = await Promise.all([leagueSeason(o.league.id, seasonId), leagueSeason(o.league.id, toId(fd.get('from')))]);
  if (!season || !from) redirect(withFlash(`${o.base}/seasons/${seasonId}`, { err: 'Pick a season to copy from.' }));
  const align = await db.select().from(seasonTeams).where(eq(seasonTeams.seasonId, from.id));
  if (!align.length) redirect(withFlash(`${o.base}/seasons/${season.id}`, { err: `${from.name} has no teams set.` }));
  await withActor(await actorFor(o, `seasons/${season.id}`), async tx => {
    await tx.delete(seasonTeams).where(eq(seasonTeams.seasonId, season.id));
    await tx.insert(seasonTeams).values(align.map(a => ({ seasonId: season.id, teamId: a.teamId, leagueId: o.league.id, divisionId: a.divisionId })));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/seasons/${season.id}`, { ok: `Teams and divisions copied from ${from.name}.` }));
}
