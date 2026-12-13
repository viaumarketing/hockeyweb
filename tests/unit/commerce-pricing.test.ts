// Prices, periods, promo codes, the store's forms and what a purchase unlocks: the plain functions
// behind the store, the checkout, the webhook and the reports.
import { describe, expect, it } from 'vitest';
import { entitlementCovers, purchaseEnds, purchaseGivesAccess, type Entitlement } from '@/lib/commerce/access';
import { purchaseState } from '@/lib/commerce/labels';
import {
  accessLabel, addInterval, applyPromo, cadenceLabel, cadenceShort, monthlyEquivalent, normalizePromoCode, oneTimeAccessEnd,
  priceOnSale, priceProblem, priceTag, promoLabel, promoProblem, savings, trialLabel, type PriceDraft, type PriceLike, type PromoLike,
} from '@/lib/commerce/pricing';
import { CompSchema, compTarget, endOfDay, parseAmount, priceInput, PriceSchema, promoInput, PromoSchema } from '@/lib/commerce/schemas';

const DAY = 86_400_000;
const TZ = 'America/Toronto';
const utc = (s: string) => new Date(`${s}Z`);

const monthly: PriceLike = { kind: 'recurring', interval: 'month', intervalCount: 1, amount: 1499, currency: 'cad', accessDays: null, accessUntil: null, trialDays: null };
const yearly: PriceLike = { ...monthly, interval: 'year', amount: 11999 };
const quarterly: PriceLike = { ...monthly, intervalCount: 3, amount: 3999 };
const days30: PriceLike = { ...monthly, kind: 'one_time', interval: null, amount: 2999, accessDays: 30 };
const season: PriceLike = { ...days30, accessDays: null, accessUntil: '2027-04-30', amount: 7999 };

describe('periods', () => {
  it('adds months and years, keeping the day of the month where it exists', () => {
    expect(addInterval(utc('2027-01-31T15:30:00'), 'month')).toEqual(utc('2027-02-28T15:30:00'));
    expect(addInterval(utc('2028-01-31T15:30:00'), 'month')).toEqual(utc('2028-02-29T15:30:00'));
    expect(addInterval(utc('2027-03-15T00:00:00'), 'month', 3)).toEqual(utc('2027-06-15T00:00:00'));
    expect(addInterval(utc('2027-12-31T08:00:00'), 'month')).toEqual(utc('2028-01-31T08:00:00'));
    expect(addInterval(utc('2028-02-29T12:00:00'), 'year')).toEqual(utc('2029-02-28T12:00:00'));
    expect(addInterval(utc('2027-05-10T12:00:00'), 'month', 0)).toEqual(utc('2027-06-10T12:00:00'));
  });

  it('ends a pass at the end of its last day in the platform time zone, or after its days', () => {
    expect(oneTimeAccessEnd(season, utc('2026-10-01T00:00:00'), TZ)).toEqual(utc('2027-05-01T04:00:00'));
    expect(oneTimeAccessEnd({ accessDays: null, accessUntil: '2027-01-31' }, new Date(), TZ)).toEqual(utc('2027-02-01T05:00:00'));
    expect(oneTimeAccessEnd({ accessDays: null, accessUntil: '2027-01-31' }, new Date(), 'Asia/Tokyo')).toEqual(utc('2027-01-31T15:00:00'));
    const start = utc('2027-01-10T18:00:00');
    expect(oneTimeAccessEnd(days30, start, TZ)).toEqual(new Date(start.getTime() + 30 * DAY));
    expect(oneTimeAccessEnd({ accessDays: null, accessUntil: null }, start, TZ)).toBeNull();
    expect(endOfDay('2027-04-30', TZ)).toEqual(utc('2027-05-01T04:00:00'));
  });
});

