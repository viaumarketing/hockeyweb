'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getViewer } from '@/lib/auth/viewer';
import { startPackageCheckout } from '@/lib/commerce/checkout';
import { f, parseForm, withFlash } from '@/lib/forms';

const BuySchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{1,60}$/),
  priceId: z.coerce.number().int().positive('Choose a price'),
  promo: f.text(40).optional().default(''),
  league: f.text(60).optional().default(''),
});

/** "Continue to checkout": sign in first if needed, then Stripe's checkout page (or the demo's). */
export async function buyPackage(fd: FormData): Promise<void> {
  const parsed = parseForm(BuySchema, fd);
  if (!parsed.ok) {
    const slug = String(fd.get('slug') || '');
    redirect(/^[a-z0-9-]{1,60}$/.test(slug) ? withFlash(`/packages/${slug}`, { err: 'Choose a price.' }) : '/packages');
  }
  const { slug, priceId, promo, league } = parsed.data;
  const qs = new URLSearchParams({ price: String(priceId), ...(promo ? { promo } : {}), ...(league ? { league } : {}) });
  const back = `/packages/${slug}?${qs}`;
  const viewer = await getViewer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(back)}`);
  const r = await startPackageCheckout({ viewer, priceId, promoCode: promo || null });
  if ('error' in r) redirect(withFlash(back, { err: r.error }));
  redirect(r.url);
}
