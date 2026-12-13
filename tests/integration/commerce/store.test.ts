// What purchases unlock, read from the database, and the demo checkout from start to finish
// (no Stripe key in tests, so the store takes demo payments).
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db';
import { packagePrices, packages, payments, promoCodes, purchases } from '@/db/schema';
import { coveringEntitlement, entitlementsFor, featureAccess } from '@/lib/commerce/access';
import { abandonCheckout, completeDemoCheckout, demoTotal, startPackageCheckout } from '@/lib/commerce/checkout';
import { addInterval, RENEWAL_GRACE_MS } from '@/lib/commerce/pricing';
import { endNow, grantComp, purchaseById } from '@/lib/commerce/purchases';
import { refundPurchase, renewDemoSubscriptions, setRenewal } from '@/lib/commerce/stripe-sync';
import { demoPayments } from '@/lib/stripe';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { DAY, idFrom, makeLeague, makePackage, makePrice, makePurchase, makeUser, viewerOf } from './fixtures';

const available = await dbAvailable();
const later = (ms: number) => new Date(Date.now() + ms);

describe.skipIf(!available)('what purchases unlock', () => {
  let A: Awaited<ReturnType<typeof makeLeague>>;
  let B: typeof A;
  let C: typeof A;

  beforeEach(async () => {
    await truncateAll();
    A = await makeLeague('aaa');
    B = await makeLeague('bbb');
    C = await makeLeague('ccc');
  });

  it('a package for chosen leagues covers those leagues and its features only', async () => {
    const pkg = await makePackage('east', { leagueIds: [A.id], features: ['live', 'replays', 'premium_stats'] });
    const u = await makeUser('fan@example.com');
    const p = await makePurchase({ userId: u.id, email: u.email, packageId: pkg.id, currentPeriodEnd: later(9 * DAY), accessUntil: later(10 * DAY) });
    const v = viewerOf(u);
    expect(await featureAccess(v, A.id, 'premium_stats')).toEqual({ ok: true, reason: 'package', purchaseId: p.id });
    expect(await featureAccess(v, A.id, 'downloads')).toEqual({ ok: false, reason: 'purchase' });
    expect(await featureAccess(v, B.id, 'live')).toEqual({ ok: false, reason: 'purchase' });
    expect(await featureAccess(null, A.id, 'live')).toEqual({ ok: false, reason: 'signin' });
  });

  it('an every-league package covers leagues added later, and a cancelled one plays to the end of its period', async () => {
    const pkg = await makePackage('everything', { scope: 'all' });
    const u = await makeUser('all@example.com');
    const end = later(3 * DAY);
    await makePurchase({ userId: u.id, email: u.email, packageId: pkg.id, status: 'canceled', currentPeriodEnd: end, accessUntil: null });
    const added = await makeLeague('ddd');
    const e = await coveringEntitlement(u.id, added.id, 'live');
    expect(e).toMatchObject({ leagues: 'all', packageId: pkg.id, kind: 'subscription' });
    expect(e?.endsAt?.getTime()).toBe(end.getTime());
    expect(await coveringEntitlement(u.id, added.id, 'premium_stats')).toBeNull();
  });

  it("a league's own package covers that league, and a gift for a league covers all of it", async () => {
    const own = await makePackage('bbb-plus', { ownerLeagueId: B.id, features: ['live'] });
    const u = await makeUser('own@example.com');
    await makePurchase({ userId: u.id, email: u.email, kind: 'one_time', packageId: own.id, accessUntil: later(DAY) });
    expect(await coveringEntitlement(u.id, B.id, 'live')).toMatchObject({ leagues: [B.id], kind: 'one_time' });
    expect(await coveringEntitlement(u.id, A.id, 'live')).toBeNull();

    const g = await makeUser('gift@example.com');
    const gift = await makePurchase({ userId: g.id, email: g.email, kind: 'comp', source: 'comp', leagueId: C.id });
    expect(await featureAccess(viewerOf(g), C.id, 'downloads')).toEqual({ ok: true, reason: 'comp', purchaseId: gift.id });
    expect(await featureAccess(viewerOf(g), A.id, 'live')).toEqual({ ok: false, reason: 'purchase' });
  });

  it('nothing is unlocked by a purchase that ran out, was refunded, is waiting or has yet to start', async () => {
    const pkg = await makePackage('everything', { scope: 'all' });
    const u = await makeUser('none@example.com');
    const base = { userId: u.id, email: u.email, packageId: pkg.id };
    await makePurchase({ ...base, kind: 'one_time', accessUntil: later(-60_000) });
    await makePurchase({ ...base, status: 'refunded' });
    await makePurchase({ ...base, status: 'pending' });
    await makePurchase({ ...base, status: 'expired' });
    await makePurchase({ ...base, status: 'failed' });
    await makePurchase({ ...base, status: 'canceled', currentPeriodEnd: null });
    await makePurchase({ ...base, kind: 'comp', source: 'comp', startsAt: later(DAY) });
    expect(await entitlementsFor(u.id)).toEqual([]);
  });

  it('a renewal waiting on a payment plays through its grace day, and league staff need nothing', async () => {
    const pkg = await makePackage('east', { leagueIds: [A.id] });
    const u = await makeUser('late@example.com');
    await makePurchase({ userId: u.id, email: u.email, packageId: pkg.id, status: 'past_due', accessUntil: later(3_600_000) });
    expect(await coveringEntitlement(u.id, A.id, 'replays')).not.toBeNull();
    const staff = viewerOf(await makeUser('staff@example.com'), { memberships: [{ leagueId: A.id, role: 'scorekeeper', teamId: null }] });
    expect(await featureAccess(staff, A.id, 'premium_stats')).toEqual({ ok: true, reason: 'staff', purchaseId: null });
    expect(await featureAccess(staff, B.id, 'live')).toEqual({ ok: false, reason: 'purchase' });
  });
});

