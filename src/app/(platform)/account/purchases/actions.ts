'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireViewer } from '@/lib/auth/viewer';
import { purchaseById } from '@/lib/commerce/purchases';
import { billingPortalUrl, PaymentError, setRenewal } from '@/lib/commerce/stripe-sync';
import { env } from '@/lib/env';
import { f, parseForm, withFlash } from '@/lib/forms';

const PAGE = '/account/purchases';
const RenewSchema = z.object({ id: z.coerce.number().int().positive(), renew: f.bool() });

/** Stop a subscription at the end of the time paid for, or keep it renewing after all. */
export async function toggleRenewal(fd: FormData): Promise<void> {
  const viewer = await requireViewer(PAGE);
  const parsed = parseForm(RenewSchema, fd);
  if (!parsed.ok) redirect(PAGE);
  const p = await purchaseById(parsed.data.id);
  if (!p || p.userId !== viewer.id || p.kind !== 'subscription') redirect(withFlash(PAGE, { err: 'That subscription was not found.' }));
  let msg: string;
  try {
    const row = await setRenewal(p, parsed.data.renew);
    msg = parsed.data.renew ? 'Your subscription will keep renewing.' : `Renewal cancelled. ${row?.label ?? 'Your package'} keeps working until the time you paid for ends.`;
  } catch (err) {
    console.error('[store] renewal:', (err as Error).message);
    redirect(withFlash(PAGE, { err: err instanceof PaymentError ? err.message : "That didn't go through. Try again in a minute." }));
  }
  redirect(withFlash(PAGE, { ok: msg }));
}

/** Stripe's billing page: the card on file, invoices and receipts. */
export async function openBilling(): Promise<void> {
  const viewer = await requireViewer(PAGE);
  let url: string | null = null;
  try {
    url = await billingPortalUrl(viewer.id, `${env.appUrl}${PAGE}`);
  } catch (err) {
    console.error('[store] billing page:', (err as Error).message);
    redirect(withFlash(PAGE, { err: "Stripe's billing page isn't available right now. Try again in a few minutes." }));
  }
  if (!url) redirect(withFlash(PAGE, { err: 'There is no billing account for you yet: it starts with your first card payment.' }));
  redirect(url);
}