describe('price labels', () => {
  it('names the cadence, the access and the trial', () => {
    expect([monthly, yearly, quarterly, days30].map(cadenceLabel)).toEqual(['per month', 'per year', 'every 3 months', 'one payment']);
    expect([monthly, yearly, quarterly, days30].map(cadenceShort)).toEqual(['/mo', '/yr', '/3 mo', '']);
    expect(priceTag(monthly)).toBe('$14.99/mo');
    expect(priceTag(season)).toBe('$79.99');
    expect(accessLabel(monthly)).toBe('Renews every month until you cancel');
    expect(accessLabel(quarterly)).toBe('Renews every 3 months until you cancel');
    expect(accessLabel(days30)).toBe('30 days of access');
    expect(accessLabel({ ...days30, accessDays: 1 })).toBe('1 day of access');
    expect(accessLabel(season)).toBe('Access until Apr 30, 2027');
    expect(trialLabel({ kind: 'recurring', trialDays: 7 })).toBe('7-day free trial');
    expect(trialLabel({ kind: 'one_time', trialDays: 7 })).toBeNull();
    expect(trialLabel({ kind: 'recurring', trialDays: 0 })).toBeNull();
  });

  it('compares prices by the month and finds the savings', () => {
    expect(monthlyEquivalent(monthly)).toBe(1499);
    expect(monthlyEquivalent(yearly)).toBe(1000);
    expect(monthlyEquivalent(quarterly)).toBe(1333);
    expect(monthlyEquivalent({ ...days30, accessDays: 365, amount: 7999 })).toBe(667);
    expect(monthlyEquivalent(season)).toBeNull();
    const s = savings([{ ...monthly, id: 1 }, { ...yearly, id: 2 }, { ...quarterly, id: 3 }, { ...days30, id: 4 }]);
    expect([...s.entries()]).toEqual([[2, 33], [3, 11]]);
    expect(savings([{ ...days30, id: 4 }]).size).toBe(0);
  });
});

describe('what is on sale', () => {
  const now = utc('2027-01-15T12:00:00').getTime();
  it('sells active prices of at least the smallest charge, and season passes until their season ends', () => {
    expect(priceOnSale(monthly, TZ, now)).toBe(true);
    expect(priceOnSale({ ...monthly, active: false }, TZ, now)).toBe(false);
    expect(priceOnSale({ ...monthly, amount: 49 }, TZ, now)).toBe(false);
    expect(priceOnSale({ ...monthly, amount: 0, trialDays: 14 }, TZ, now)).toBe(true);
    expect(priceOnSale({ ...monthly, interval: 'week' }, TZ, now)).toBe(false);
    expect(priceOnSale(days30, TZ, now)).toBe(true);
    expect(priceOnSale({ ...days30, accessDays: null }, TZ, now)).toBe(false);
    expect(priceOnSale(season, TZ, now)).toBe(true);
    expect(priceOnSale(season, TZ, utc('2027-05-01T03:59:00').getTime())).toBe(true);
    expect(priceOnSale(season, TZ, utc('2027-05-01T04:00:00').getTime())).toBe(false);
  });
});

describe('price rules', () => {
  const draft = (p: Partial<PriceDraft>): PriceDraft => ({ ...monthly, label: 'Monthly', ...p });
  const field = (p: Partial<PriceDraft>) => priceProblem(draft(p))?.field ?? null;

  it('accepts sound prices', () => {
    expect(priceProblem(draft({}))).toBeNull();
    expect(priceProblem(draft({ interval: 'year', trialDays: 365 }))).toBeNull();
    expect(priceProblem(draft({ ...days30 }))).toBeNull();
    expect(priceProblem(draft({ ...season }))).toBeNull();
  });

  it('names the field that is wrong', () => {
    expect(field({ label: '  ' })).toBe('label');
    expect(priceProblem(draft({ amount: 49 }))).toEqual({ field: 'amount', error: "At least $0.50, Stripe's smallest charge" });
    expect(field({ amount: 14.5 })).toBe('amount');
    expect(field({ amount: 1_000_001 })).toBe('amount');
    expect(field({ interval: null })).toBe('interval');
    expect(field({ intervalCount: 13 })).toBe('intervalCount');
    expect(field({ interval: 'year', intervalCount: 2 })).toBe('intervalCount');
    expect(field({ intervalCount: 0 })).toBe('intervalCount');
    expect(field({ trialDays: 0 })).toBe('trialDays');
    expect(field({ trialDays: 366 })).toBe('trialDays');
    expect(field({ kind: 'weekly' })).toBe('kind');
    expect(field({ ...days30, trialDays: 7 })).toBe('trialDays');
    expect(field({ ...days30, accessUntil: '2027-04-30' })).toBe('accessDays');
    expect(field({ ...days30, accessDays: null })).toBe('accessDays');
    expect(field({ ...days30, accessDays: 3661 })).toBe('accessDays');
    expect(field({ ...season, accessUntil: '2027-4-30' })).toBe('accessUntil');
  });
});

