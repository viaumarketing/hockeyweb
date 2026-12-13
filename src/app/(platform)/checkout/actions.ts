'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getViewer, requireViewer } from '@/lib/auth/viewer';
import {
  abandonCheckout, completeDemoCheckout, packageForPurchase, startGamePassCheckout,
} from '@/lib/commerce/checkout';
import { purchaseById } from '@/lib/commerce/purchases';
import { parseForm, withFlash } from '@/lib/forms';

const Id = z.object({ id: z.coerce.number().int().positive() });

/** The demo checkout's pay button: no card, no charge (and impossible where Stripe is set up). */
export async function payDemo(fd: FormData): Promise<void> {
  const parsed = parseForm(Id, fd);
  if (!parsed.ok) redirect('/packages');
  const viewer = await requireViewer(`/checkout/demo/${parsed.data.id}`);
  const r = await completeDemoCheckout(parsed.data.id, viewer);
  if ('error' in r) redirect(withFlash('/account/purchases', { err: r.error }));
  redirect(`/checkout/success?purchase=${r.purchase.id}`);
}

/** Leave the demo checkout: the waiting purchase goes, back to where it was bought. */
export async function leaveDemo(fd: FormData): Promise<void> {
  const parsed = parseForm(Id, fd);
  if (!parsed.ok) redirect('/packages');
  const viewer = await requireViewer();
  const p = await purchaseById(parsed.data.id);
  let back = '/packages';
  if (p && p.userId === viewer.id) {
    const pkg = await packageForPurchase(p);
    if (pkg) back = `/packages/${pkg.slug}`;
    else if (p.gameId) back = `/checkout/game/${p.gameId}`;
  }
  await abandonCheckout(parsed.data.id, viewer);
  redirect(withFlash(back, { ok: 'Checkout cancelled. Nothing was charged.' }));
}

/** Buy a single-game pass. */
export async function buyGamePass(fd: FormData): Promise<void> {
  const parsed = parseForm(Id, fd);
  if (!parsed.ok) redirect('/packages');
  const back = `/checkout/game/${parsed.data.id}`;
  const viewer = await getViewer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(back)}`);
  const r = await startGamePassCheckout({ viewer, gameId: parsed.data.id });
  if ('error' in r) redirect(withFlash(back, { err: r.error }));
  redirect(r.url);
}
