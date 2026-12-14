'use server';
// An official marks, from their own account, the days they can't work (in one of their leagues or
// all of them) and takes them off again. Only their own official records are touched.
import { redirect } from 'next/navigation';
import { allow } from '@/lib/auth/rate-limit';
import { requireViewer } from '@/lib/auth/viewer';
import { withFlash, type FormState } from '@/lib/forms';
import { failed } from '@/lib/office/form';
import { addMyBlackouts, myOfficials, removeMyBlackouts } from '@/lib/office/officials';
import { awayPeriod, checkAway } from '@/lib/people/official-availability';

const PAGE = '/my/officiating';

/** Mark days away in the league picked, or in all the official's leagues. */
export async function addMyAway(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requireViewer(PAGE);
  if (viewer.impersonatorId) return failed(fd, 'You are viewing the site as this person: they mark their days themselves.');
  if (!(await allow(`my-away:${viewer.id}`, 40, 3600))) return failed(fd, 'Too many changes in a short time. Wait a few minutes and try again.');
  const mine = await myOfficials(viewer.id);
  if (!mine.length) return failed(fd, 'Your account isn’t linked to an official any more. Ask your league office.');
  const pick = String(fd.get('league') ?? 'all');
  const chosen = pick === 'all' ? mine : mine.filter(m => String(m.league.id) === pick);
  if (!chosen.length) return failed(fd, 'Pick one of your leagues, or all of them.', { league: 'Pick one of your leagues, or all of them.' });
  // the earliest "today" of the leagues picked: a league further west may still be on yesterday
  const today = chosen.map(m => m.today).sort()[0];
  const check = checkAway({ startsOn: fd.get('startsOn'), endsOn: fd.get('endsOn'), note: fd.get('note') }, today);
  if (!check.ok) return failed(fd, check.error, { [check.field]: check.error });
  const added = await addMyBlackouts(viewer, chosen, check.value);
  const when = awayPeriod(check.value, today);
  redirect(withFlash(`${PAGE}#away`, { ok: added ? `Marked: you can’t work ${when}.` : `${when} was marked already.` }));
}

/** Take days away off (the same days in each league are one line on the page). */
export async function removeMyAway(ids: number[]): Promise<void> {
  const viewer = await requireViewer(PAGE);
  if (viewer.impersonatorId) redirect(withFlash(`${PAGE}#away`, { err: 'You are viewing the site as this person: they change their days themselves.' }));
  const mine = await myOfficials(viewer.id);
  const clean = (Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 50);
  const removed = await removeMyBlackouts(viewer, mine, clean);
  redirect(withFlash(`${PAGE}#away`, removed ? { ok: 'Taken off: the league office sees you available those days.' } : { err: 'Those days were taken off already.' }));
}
