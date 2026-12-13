'use server';
// The schedule builder: create a generated season, import a schedule spreadsheet, and keep the
// teams' home dates. League admins only, but for home dates: team managers keep their own team's.
import { and, eq, inArray } from 'drizzle-orm';
import { forbidden, redirect } from 'next/navigation';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { homeDates, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { formatDay, isIsoDay } from '@/lib/dates';
import { withFlash, type FormState } from '@/lib/forms';
import { actorFor, canTeam, office, officeAdmin, toId } from '@/lib/office/context';
import { failed, field, fieldIds } from '@/lib/office/form';
import { parseClock, parseDateList, readDay, TimeError } from '@/lib/office/parse';
import { leagueSeason } from '@/lib/office/rosters';
import {
  addHomeDates, applyScheduleImport, commitPlan, planHomeDatesImport, planScheduleImport, readPlan, weeklyDates,
} from '@/lib/office/schedule';
import { normalizeMatchups } from '@/lib/office/schedule-gen';
import type { GameType } from '@/lib/office/games';
import { venueNames, type HomeDatesImportData, type ScheduleImportData } from '@/lib/office/import-data';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function scope(slug: string, seasonId: number) {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  return { o, season };
}

/** Home dates: the league's admins for every team, team managers for their own. */
async function homeScope(slug: string, seasonId: number) {
  const o = await office(slug);
  if (!o.isAdmin && !o.teamIds.length) forbidden();
  const season = await leagueSeason(o.league.id, seasonId);
  return { o, season };
}

// ---------------------------------------------------------------------------------------------
// Generated schedules
// ---------------------------------------------------------------------------------------------

/** Create the previewed schedule, every game in one transaction. */
export async function createSchedule(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const { o, season } = await scope(slug, seasonId);
  const backTo = field(fd, 'back', 4000);
  const back = backTo.startsWith(`${o.base}/schedule`) ? backTo : `${o.base}/schedule`;
  if (!season) redirect(withFlash(`${o.base}/schedule`, { err: 'That season is gone.' }));
  const plan = await readPlan(o.league.id, String(fd.get('plan') ?? ''));
  if (plan.error) redirect(withFlash(back, { err: plan.error }));
  let rows = plan.rows;
  if (fd.get('skipConflicts') === '1') {
    let skip: unknown = [];
    try {
      skip = JSON.parse(String(fd.get('conflicts') ?? '[]'));
    } catch {
      skip = [];
    }
    const drop = new Set(Array.isArray(skip) ? skip.map(Number) : []);
    rows = rows.filter((_, i) => !drop.has(i));
  }
  if (!rows.length) redirect(withFlash(back, { err: 'There are no games left to create.' }));
  const gameType: GameType = fd.get('type') === 'exhibition' ? 'exhibition' : 'regular';
  const matchups = normalizeMatchups({ mode: fd.get('mm'), div: fd.get('mdiv'), other: fd.get('moth'), all: fd.get('mall') });
  const r = await commitPlan(o, season, gameType, rows, { replace: fd.get('replace') === '1', matchups, via: 'schedule builder' });
  redirect(withFlash(`${o.base}/games?season=${season.id}${gameType === 'exhibition' ? '&type=exhibition' : ''}`, {
    ok: `Created ${plural(r.created, 'game')}${r.removed ? ` and removed ${plural(r.removed, 'unplayed game')}` : ''}.`,
  }));
}

// ---------------------------------------------------------------------------------------------
// Spreadsheet import
// ---------------------------------------------------------------------------------------------

export async function importSchedule(slug: string, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, season } = await scope(slug, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const text = String(fd.get('csv') ?? '');
  if (!text.trim()) return failed(fd, 'Paste the schedule (with its heading row) or choose a CSV file.', { csv: 'Nothing to import yet.' });
  if (text.length > 1_000_000) return failed(fd, 'That file is too big. Import 3,000 games at most at once.');
  const defaultType: GameType = fd.get('type') === 'playoff' ? 'playoff' : fd.get('type') === 'exhibition' ? 'exhibition' : 'regular';
  const plan = await planScheduleImport(o.league, season, text, defaultType);
  if (plan.error) return failed(fd, plan.error, { csv: 'Check the heading row.' });
  if (plan.rows.length > 3000) return failed(fd, 'That is too many games at once (3,000 at most).');
  if (fd.get('intent') === 'commit') {
    const n = await applyScheduleImport(o, season, plan.rows);
    if (!n) return failed(fd, 'No row could be imported: fix the problems and preview again.');
    redirect(withFlash(`${o.base}/games?season=${season.id}`, { ok: `Imported ${plural(n, 'game')}.` }));
  }
  const tm = new Map((await db.select({ id: teams.id, abbr: teams.abbr, city: teams.city, name: teams.name }).from(teams)
    .where(eq(teams.leagueId, o.league.id))).map(t => [t.id, t]));
  const vn = await venueNames(o.league.id);
  const label = (id: number | null) => (id ? `${tm.get(id)?.city ?? ''} ${tm.get(id)?.name ?? ''}`.trim() : '');
  const data: ScheduleImportData = {
    rows: plan.rows.map(r => ({
      line: r.line, ok: r.ok, date: r.date, time: r.time, home: label(r.homeTeamId), away: label(r.awayTeamId),
      venue: r.venueName ?? (r.venueId ? vn.get(r.venueId) ?? '' : ''), type: r.gameType, number: r.gameNumber, problems: r.problems, warnings: r.warnings,
    })),
    ok: plan.rows.filter(r => r.ok).length,
  };
  return { ok: true, values: { csv: text, type: defaultType }, data };
}

// ---------------------------------------------------------------------------------------------
// Home dates
// ---------------------------------------------------------------------------------------------

async function seasonTeam(leagueId: number, teamId: number | null) {
  if (!teamId) return null;
  const [t] = await db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, leagueId))).limit(1);
  return t ?? null;
}

