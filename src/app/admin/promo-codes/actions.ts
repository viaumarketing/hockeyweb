'use server';
// Promo codes, kept in step with Stripe.
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { removePromo, savePromo, syncAllPromos } from '@/lib/commerce/promos';
import { PromoSchema, promoInput } from '@/lib/commerce/schemas';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { parseForm, withFlash, type FormState } from '@/lib/forms';

export async function savePromoAction(id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(PromoSchema, fd);
  if (!parsed.ok) return parsed.state;
  const { timezone } = await getGeneralSettings();
  let r: Awaited<ReturnType<typeof savePromo>>;
  try {
    r = await savePromo(id, promoInput(parsed.data, timezone), viewer.id);
  } catch (err) {
    const msg = (err as { code?: string }).code === '23505' ? 'Another code is already called that.' : (err as Error).message;
    return { ok: false, error: msg, fieldErrors: (err as { code?: string }).code === '23505' ? { code: msg } : undefined };
  }
  const saved = id ? 'Code saved.' : `${parsed.data.code} is ready to use.`;
  redirect(withFlash('/admin/promo-codes', r.stripeError ? { ok: saved, err: `Stripe didn't take it yet: ${r.stripeError}` } : { ok: saved }));
}

export async function removePromoAction(fd: FormData): Promise<void> {
  await requirePlatformAdmin();
  const id = Number(fd.get('id'));
  const r = await removePromo(Number.isInteger(id) ? id : 0);
  redirect(withFlash('/admin/promo-codes', { ok: r === 'deleted' ? 'Code deleted.' : 'The code was used, so it was switched off instead of deleted.' }));
}

export async function syncPromosAction(): Promise<void> {
  await requirePlatformAdmin();
  const r = await syncAllPromos();
  redirect(withFlash('/admin/promo-codes', r.errors.length
    ? { ok: `${r.synced} codes are at Stripe.`, err: r.errors.slice(0, 3).join(' · ') }
    : { ok: r.synced ? `All ${r.synced} active codes are at Stripe.` : 'No active codes to send.' }));
}