describe('promo codes', () => {
  const promo = (p: Partial<PromoLike> = {}): PromoLike => ({
    code: 'FACEOFF20', percentOff: 20, amountOff: null, currency: null, duration: 'once', durationMonths: null,
    maxRedemptions: null, expiresAt: null, packageIds: [], active: true, timesRedeemed: 0, ...p,
  });
  const now = utc('2027-01-15T12:00:00').getTime();
  const ctx = { packageId: 7, currency: 'cad', recurring: true, now };

  it('keeps codes in capitals', () => {
    expect(normalizePromoCode(' faceoff20 ')).toBe('FACEOFF20');
    expect(normalizePromoCode('spring_sale-2027')).toBe('SPRING_SALE-2027');
    expect(normalizePromoCode('ab')).toBeNull();
    expect(normalizePromoCode('-abc')).toBeNull();
    expect(normalizePromoCode('two words')).toBeNull();
    expect(normalizePromoCode('A'.repeat(40))).toBe('A'.repeat(40));
    expect(normalizePromoCode('A'.repeat(41))).toBeNull();
    expect(normalizePromoCode(null)).toBeNull();
  });

  it('says why a code cannot be used', () => {
    expect(promoProblem(promo(), ctx)).toBeNull();
    expect(promoProblem(null, ctx)).toBe("That code isn't valid.");
    expect(promoProblem(promo({ active: false }), ctx)).toBe("That code isn't valid.");
    expect(promoProblem(promo({ expiresAt: new Date(now) }), ctx)).toBe('That code has expired.');
    expect(promoProblem(promo({ expiresAt: new Date(now + 1000) }), ctx)).toBeNull();
    expect(promoProblem(promo({ maxRedemptions: 10, timesRedeemed: 10 }), ctx)).toBe('That code has been used up.');
    expect(promoProblem(promo({ maxRedemptions: 10, timesRedeemed: 9 }), ctx)).toBeNull();
    expect(promoProblem(promo({ packageIds: [8, 9] }), ctx)).toBe("That code doesn't apply to this package.");
    expect(promoProblem(promo({ packageIds: [7] }), ctx)).toBeNull();
    expect(promoProblem(promo({ packageIds: [7] }), { ...ctx, packageId: null })).toBe("That code doesn't apply to this package.");
    expect(promoProblem(promo({ percentOff: null, amountOff: 500, currency: 'usd' }), ctx)).toBe("That code doesn't apply to prices in this currency.");
    expect(promoProblem(promo({ percentOff: null, amountOff: 500, currency: 'CAD' }), ctx)).toBeNull();
    expect(promoProblem(promo({ duration: 'repeating', durationMonths: null }), ctx)).toBe("That code isn't valid.");
  });

  it('takes the discount off the first payment, never below zero', () => {
    expect(applyPromo(1499, promo())).toBe(1199);
    expect(applyPromo(2999, promo())).toBe(2399);
    expect(applyPromo(1499, promo({ percentOff: null, amountOff: 500 }))).toBe(999);
    expect(applyPromo(400, promo({ percentOff: null, amountOff: 500 }))).toBe(0);
    expect(applyPromo(1499, promo({ percentOff: 150 }))).toBe(0);
    expect(applyPromo(1499, null)).toBe(1499);
  });

  it('describes the discount', () => {
    expect(promoLabel(promo())).toBe('20% off the first payment');
    expect(promoLabel(promo({ percentOff: null, amountOff: 500, currency: 'cad', duration: 'repeating', durationMonths: 3 }))).toBe('$5.00 off for 3 months');
    expect(promoLabel(promo({ duration: 'repeating', durationMonths: 1 }))).toBe('20% off for 1 month');
    expect(promoLabel(promo({ percentOff: 15, duration: 'forever' }))).toBe('15% off every payment');
  });
});