const homeDatesUrl = (base: string, seasonId: number, teamId?: number | null) =>
  `${base}/schedule/home-dates?season=${seasonId}${teamId ? `&team=${teamId}` : ''}`;

/** Add a team's home dates: every week on one day between two dates, or a list. */
export async function addHomeDatesAction(slug: string, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, season } = await homeScope(slug, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const team = await seasonTeam(o.league.id, toId(fd.get('teamId')));
  if (!team) return failed(fd, 'Pick a team.', { teamId: 'Pick a team' });
  if (!canTeam(o, team.id)) return failed(fd, 'You keep your own team’s home dates.', { teamId: 'Pick your team' });
  let time: string | null;
  try {
    time = parseClock(field(fd, 'time', 20));
  } catch (err) {
    if (err instanceof TimeError) return failed(fd, err.message, { time: err.message });
    throw err;
  }
  const venueName = field(fd, 'venueName', 120) || null;
  const notes = field(fd, 'notes', 200) || null;
  let rows: { date: string; time: string | null }[];
  if (fd.get('how') === 'list') {
    const r = parseDateList(field(fd, 'dates', 20_000), time);
    if (r.errors.length) {
      return failed(fd, `These lines aren’t dates: ${r.errors.slice(0, 5).join('; ')}${r.errors.length > 5 ? '…' : ''}. Write 2027-01-08 (and a time if you like).`, { dates: 'Check the lines named above' });
    }
    rows = r.rows;
  } else {
    const weekday = Number(fd.get('weekday'));
    const from = field(fd, 'from', 10);
    const to = field(fd, 'to', 10);
    const errs: Record<string, string> = {};
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) errs.weekday = 'Pick a day';
    if (!isIsoDay(from)) errs.from = 'Pick the first date';
    if (!isIsoDay(to)) errs.to = 'Pick the last date';
    else if (isIsoDay(from) && to < from) errs.to = 'The last date is before the first';
    if (Object.keys(errs).length) return failed(fd, Object.values(errs)[0], errs);
    const skip = field(fd, 'skip', 4000).split(/[\s,;]+/).map(s => readDay(s)).filter((d): d is string => !!d);
    rows = weeklyDates(weekday, from, to, skip).map(date => ({ date, time }));
  }
  if (!rows.length) return failed(fd, 'Those settings give no dates.', fd.get('how') === 'list' ? { dates: 'Add at least one date' } : { to: 'No such day in that range' });
  if (rows.length > 200) return failed(fd, 'That is more than 200 dates for one team. Check the range.');
  const n = await addHomeDates(o, season.id, team.id, rows.map(r => ({ ...r, venueName, notes })));
  redirect(withFlash(homeDatesUrl(o.base, season.id, team.id), { ok: `${plural(n, 'home date')} saved for ${team.city} ${team.name}.` }));
}

/** Home dates from a spreadsheet: Team, Date, Time, Venue, Opponent, Notes. */
export async function importHomeDates(slug: string, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, season } = await homeScope(slug, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const text = String(fd.get('csv') ?? '');
  if (!text.trim()) return failed(fd, 'Paste the home dates (with a heading row) or choose a CSV file.', { csv: 'Nothing to import yet.' });
  if (text.length > 500_000) return failed(fd, 'That file is too big.');
  const plan = await planHomeDatesImport(o.league.id, text);
  if (plan.error) return failed(fd, plan.error, { csv: 'Check the heading row.' });
  // a team manager imports their own team's dates
  for (const r of plan.rows) if (r.teamId && !canTeam(o, r.teamId)) r.problems.push('Not your team: the league enters other teams’ dates');
  const good = plan.rows.filter(r => !r.problems.length);
  if (fd.get('intent') === 'commit') {
    if (!good.length) return failed(fd, 'No row can be imported: fix the problems and preview again.');
    const byTeam = new Map<number, typeof good>();
    for (const r of good) byTeam.set(r.teamId!, [...(byTeam.get(r.teamId!) || []), r]);
    let n = 0;
    for (const [teamId, list] of byTeam) {
      n += await addHomeDates(o, season.id, teamId, list.map(r => ({ date: r.date!, time: r.time, venueName: r.venueName, notes: r.notes, opponentId: r.opponentId })));
    }
    redirect(withFlash(homeDatesUrl(o.base, season.id), { ok: `${plural(n, 'home date')} imported for ${plural(byTeam.size, 'team')}.` }));
  }
  const tm = new Map((await db.select({ id: teams.id, abbr: teams.abbr }).from(teams).where(eq(teams.leagueId, o.league.id))).map(t => [t.id, t.abbr]));
  const data: HomeDatesImportData = {
    rows: plan.rows.map(r => ({
      line: r.line, team: r.teamId ? tm.get(r.teamId) ?? '' : '', date: r.date, time: r.time, venue: r.venueName, opponent: r.opponentId ? tm.get(r.opponentId) ?? '' : null,
      notes: r.notes, problems: r.problems,
    })),
    ok: good.length,
  };
  return { ok: true, values: { csv: text }, data };
}

