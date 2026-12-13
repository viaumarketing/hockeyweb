'use server';
// Sales in the console: gifts, renewals, cancelling, refunds and receipts.
import { redirect } from 'next/navigation';
import { withActor } from '@/db/actor';
import { displayName } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { packageById } from '@/lib/commerce/catalog';
import { consoleActor, noteOnSale } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { endNow, grantComp, purchaseById, sendPurchaseEmail } from '@/lib/commerce/purchases';
import { CompSchema, compTarget, endOfDay } from '@/lib/commerce/schemas';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { cancelNow, refundPurchase, setRenewal } from '@/lib/commerce/stripe-sync';
import { getLeagueById } from '@/lib/leagues';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';

const idOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export async function compAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(CompSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  const target = compTarget(d.target);
  const known = target.packageId ? !!(await packageById(target.packageId)) : !!(target.leagueId && (await getLeagueById(target.leagueId)));
  if (!known) return { ok: false, error: 'Choose what they get.', fieldErrors: { target: 'Choose what they get' } };
  const { timezone } = await getGeneralSettings();
  const until = d.until ? endOfDay(d.until, timezone) : null;
  if (until && until.getTime() <= Date.now()) return { ok: false, error: 'That day has passed.', fieldErrors: { until: 'Choose a day that has not passed' } };
  const row = await withActor(consoleActor(viewer, 'console: sales/comp'), tx =>
    grantComp({ email: d.email, ...target, until, note: d.note, createdBy: viewer.id }, tx));
  if (d.notify) await sendPurchaseEmail(row.id, 'comp').catch(err => console.error('[console] comp email:', (err as Error).message));
  redirect(withFlash(`/admin/sales/${row.id}`, { ok: `${d.email} can watch now.${d.notify ? ' They were emailed.' : ''}` }));
}

const DONE: Record<string, string> = {
  'stop-renewal': "It won't renew: access runs to the end of the period paid for.",
  'resume-renewal': 'It renews again.',
  'cancel-now': 'Cancelled: access ended now.',
  refund: 'Refunded: access ended.',
  end: 'Access ended.',
  resend: 'Email sent.',
};

export async function saleAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const id = idOf(fd.get('id'));
  const op = String(fd.get('op') ?? '');
  const reason = String(fd.get('reason') ?? '').trim().slice(0, 300);
  const back = `/admin/sales/${id}`;
  const p = await purchaseById(id);
  if (!p) redirect(withFlash('/admin/sales', { err: 'That sale was not found.' }));
  if (!DONE[op]) redirect(withFlash(back, { err: 'Choose what to do.' }));
  const { timezone } = await getGeneralSettings();
  const by = `${displayName(viewer)}, ${shortDate(new Date(), timezone)}${reason ? `: ${reason}` : ''}`;
  let error: string | null = null;
  try {
    if (op === 'stop-renewal' || op === 'resume-renewal') await setRenewal(p, op === 'resume-renewal');
    else if (op === 'cancel-now') {
      await cancelNow(p);
      await noteOnSale(id, `Cancelled by ${by}`, viewer);
    } else if (op === 'refund') {
      await refundPurchase(p);
      await noteOnSale(id, `Refunded by ${by}`, viewer);
    } else if (op === 'end') {
      await withActor(consoleActor(viewer, `console: sales/${id}`), tx => endNow(id, tx));
      await noteOnSale(id, `Ended by ${by}`, viewer);
    } else if (op === 'resend') await sendPurchaseEmail(id, p.kind === 'comp' ? 'comp' : 'receipt');
  } catch (err) {
    console.error(`[console] sale ${op}:`, (err as Error).message);
    error = (err as Error).message || "That didn't work. Try again.";
  }
  redirect(withFlash(back, error ? { err: error } : { ok: op === 'resend' ? `Email sent to ${p.email}.` : DONE[op] }));
}

export async function saveNoteAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const id = idOf(fd.get('id'));
  const parsed = f.optional(2000).safeParse(fd.get('note') ?? '');
  await noteOnSale(id, parsed.success ? parsed.data ?? '' : '', viewer, { replace: true });
  redirect(withFlash(`/admin/sales/${id}`, { ok: 'Note saved.' }));
}
