// Promo codes, kept in step with Stripe: each code is a Stripe coupon (the discount) with a
// promotion code (what buyers type) in the current mode. Stripe can't change a coupon's discount,
// so a changed code gets a new coupon and the old promotion code is switched off.
import 'server-only';
import { asc, eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import { db } from '@/db';
import { promoCodes } from '@/db/schema';
import { invalidate } from '@/lib/cache';
import { stripe, stripeMode } from '@/lib/stripe';
import { STORE_SCOPE } from './catalog';
import { keyProblem, productFor } from './stripe-sync';

export type PromoRow = typeof promoCodes.$inferSelect;

export async function listPromos(): Promise<PromoRow[]> {
  return db.select().from(promoCodes).orderBy(asc(promoCodes.code));
}

export async function promoById(id: number): Promise<PromoRow | null> {
  const [row] = await db.select().from(promoCodes).where(eq(promoCodes.id, id)).limit(1);
  return row ?? null;
}

const stripeReady = () => !!stripe() && !keyProblem();

/** Switch off a code's promotion code at Stripe (its coupon stays for the people already using it). */
export async function retireAtStripe(p: PromoRow): Promise<void> {
  const s = stripe();
  if (!s || !p.stripePromotionCodeId || p.stripeMode !== stripeMode()) return;
  try {
    await s.promotionCodes.update(p.stripePromotionCodeId, { active: false });
  } catch (err) {
    if ((err as { code?: string }).code !== 'resource_missing') throw err;
  }
}

/** The code's promotion code at Stripe in this mode, made when missing. Null when Stripe isn't set up or the code is off. */
export async function stripePromotionFor(promoId: number): Promise<string | null> {
  const p = await promoById(promoId);
  if (!p || !p.active || !stripeReady()) return null;
  const mode = stripeMode();
  if (p.stripePromotionCodeId && p.stripeMode === mode) return p.stripePromotionCodeId;
  const s = stripe()!;
  const products = [];
  for (const id of p.packageIds) products.push(await productFor(id));
  const coupon = await s.coupons.create({
    name: p.code.toUpperCase().slice(0, 40),
    ...(p.percentOff ? { percent_off: p.percentOff } : { amount_off: p.amountOff ?? 0, currency: p.currency || 'cad' }),
    duration: (p.duration === 'forever' || p.duration === 'repeating' ? p.duration : 'once') as Stripe.CouponCreateParams.Duration,
    ...(p.duration === 'repeating' && p.durationMonths ? { duration_in_months: p.durationMonths } : {}),
    ...(products.length ? { applies_to: { products } } : {}),
    metadata: { app: 'hockeyweb', promoId: String(p.id) },
  });
  const promo = await s.promotionCodes.create({
    promotion: { type: 'coupon', coupon: coupon.id },
    code: p.code.toUpperCase(),
    ...(p.maxRedemptions ? { max_redemptions: Math.max(1, p.maxRedemptions - p.timesRedeemed) } : {}),
    ...(p.expiresAt ? { expires_at: Math.floor(p.expiresAt.getTime() / 1000) } : {}),
    metadata: { app: 'hockeyweb', promoId: String(p.id) },
  });
  await db.update(promoCodes).set({ stripeCouponId: coupon.id, stripePromotionCodeId: promo.id, stripeMode: mode }).where(eq(promoCodes.id, p.id));
  return promo.id;
}

export interface PromoInput {
  code: string;
  description: string | null;
  percentOff: number | null;
  amountOff: number | null;
  currency: string | null;
  duration: 'once' | 'repeating' | 'forever';
  durationMonths: number | null;
  maxRedemptions: number | null;
  expiresAt: Date | null;
  packageIds: number[];
  active: boolean;
}

const terms = (p: Pick<PromoRow, 'percentOff' | 'amountOff' | 'currency' | 'duration' | 'durationMonths' | 'packageIds' | 'maxRedemptions' | 'expiresAt'>) =>
  JSON.stringify([p.percentOff, p.amountOff, p.currency, p.duration, p.durationMonths, [...p.packageIds].sort(), p.maxRedemptions, p.expiresAt?.getTime() ?? null]);

/** Save a code (new or changed) and bring Stripe in step. Returns a message when Stripe couldn't be reached. */
export async function savePromo(id: number | null, input: PromoInput, createdBy: number): Promise<{ id: number; stripeError: string | null }> {
  const values = { ...input, code: input.code.toUpperCase() };
  let row: PromoRow;
  if (id) {
    const before = await promoById(id);
    if (!before) throw new Error('No such code');
    const changed = terms(before) !== terms({ ...before, ...values }) || before.code.toUpperCase() !== values.code || !values.active;
    if (changed) await retireAtStripe(before).catch(() => {});
    [row] = await db.update(promoCodes).set({
      ...values, ...(changed ? { stripeCouponId: null, stripePromotionCodeId: null, stripeMode: null } : {}),
    }).where(eq(promoCodes.id, id)).returning();
  } else {
    [row] = await db.insert(promoCodes).values({ ...values, createdBy }).returning();
  }
  invalidate(STORE_SCOPE);
  let stripeError: string | null = null;
  if (row.active && stripeReady()) {
    try {
      await stripePromotionFor(row.id);
    } catch (err) {
      stripeError = (err as Error).message;
    }
  }
  return { id: row.id, stripeError };
}

/** A code no one has used can go; one that was used is switched off instead (the sales keep its name). */
export async function removePromo(id: number): Promise<'deleted' | 'deactivated'> {
  const p = await promoById(id);
  if (!p) return 'deleted';
  await retireAtStripe(p).catch(() => {});
  invalidate(STORE_SCOPE);
  if (p.timesRedeemed > 0) {
    await db.update(promoCodes).set({ active: false, stripePromotionCodeId: null, stripeCouponId: null, stripeMode: null }).where(eq(promoCodes.id, id));
    return 'deactivated';
  }
  await db.delete(promoCodes).where(eq(promoCodes.id, id));
  return 'deleted';
}

/** Every active code at Stripe (after connecting Stripe, or switching to the live key). */
export async function syncAllPromos(): Promise<{ synced: number; errors: string[] }> {
  const out = { synced: 0, errors: [] as string[] };
  if (!stripeReady()) return out;
  for (const p of await listPromos()) {
    if (!p.active) continue;
    try {
      if (await stripePromotionFor(p.id)) out.synced++;
    } catch (err) {
      out.errors.push(`${p.code}: ${(err as Error).message}`);
    }
  }
  return out;
}
