'use server';
// Registration in the league office (admins only): the forms (new, changed, opened and closed,
// deleted) and the decisions on each sign-up. The work is in src/lib/registration.
import { redirect } from 'next/navigation';
import { formObject, withFlash, type FormState } from '@/lib/forms';
import { failed, field } from '@/lib/office/form';
import { adminOffice, idOf } from '@/lib/people/context';
import { deleteForm, saveForm, setFormStatus } from '@/lib/registration/office';
import { officeFormPath, officeFormsPath, officeSignupPath } from '@/lib/registration/paths';
import { approveSignup, cancelSignup, declineSignup, refundSignup, saveSignupNote, waitlistSignup, type ReviewResult } from '@/lib/registration/review';
import { FORM_STATUSES, readFormInput, readQuestions, readWaivers, type FormStatus } from '@/lib/registration/rules';

/** The form's fields as single strings (the editor sends each once). */
function strings(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(formObject(fd))) out[k] = Array.isArray(v) ? v[0] ?? '' : v;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------------------------

/** Save a form: new (id null) or changed. Back to the form's page with its sign-ups. */
export async function saveFormAction(slug: string, id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const raw = strings(fd);
  const input = readFormInput(raw, o.league.timezone);
  const qs = readQuestions(raw.questions);
  const ws = readWaivers(raw.waivers);
  const listErrors = [...qs.errors, ...ws.errors];
  if (!input.ok) return failed(fd, listErrors[0] ?? 'Check the highlighted fields.', input.fieldErrors);
  if (listErrors.length) return failed(fd, listErrors.join(' '));
  const r = await saveForm(o, id, { ...input.data, questions: qs.questions, waivers: ws.waivers });
  if ('error' in r) return failed(fd, r.error, r.field ? { [r.field]: r.error } : {});
  redirect(withFlash(officeFormPath(o.league.slug, r.id), { ok: id ? 'Form saved.' : 'Form created. Open it when you’re ready to take registrations.' }));
}

/** Open, close or take back to a draft (the buttons on the form's page). */
export async function formStatusAction(slug: string, id: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const status = field(fd, 'status', 10);
  const back = field(fd, 'back', 10) === 'list' ? officeFormsPath(o.league.slug) : officeFormPath(o.league.slug, id);
  if (!(FORM_STATUSES as readonly string[]).includes(status)) redirect(withFlash(back, { err: 'Choose open, closed or draft.' }));
  const r = await setFormStatus(o, id, status as FormStatus);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

/** Delete a form nobody signed up for. */
export async function deleteFormAction(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const r = await deleteForm(o, id);
  if ('error' in r) redirect(withFlash(`${officeFormPath(o.league.slug, id)}/edit`, { err: r.error }));
  redirect(withFlash(officeFormsPath(o.league.slug), { ok: r.ok }));
}

// ---------------------------------------------------------------------------------------------
// Sign-ups
// ---------------------------------------------------------------------------------------------

function answer(fd: FormData, r: ReviewResult, here: string): FormState {
  if ('confirm' in r) return failed(fd, 'Check before approving.', {}, { confirm: [r.confirm] });
  if ('error' in r) return failed(fd, r.error, r.field ? { [r.field]: r.error } : {});
  redirect(withFlash(here, { ok: r.warning ? `${r.ok} ${r.warning}` : r.ok }));
}

/** Approve a sign-up, placing the player on a team when one is chosen (the roster limits may ask to confirm). */
export async function approveAction(slug: string, formId: number, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const teamId = idOf(fd.get('teamId'));
  const choice = field(fd, 'player', 20);
  const player = choice === 'new' || !teamId ? 'new' : idOf(choice);
  if (teamId && player == null) return failed(fd, 'Choose the league’s player this is, or create a new one.', { player: 'Choose one.' });
  const r = await approveSignup(o, formId, id, { teamId, player: player ?? 'new', force: field(fd, 'force', 5) === '1' });
  return answer(fd, r, officeSignupPath(o.league.slug, formId, id));
}

/** The other decisions on a sign-up: op = waitlist | decline | cancel | refund | note. */
export async function signupAction(slug: string, formId: number, id: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const op = field(fd, 'op', 20);
  const message = field(fd, 'message', 2000) || null;
  const refund = field(fd, 'refund', 5) === 'on';
  let r: ReviewResult;
  switch (op) {
    case 'waitlist': r = await waitlistSignup(o, formId, id); break;
    case 'decline': r = await declineSignup(o, formId, id, { message, refund }); break;
    case 'cancel': r = await cancelSignup(o, formId, id, { message, refund }); break;
    case 'refund': r = await refundSignup(o, formId, id); break;
    case 'note': r = await saveSignupNote(o, formId, id, field(fd, 'note', 4000) || null); break;
    default: r = { error: 'Choose what to do with the registration.' };
  }
  const here = officeSignupPath(o.league.slug, formId, id);
  if ('confirm' in r) redirect(withFlash(here, { err: r.confirm }));
  redirect(withFlash(here, 'error' in r ? { err: r.error } : { ok: r.ok }));
}
