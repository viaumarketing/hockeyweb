'use server';
// The system page: connect Stripe and run the store's checks now.
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { syncAllPromos } from '@/lib/commerce/promos';
import { connectStripe, reconcile } from '@/lib/commerce/stripe-sync';
import { withFlash } from '@/lib/forms';

export async function connectStripeAction(): Promise<void> {
  await requirePlatformAdmin();
  let msg: { ok?: string; err?: string };
  try {
    const r = await connectStripe();
    const promos = await syncAllPromos();
    const problems = [r.webhookError && `notices: ${r.webhookError}`, r.portalError && `billing page: ${r.portalError}`, ...promos.errors].filter(Boolean);
    msg = problems.length
      ? { ok: 'Stripe is connected, with problems.', err: problems.join(' · ') }
      : { ok: `Stripe is connected: it sends its notices here, the billing page is set up and ${promos.synced} promo ${promos.synced === 1 ? 'code is' : 'codes are'} at Stripe.` };
  } catch (err) {
    msg = { err: `Stripe said: ${(err as Error).message}` };
  }
  redirect(withFlash('/admin/system', msg));
}

export async function reconcileAction(): Promise<void> {
  await requirePlatformAdmin();
  let msg: { ok?: string; err?: string };
  try {
    const r = await reconcile();
    msg = { ok: `Checked: ${r.synced} synced from Stripe, ${r.renewedDemo} demo renewals, ${r.expired} ended, ${r.cleaned} unfinished checkouts cleared.` };
  } catch (err) {
    msg = { err: (err as Error).message };
  }
  redirect(withFlash('/admin/system', msg));
}