describe.skipIf(!available)('the demo checkout', () => {
  let A: Awaited<ReturnType<typeof makeLeague>>;
  let pkg: Awaited<ReturnType<typeof makePackage>>;
  let monthly: Awaited<ReturnType<typeof makePrice>>;
  let yearly: typeof monthly;
  let pass: typeof monthly;
  let buyer: Awaited<ReturnType<typeof makeUser>>;
  let v: ReturnType<typeof viewerOf>;

  beforeEach(async () => {
    await truncateAll();
    A = await makeLeague('aaa');
    pkg = await makePackage('east', { leagueIds: [A.id] });
    monthly = await makePrice(pkg.id, { label: 'Monthly', amount: 1499, trialDays: 7 });
    yearly = await makePrice(pkg.id, { label: 'Yearly', interval: 'year', amount: 11999 });
    pass = await makePrice(pkg.id, { label: '30 days', kind: 'one_time', interval: null, amount: 2999, accessDays: 30 });
    buyer = await makeUser('buyer@example.com');
    v = viewerOf(buyer);
    await db.insert(promoCodes).values({ code: 'FACEOFF20', percentOff: 20, duration: 'once' });
  });

  it('runs only where it cannot be a real store', async () => {
    expect(demoPayments()).toBe(true);
  });

  it('starts a free trial once, charges nothing for it, and does not sell the package twice', async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: monthly.id }));
    expect(await purchaseById(id)).toMatchObject({ status: 'pending', source: 'demo', kind: 'subscription', note: 'trial:7', amount: 1499 });

    const before = Date.now();
    expect(await completeDemoCheckout(id, v)).toMatchObject({ ok: true });
    const p = (await purchaseById(id))!;
    expect(p).toMatchObject({ status: 'trialing', note: null });
    const trialEnd = p.currentPeriodEnd!.getTime();
    expect(trialEnd).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(trialEnd).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    expect(p.accessUntil!.getTime()).toBe(trialEnd + RENEWAL_GRACE_MS);
    expect(await db.$count(payments)).toBe(0);
    expect(await coveringEntitlement(buyer.id, A.id, 'live')).toMatchObject({ purchaseId: id });
    expect(await startPackageCheckout({ viewer: v, priceId: yearly.id })).toEqual({ error: 'You already have this package.' });

    // cancelled during the trial: buying again near its end works, without a second trial
    const stopped = (await setRenewal(p, false))!;
    expect(stopped).toMatchObject({ cancelAtPeriodEnd: true });
    expect(stopped.accessUntil!.getTime()).toBe(trialEnd);
    const id2 = idFrom(await startPackageCheckout({ viewer: v, priceId: monthly.id }));
    expect((await purchaseById(id2))!.note).toBeNull();
    await completeDemoCheckout(id2, v);
    expect(await purchaseById(id2)).toMatchObject({ status: 'active', amount: 1499 });
    expect(await db.select({ amount: payments.amount, kind: payments.kind }).from(payments)).toEqual([{ amount: 1499, kind: 'charge' }]);
  });

  it('takes a promo code off a pass, and records the payment and the code once', async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: pass.id, promoCode: ' faceoff20 ' }));
    const pending = (await purchaseById(id))!;
    expect(pending).toMatchObject({ promoCode: 'FACEOFF20', amount: 2999, kind: 'one_time' });
    expect(await demoTotal(pending)).toEqual({ amount: 2399, promoLabel: 'FACEOFF20: 20% off the first payment' });

    const start = Date.now();
    await completeDemoCheckout(id, v);
    expect(await completeDemoCheckout(id, v)).toMatchObject({ ok: true }); // a second click changes nothing
    const p = (await purchaseById(id))!;
    expect(p).toMatchObject({ status: 'active', amount: 2399 });
    expect(p.accessUntil!.getTime() - start).toBeGreaterThanOrEqual(30 * DAY);
    expect(p.accessUntil!.getTime() - Date.now()).toBeLessThanOrEqual(30 * DAY);
    const rows = await db.select().from(payments).where(eq(payments.purchaseId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'charge', amount: 2399, currency: 'cad', packageId: pkg.id, userId: buyer.id });
    const [promo] = await db.select().from(promoCodes);
    expect(promo.timesRedeemed).toBe(1);
  });

  it('refuses codes that do not apply, and prices that are not on sale', async () => {
    const west = await makePackage('west', { leagueIds: [A.id] });
    await db.insert(promoCodes).values([
      { code: 'WESTONLY', percentOff: 10, packageIds: [west.id] },
      { code: 'GONE', percentOff: 10, expiresAt: later(-1000) },
      { code: 'USED', percentOff: 10, maxRedemptions: 1, timesRedeemed: 1 },
      { code: 'USDOFF', amountOff: 500, currency: 'usd' },
    ]);
    const withCode = (promoCode: string) => startPackageCheckout({ viewer: v, priceId: pass.id, promoCode });
    expect(await withCode('NOPE1')).toEqual({ error: "That code isn't valid." });
    expect(await withCode('westonly')).toEqual({ error: "That code doesn't apply to this package." });
    expect(await withCode('GONE')).toEqual({ error: 'That code has expired.' });
    expect(await withCode('USED')).toEqual({ error: 'That code has been used up.' });
    expect(await withCode('USDOFF')).toEqual({ error: "That code doesn't apply to prices in this currency." });

    await db.update(packagePrices).set({ active: false }).where(eq(packagePrices.id, yearly.id));
    expect(await startPackageCheckout({ viewer: v, priceId: yearly.id })).toEqual({ error: "That price isn't on sale any more." });
    await db.update(packages).set({ status: 'draft' }).where(eq(packages.id, pkg.id));
    expect(await startPackageCheckout({ viewer: v, priceId: monthly.id })).toEqual({ error: "That price isn't on sale any more." });
    expect(await db.$count(purchases)).toBe(0);
  });

  it("keeps a checkout to its buyer, and leaving it removes it", async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: pass.id }));
    const other = viewerOf(await makeUser('other@example.com'));
    expect(await completeDemoCheckout(id, other)).toEqual({ error: 'That checkout was not found.' });
    await abandonCheckout(id, other);
    expect(await purchaseById(id)).not.toBeNull();
    await abandonCheckout(id, v);
    expect(await purchaseById(id)).toBeNull();
  });

  it('cannot be used in production, or once a Stripe key is set', async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: pass.id }));
    const vars = process.env as Record<string, string | undefined>;
    const saved = { NODE_ENV: vars.NODE_ENV, STRIPE_SECRET_KEY: vars.STRIPE_SECRET_KEY, DEMO_DATA: vars.DEMO_DATA };
    try {
      vars.NODE_ENV = 'production';
      delete vars.DEMO_DATA;
      expect(demoPayments()).toBe(false);
      expect(await completeDemoCheckout(id, v)).toEqual({ error: "The demo checkout isn't available here." });
      vars.NODE_ENV = 'production';
      vars.DEMO_DATA = '1';
      vars.STRIPE_SECRET_KEY = 'sk_live_notarealkey';
      expect(demoPayments()).toBe(false);
      vars.NODE_ENV = 'test';
      vars.STRIPE_SECRET_KEY = 'sk_test_notarealkey';
      expect(demoPayments()).toBe(false);
      expect(await completeDemoCheckout(id, v)).toEqual({ error: "The demo checkout isn't available here." });
    } finally {
      for (const [k, val] of Object.entries(saved)) {
        if (val === undefined) delete vars[k];
        else vars[k] = val;
      }
    }
    expect((await purchaseById(id))!.status).toBe('pending');
    expect(await db.$count(payments)).toBe(0);
  });

  it('renews a subscription at the price it was bought at, or ends it when set to stop', async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: yearly.id }));
    await completeDemoCheckout(id, v);
    let p = (await purchaseById(id))!;
    expect(p.status).toBe('active');
    const end = p.currentPeriodEnd!;
    // the price goes up for new buyers; this subscriber keeps theirs
    await db.update(packagePrices).set({ amount: 14999 }).where(eq(packagePrices.id, yearly.id));
    expect(await renewDemoSubscriptions(end.getTime() + 1000)).toBe(1);
    p = (await purchaseById(id))!;
    expect(p.currentPeriodEnd).toEqual(addInterval(end, 'year'));
    expect(p.accessUntil!.getTime()).toBe(p.currentPeriodEnd!.getTime() + RENEWAL_GRACE_MS);
    expect(p.amount).toBe(11999);
    const charges = await db.select({ amount: payments.amount }).from(payments).where(eq(payments.purchaseId, id));
    expect(charges).toEqual([{ amount: 11999 }, { amount: 11999 }]);

    p = (await setRenewal(p, false))!;
    expect(await renewDemoSubscriptions(p.currentPeriodEnd!.getTime() + 1000)).toBe(1);
    p = (await purchaseById(id))!;
    expect(p.status).toBe('canceled');
    expect(p.accessUntil).toEqual(p.currentPeriodEnd);
    expect(await db.$count(payments, eq(payments.purchaseId, id))).toBe(2);
  });

  it('refunds the last payment, and gifts start and end', async () => {
    const id = idFrom(await startPackageCheckout({ viewer: v, priceId: pass.id }));
    await completeDemoCheckout(id, v);
    await refundPurchase((await purchaseById(id))!);
    const p = (await purchaseById(id))!;
    expect(p.status).toBe('refunded');
    expect(p.accessUntil!.getTime()).toBeLessThanOrEqual(Date.now());
    const rows = await db.select({ kind: payments.kind, amount: payments.amount }).from(payments).where(eq(payments.purchaseId, id));
    expect(rows.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([{ kind: 'charge', amount: 2999 }, { kind: 'refund', amount: 2999 }]);
    expect(await coveringEntitlement(buyer.id, A.id, 'live')).toBeNull();

    const gift = await grantComp({ email: ' New.Fan@Example.com', packageId: pkg.id, leagueId: null, until: null, note: 'Volunteer of the year', createdBy: buyer.id });
    expect(gift).toMatchObject({ email: 'new.fan@example.com', label: 'east pass · Complimentary', kind: 'comp', source: 'comp', amount: 0 });
    expect(await coveringEntitlement(gift.userId!, A.id, 'live')).toMatchObject({ purchaseId: gift.id, kind: 'comp' });
    await endNow(gift.id);
    expect(await coveringEntitlement(gift.userId!, A.id, 'live')).toBeNull();
    expect(await purchaseById(gift.id)).toMatchObject({ status: 'expired' });
  });
});
