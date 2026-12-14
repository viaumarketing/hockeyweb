'use server';
// Registering on a league's website: sending the form (then paying, when it has a fee), paying a
// registration later (a spot opened on the waiting list, or a checkout left unfinished), the demo
// checkout, and withdrawing a registration not paid for. Each needs the person's own account.
import { notFound, redirect } from 'next/navigation';
import { getViewer, requireViewer } from '@/lib/auth/viewer';
import { abandonCheckout } from '@/lib/commerce/checkout';
import { formObject, withFlash, type FormState } from '@/lib/forms';
import type { Translator } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import { href, resolveSite, type Site } from '@/lib/leagues';
import { failed } from '@/lib/office/form';
import { formById, formSeason, type FormRow, type SignupRow } from '@/lib/registration/forms';
import { payDemoSignup, startSignupPayment, type PayStart } from '@/lib/registration/payments';
import { signupPath } from '@/lib/registration/paths';
import { DEMO_ONLY_TEXT, demoOnly, formAgeDay, readSignup } from '@/lib/registration/rules';
import { ownSignup, submitSignup, withdrawSignup } from '@/lib/registration/signups';
import { demoPayments } from '@/lib/stripe';
import { fieldMessages, signupMessage } from '../words';

async function where(segment: string, formId: number): Promise<{ site: Site; form: FormRow }> {
  const site = await resolveSite(segment);
  if (!site) notFound();
  const form = await formById(site.league.id, formId);
  if (!form) notFound();
  return { site, form };
}

/** A sign-up's page, as the league's site links it. */
const pageOf = (site: Site, form: FormRow, id: number) => href(site, `/register/${form.slug}/signup/${id}`);

/** Where paying leads: Stripe's page, the demo checkout, or back to the sign-up with what happened (in the site's language). */
function afterPay(site: Site, form: FormRow, id: number, r: PayStart, t: Translator): never {
  const page = pageOf(site, form, id);
  if ('url' in r) redirect(r.url);
  if ('paid' in r) redirect(withFlash(page, { ok: t('The fee is paid.') }));
  if ('waitlisted' in r) redirect(withFlash(page, { err: t('The form filled up while the payment wasn’t finished, so the registration is on the waiting list. Nothing was charged.') }));
  redirect(withFlash(page, { err: signupMessage(t, r.error) }));
}

/** Send the form: checked, saved, then the payment when it has a fee (or the confirmation). */
export async function signupAction(segment: string, formId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { site, form } = await where(segment, formId);
  const t = await siteT(site.league);
  const viewer = site.mode === 'domain' ? null : await getViewer();
  if (!viewer) return failed(fd, t('Sign in to register: your session ended. Your answers are still here.'));
  if (form.status === 'draft') return failed(fd, t('This is a preview: the form takes registrations once the league opens it.'));
  if (demoOnly(site.league.settings, demoPayments())) return failed(fd, t(DEMO_ONLY_TEXT));
  const tz = site.league.timezone;
  const now = new Date();
  const season = await formSeason(site.league.id, form);
  const raw: Record<string, string> = {};
  for (const [k, v] of Object.entries(formObject(fd))) raw[k] = Array.isArray(v) ? v[0] ?? '' : v;
  const read = readSignup(form, raw, { ageDay: formAgeDay(form, season, tz, now), now });
  if (!read.ok) return failed(fd, signupMessage(t, read.error), fieldMessages(t, read.fieldErrors));
  const sent = await submitSignup({ viewer, leagueId: site.league.id, formId: form.id, draft: read.data, tz, now });
  if (!sent.ok) {
    if (sent.existingId) redirect(withFlash(pageOf(site, form, sent.existingId), { err: signupMessage(t, sent.error) }));
    return failed(fd, signupMessage(t, sent.error));
  }
  const r = sent.signup;
  if (r.status === 'pending_payment') {
    afterPay(site, form, r.id, await startSignupPayment(viewer, r, form, site.league, `${pageOf(site, form, r.id)}/pay`), t);
  }
  const done = r.status === 'waitlist' ? t('The form is full, so the registration is on the waiting list. The league emails you if a spot opens.')
    : r.status === 'approved' ? t('Registration sent and approved.') : t('Registration sent. The league emails you once it has decided.');
  redirect(withFlash(pageOf(site, form, r.id), { ok: done }));
}

async function mine(segment: string, formId: number, id: number): Promise<{ site: Site; form: FormRow; r: SignupRow; viewer: Awaited<ReturnType<typeof requireViewer>> }> {
  const { site, form } = await where(segment, formId);
  const viewer = await requireViewer(signupPath(site.league.slug, form.slug, id));
  const r = await ownSignup(viewer, form.id, id);
  if (!r) notFound();
  return { site, form, r, viewer };
}

/** Pay a registration's fee (Stripe's page, or the demo checkout). */
export async function payAction(segment: string, formId: number, id: number): Promise<void> {
  const { site, form, r, viewer } = await mine(segment, formId, id);
  const t = await siteT(site.league);
  if (demoOnly(site.league.settings, demoPayments())) redirect(withFlash(pageOf(site, form, r.id), { err: t(DEMO_ONLY_TEXT) }));
  afterPay(site, form, r.id, await startSignupPayment(viewer, r, form, site.league, `${pageOf(site, form, r.id)}/pay`), t);
}

/** The demo checkout's pay button: no card, no charge (only where no Stripe key is set and it can't be a real store). */
export async function demoPayAction(segment: string, formId: number, id: number): Promise<void> {
  const { site, form, r, viewer } = await mine(segment, formId, id);
  const t = await siteT(site.league);
  const out = await payDemoSignup(viewer, r);
  const page = pageOf(site, form, r.id);
  if ('paid' in out) redirect(withFlash(page, { ok: t('Paid (demo checkout: no card was charged).') }));
  afterPay(site, form, r.id, out, t);
}

/** Leave the demo checkout: nothing is charged, and the registration waits to be paid. */
export async function leaveDemoAction(segment: string, formId: number, id: number): Promise<void> {
  const { site, form, r, viewer } = await mine(segment, formId, id);
  if (r.purchaseId) await abandonCheckout(r.purchaseId, viewer);
  const t = await siteT(site.league);
  redirect(withFlash(pageOf(site, form, r.id), { ok: t('Payment not finished. Nothing was charged.') }));
}

/** Withdraw a registration not paid for. */
export async function withdrawAction(segment: string, formId: number, id: number): Promise<void> {
  const { site, form, r, viewer } = await mine(segment, formId, id);
  const out = await withdrawSignup(viewer, r);
  const t = await siteT(site.league);
  redirect(withFlash(pageOf(site, form, r.id), 'error' in out ? { err: signupMessage(t, out.error) } : { ok: t('Registration withdrawn.') }));
}