/** Remove the ticked home dates. */
export async function removeHomeDates(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const { o, season } = await homeScope(slug, seasonId);
  if (!season) redirect(withFlash(`${o.base}/schedule/home-dates`, { err: 'That season is gone.' }));
  const ids = fieldIds(fd, 'hd');
  const teamId = toId(fd.get('team'));
  if (!ids.length) redirect(withFlash(homeDatesUrl(o.base, season.id, teamId), { err: 'Tick the dates to remove first.' }));
  const gone = await withActor(await actorFor(o, 'schedule/home-dates'), tx =>
    tx.delete(homeDates).where(and(
      inArray(homeDates.id, ids), eq(homeDates.leagueId, o.league.id), eq(homeDates.seasonId, season.id),
      ...(o.isAdmin ? [] : [inArray(homeDates.teamId, o.teamIds)]),
    )).returning({ id: homeDates.id }));
  invalidateLeague(o.league.id);
  redirect(withFlash(homeDatesUrl(o.base, season.id, teamId), { ok: `${plural(gone.length, 'home date')} removed.` }));
}

/** Remove every home date of a team in the season. */
export async function clearHomeDates(slug: string, seasonId: number, teamId: number): Promise<void> {
  const { o, season } = await homeScope(slug, seasonId);
  if (!season) redirect(withFlash(`${o.base}/schedule/home-dates`, { err: 'That season is gone.' }));
  const team = await seasonTeam(o.league.id, teamId);
  if (!team || !canTeam(o, team.id)) redirect(withFlash(homeDatesUrl(o.base, season.id), { err: 'That team is gone.' }));
  const gone = await withActor(await actorFor(o, 'schedule/home-dates'), tx =>
    tx.delete(homeDates).where(and(eq(homeDates.teamId, team.id), eq(homeDates.leagueId, o.league.id), eq(homeDates.seasonId, season.id))).returning({ date: homeDates.date }));
  invalidateLeague(o.league.id);
  const first = gone.map(g => g.date).sort()[0];
  redirect(withFlash(homeDatesUrl(o.base, season.id, team.id), {
    ok: gone.length ? `Removed ${team.abbr}’s ${plural(gone.length, 'home date')}${first ? ` (from ${formatDay(first, 'medium')})` : ''}.` : `${team.abbr} had no home dates.`,
  }));
}

/** Change one saved home date: its time, venue, the opponent agreed, notes. */
export async function saveHomeDate(slug: string, seasonId: number, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, season } = await homeScope(slug, seasonId);
  if (!season) return failed(fd, 'That season is gone.');
  const [row] = await db.select().from(homeDates).where(and(eq(homeDates.id, id), eq(homeDates.leagueId, o.league.id), eq(homeDates.seasonId, season.id))).limit(1);
  if (!row || !canTeam(o, row.teamId)) return failed(fd, 'That home date is gone.');
  let time: string | null;
  try {
    time = parseClock(field(fd, 'time', 20));
  } catch (err) {
    if (err instanceof TimeError) return failed(fd, err.message, { time: err.message });
    throw err;
  }
  const opponentId = toId(fd.get('opponentId'));
  if (opponentId) {
    const opp = await seasonTeam(o.league.id, opponentId);
    if (!opp || opp.id === row.teamId) return failed(fd, 'Pick another team of the league.', { opponentId: 'Pick another team' });
  }
  await withActor(await actorFor(o, 'schedule/home-dates'), tx => tx.update(homeDates).set({
    time, venueName: field(fd, 'venueName', 120) || null, opponentId: opponentId ?? null, notes: field(fd, 'notes', 200) || null,
  }).where(eq(homeDates.id, row.id)));
  invalidateLeague(o.league.id);
  redirect(withFlash(homeDatesUrl(o.base, season.id, row.teamId), { ok: `${formatDay(row.date, 'medium')} saved.` }));
}
