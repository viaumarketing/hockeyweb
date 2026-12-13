'use server';
// The playoffs: start them from the standings, add each next round, undo the last round and edit
// a series. League admins only.
import { redirect } from 'next/navigation';
import { isIsoDay } from '@/lib/dates';
import { withFlash } from '@/lib/forms';
import { BEST_OF, normalizeFormat } from '@/lib/hockey/playoffs';
import { officeAdmin } from '@/lib/office/context';
import { field } from '@/lib/office/form';
import { parseClock, TimeError } from '@/lib/office/parse';
import { editSeries, startNextRound, startPlayoffs, undoLastRound } from '@/lib/office/playoffs';
import { leagueSeason } from '@/lib/office/rosters';

async function scope(slug: string, seasonId: number) {
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, seasonId);
  const back = `${o.base}/playoffs${season && !season.isCurrent ? `?season=${season.id}` : ''}`;
  if (!season) redirect(withFlash(`${o.base}/playoffs`, { err: 'That season is gone.' }));
  return { o, season, back };
}

/** The schedule options of a start or next-round form: schedule games or not, first date, days apart, time. */
function readSchedule(fd: FormData): { on: boolean; startDate: string; gap: number; time: string | null } | { error: string } {
  const on = fd.get('schedule') === '1';
  const startDate = field(fd, 'startDate', 10);
  const gap = Math.trunc(Number(fd.get('gap')));
  if (!on) return { on, startDate: isIsoDay(startDate) ? startDate : '2000-01-01', gap: 2, time: null };
  if (!isIsoDay(startDate)) return { error: 'Pick the date of the first games.' };
  if (!Number.isInteger(gap) || gap < 1 || gap > 14) return { error: 'Days between games must be 1 to 14.' };
  try {
    return { on, startDate, gap, time: parseClock(field(fd, 'time', 20)) };
  } catch (err) {
    if (err instanceof TimeError) return { error: err.message };
    throw err;
  }
}

export async function startPlayoffsAction(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const { o, season, back } = await scope(slug, seasonId);
  const schedule = readSchedule(fd);
  if ('error' in schedule) redirect(withFlash(back, { err: schedule.error }));
  let overrides: Record<string, number> = {};
  try {
    const raw = JSON.parse(String(fd.get('overrides') || '{}')) as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw)) if (/^\d{1,2}:\d{1,2}$/.test(k) && Number.isInteger(Number(v)) && Number(v) > 0) overrides[k] = Number(v);
  } catch {
    overrides = {};
  }
  const r = await startPlayoffs(o, season, { format: normalizeFormat(season.playoffFormat), overrides, schedule });
  redirect(withFlash(back, r.error ? { err: r.error } : { ok: r.ok }));
}

export async function nextRoundAction(slug: string, seasonId: number, fd: FormData): Promise<void> {
  const { o, season, back } = await scope(slug, seasonId);
  const schedule = readSchedule(fd);
  if ('error' in schedule) redirect(withFlash(back, { err: schedule.error }));
  const r = await startNextRound(o, season, schedule);
  redirect(withFlash(back, r.error ? { err: r.error } : { ok: r.ok }));
}

export async function undoRoundAction(slug: string, seasonId: number): Promise<void> {
  const { o, season, back } = await scope(slug, seasonId);
  const r = await undoLastRound(o, season);
  redirect(withFlash(back, r.error ? { err: r.error } : { ok: r.ok }));
}

export async function editSeriesAction(slug: string, seasonId: number, seriesId: number, fd: FormData): Promise<void> {
  const { o, season, back } = await scope(slug, seasonId);
  const roundName = field(fd, 'roundName', 40);
  const bestOf = Number(fd.get('bestOf'));
  const gap = Math.trunc(Number(fd.get('gap')) || 2);
  if (!roundName) redirect(withFlash(back, { err: 'The round needs a name.' }));
  if (!BEST_OF.includes(bestOf)) redirect(withFlash(back, { err: 'Pick the series length.' }));
  const r = await editSeries(o, season, seriesId, { roundName, bestOf, swap: fd.get('swap') === '1', gap: Math.min(14, Math.max(1, gap)) });
  redirect(withFlash(`${back}#series-${seriesId}`, r.error ? { err: r.error } : { ok: r.ok }));
}