describe('the store forms', () => {
  it('reads amounts the way people type them', () => {
    expect(['14.99', '$14', '1,250.00', '14,99', '0.5', ' 9 ', '$ 1 250'].map(parseAmount)).toEqual([1499, 1400, 125000, 1499, 50, 900, 125000]);
    expect(['abc', '14.999', '', '-5', '12345678', '1.2.3'].map(parseAmount)).toEqual([null, null, null, null, null, null]);
  });

  it('keeps only the fields that fit the kind of price', () => {
    const pass = PriceSchema.parse({
      label: 'Season pass', kind: 'one_time', amount: '79.99', currency: 'cad', interval: 'month', intervalCount: '1', trialDays: '7',
      ends: 'date', accessDays: '120', accessUntil: '2027-04-30', active: 'on', sortOrder: '',
    });
    expect(priceInput(pass)).toEqual({
      label: 'Season pass', kind: 'one_time', amount: 7999, currency: 'cad', interval: null, intervalCount: 1, trialDays: null,
      accessDays: null, accessUntil: '2027-04-30', active: true, sortOrder: 0,
    });
    const sub = PriceSchema.parse({
      label: 'Yearly', kind: 'recurring', amount: '$119.99', currency: 'usd', interval: 'year', intervalCount: '', trialDays: '14',
      ends: 'days', accessDays: '30', accessUntil: '', sortOrder: '2',
    });
    expect(priceInput(sub)).toEqual({
      label: 'Yearly', kind: 'recurring', amount: 11999, currency: 'usd', interval: 'year', intervalCount: 1, trialDays: 14,
      accessDays: null, accessUntil: null, active: false, sortOrder: 2,
    });
    const bad = PriceSchema.safeParse({ label: 'Monthly', kind: 'recurring', amount: 'lots', currency: 'cad' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues.map(i => [i.path.join('.'), i.message])).toEqual([['amount', 'Enter an amount like 14.99']]);
  });

  it('reads a promo code form', () => {
    const amountOff = PromoSchema.parse({
      code: ' spring-10 ', type: 'amount', percentOff: '', amountOff: '5', currency: 'usd', duration: 'repeating', durationMonths: '3',
      maxRedemptions: '100', expiresOn: '2027-01-31', packageIds: ['3', '4'], active: 'on',
    });
    expect(promoInput(amountOff, TZ)).toEqual({
      code: 'SPRING-10', description: null, percentOff: null, amountOff: 500, currency: 'usd', duration: 'repeating', durationMonths: 3,
      maxRedemptions: 100, expiresAt: utc('2027-02-01T05:00:00'), packageIds: [3, 4], active: true,
    });
    const pct = PromoSchema.parse({ code: 'faceoff20', type: 'percent', percentOff: '20', amountOff: '5', currency: 'usd', duration: 'once', durationMonths: '6' });
    expect(promoInput(pct, TZ)).toMatchObject({ code: 'FACEOFF20', percentOff: 20, amountOff: null, currency: null, durationMonths: null, expiresAt: null, packageIds: [], active: false });
    const bad = PromoSchema.safeParse({ code: 'GOOD1', type: 'percent', duration: 'repeating' });
    expect(bad.error?.issues.map(i => i.path.join('.'))).toEqual(['percentOff', 'durationMonths']);
    expect(PromoSchema.safeParse({ code: 'x', type: 'percent', percentOff: '10', duration: 'once' }).error?.issues[0]?.path).toEqual(['code']);
  });

  it('reads a gift form', () => {
    expect(CompSchema.parse({ email: ' Fan@Example.com ', target: 'pkg:3', until: '', note: '', notify: 'on' }))
      .toEqual({ email: 'fan@example.com', target: 'pkg:3', until: null, note: null, notify: true });
    expect(CompSchema.safeParse({ email: 'fan@example.com', target: 'team:3' }).success).toBe(false);
    expect(compTarget('pkg:12')).toEqual({ packageId: 12, leagueId: null });
    expect(compTarget('league:3')).toEqual({ packageId: null, leagueId: 3 });
  });
});

describe('what a purchase unlocks', () => {
  const now = utc('2027-01-15T12:00:00').getTime();
  const at = (days: number) => new Date(now + days * DAY);
  const p = (x: Partial<Parameters<typeof purchaseGivesAccess>[0]>) => ({ status: 'active', startsAt: at(-10), accessUntil: null, currentPeriodEnd: null, ...x });

  it('gives access while a purchase is live', () => {
    expect(purchaseGivesAccess(p({}), now)).toBe(true);
    expect(purchaseGivesAccess(p({ accessUntil: at(1) }), now)).toBe(true);
    expect(purchaseGivesAccess(p({ accessUntil: at(-1) }), now)).toBe(false);
    expect(purchaseGivesAccess(p({ status: 'past_due', accessUntil: at(0.5) }), now)).toBe(true);
    expect(purchaseGivesAccess(p({ status: 'canceled', currentPeriodEnd: at(3) }), now)).toBe(true);
    expect(purchaseGivesAccess(p({ status: 'canceled' }), now)).toBe(false);
    expect(purchaseGivesAccess(p({ status: 'refunded' }), now)).toBe(false);
    expect(purchaseGivesAccess(p({ status: 'pending' }), now)).toBe(false);
    expect(purchaseGivesAccess(p({ startsAt: at(1) }), now)).toBe(false);
    expect(purchaseEnds(p({ status: 'canceled', currentPeriodEnd: at(3) }))).toEqual(at(3));
    expect(purchaseEnds(p({ accessUntil: at(5), currentPeriodEnd: at(3) }))).toEqual(at(5));
  });

  it('covers its leagues and features, and a game pass only its game', () => {
    const e = (x: Partial<Entitlement>): Entitlement => ({
      purchaseId: 1, kind: 'subscription', label: 'Pass', leagues: [1, 2], features: ['live', 'replays'], gameId: null, packageId: 1, endsAt: null, ...x,
    });
    expect(entitlementCovers(e({}), 2, 'live')).toBe(true);
    expect(entitlementCovers(e({}), 3, 'live')).toBe(false);
    expect(entitlementCovers(e({}), 1, 'premium_stats')).toBe(false);
    expect(entitlementCovers(e({ leagues: 'all' }), 99, 'replays')).toBe(true);
    const pass = e({ kind: 'game_pass', leagues: [1], gameId: 50, packageId: null });
    expect(entitlementCovers(pass, 1, 'live', 50)).toBe(true);
    expect(entitlementCovers(pass, 1, 'live', 51)).toBe(false);
    expect(entitlementCovers(pass, 1, 'live')).toBe(false);
  });

  it('says where a purchase stands', () => {
    const sub = { kind: 'subscription', status: 'active', accessUntil: at(32), currentPeriodEnd: at(31), cancelAtPeriodEnd: false };
    expect(purchaseState(sub, TZ, now)).toMatchObject({ label: 'Renews Feb 15, 2027', tone: 'green', live: true });
    expect(purchaseState({ ...sub, cancelAtPeriodEnd: true, accessUntil: at(31) }, TZ, now)).toMatchObject({ label: 'Ends Feb 15, 2027', tone: 'amber', live: true });
    expect(purchaseState({ ...sub, status: 'trialing', currentPeriodEnd: at(7), accessUntil: at(8) }, TZ, now)).toMatchObject({ label: 'Trial ends Jan 22, 2027', tone: 'blue' });
    expect(purchaseState({ ...sub, status: 'past_due', accessUntil: at(0.5) }, TZ, now)).toMatchObject({ label: 'Payment failed', tone: 'red', live: true });
    expect(purchaseState({ ...sub, status: 'canceled', accessUntil: at(-2) }, TZ, now)).toMatchObject({ label: 'Ended Jan 13, 2027', live: false });
    expect(purchaseState({ ...sub, status: 'pending' }, TZ, now)).toMatchObject({ label: 'Waiting for payment', live: false });
    const passState = { kind: 'one_time', status: 'active', accessUntil: at(30), currentPeriodEnd: null, cancelAtPeriodEnd: false };
    expect(purchaseState(passState, TZ, now)).toMatchObject({ label: 'Until Feb 14, 2027', live: true });
    expect(purchaseState({ ...passState, status: 'expired', accessUntil: at(-1) }, TZ, now)).toMatchObject({ label: 'Ended Jan 14, 2027', live: false });
    expect(purchaseState({ ...passState, status: 'refunded' }, TZ, now)).toMatchObject({ label: 'Refunded', live: false });
  });
});
