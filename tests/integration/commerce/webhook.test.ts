// Stripe's side of the store, against a fake Stripe started here (STRIPE_API_BASE points the SDK at
// it): checkout sessions, subscriptions, invoices and refunds, with notices signed the way Stripe
// signs them. Nothing reaches the real Stripe.
/* eslint-disable @typescript-eslint/no-explicit-any */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db';
import { payments, purchases, stripeEvents } from '@/db/schema';
import { coveringEntitlement } from '@/lib/commerce/access';
import { startPackageCheckout } from '@/lib/commerce/checkout';
import { RENEWAL_GRACE_MS } from '@/lib/commerce/pricing';
import { purchaseById, recordPayment } from '@/lib/commerce/purchases';
import { setSecret } from '@/lib/commerce/settings';
import { receiveWebhook, refundPurchase, setRenewal } from '@/lib/commerce/stripe-sync';
import { settleInlineJobs } from '@/lib/jobs';
import { stripe } from '@/lib/stripe';
import '@/server/tasks/commerce';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { DAY, makeLeague, makePackage, makePrice, makePurchase, makeUser, viewerOf } from './fixtures';

type Json = Record<string, any>;

const available = await dbAvailable();
const SECRET = 'whsec_commerce_tests';
const sec = (ms: number) => Math.floor(ms / 1000);
const MONTH_S = 30 * 86_400;

interface Seen { method: string; path: string; params: URLSearchParams; headers: http.IncomingHttpHeaders }

/** Just enough of Stripe's API for the store, kept in memory. */
class FakeStripe {
  sessions = new Map<string, Json>();
  subscriptions = new Map<string, Json>();
  invoices = new Map<string, Json>();
  /** payment intent → its charge */
  charges = new Map<string, { id: string; amount: number }>();
  /** payment intent → the invoice it paid */
  invoiceFor = new Map<string, string>();
  seen: Seen[] = [];
  private n = 0;
  private server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://stripe.test');
      const method = req.method || 'GET';
      const params = new URLSearchParams(method === 'POST' ? raw : url.search);
      this.seen.push({ method, path: url.pathname, params, headers: req.headers });
      const [status, body] = this.route(method, url.pathname, params);
      res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_${++this.n}` });
      res.end(JSON.stringify(body));
    });
  });

  start(): Promise<string> {
    return new Promise(resolve => this.server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(this.server.address() as AddressInfo).port}`)));
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise(resolve => this.server.close(() => resolve()));
  }

  reset() {
    for (const m of [this.sessions, this.subscriptions, this.invoices, this.charges, this.invoiceFor]) m.clear();
    this.seen = [];
  }

  last(): Seen {
    return this.seen[this.seen.length - 1];
  }

  private id(prefix: string) {
    return `${prefix}_${String(++this.n).padStart(10, '0')}`;
  }

  private route(method: string, path: string, q: URLSearchParams): [number, Json] {
    const missing: [number, Json] = [404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such object: ${path}` } }];
    let r: RegExpExecArray | null;
    if (method === 'POST' && path === '/v1/customers') return [200, { id: this.id('cus'), object: 'customer', email: q.get('email') }];
    if (method === 'POST' && (r = /^\/v1\/customers\/([^/]+)$/.exec(path))) return [200, { id: r[1], object: 'customer' }];
    if (method === 'POST' && path === '/v1/products') return [200, { id: this.id('prod'), object: 'product', name: q.get('name') }];
    if (method === 'POST' && (r = /^\/v1\/products\/([^/]+)$/.exec(path))) return [200, { id: r[1], object: 'product' }];
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      const metadata = Object.fromEntries([...q.entries()].flatMap(([k, v]) => {
        const m = /^metadata\[(.+)\]$/.exec(k);
        return m ? [[m[1], v]] : [];
      }));
      const id = this.id('cs_test');
      const s: Json = {
        id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: q.get('mode'), customer: q.get('customer'), metadata,
        currency: q.get('line_items[0][price_data][currency]'), amount_total: Number(q.get('line_items[0][price_data][unit_amount]')),
        subscription: null, invoice: null, payment_intent: null, url: `https://checkout.stripe.test/${id}`,
      };
      this.sessions.set(id, s);
      return [200, s];
    }
    if (method === 'GET' && (r = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path))) {
      const s = this.sessions.get(r[1]);
      return s ? [200, s] : missing;
    }
    if ((r = /^\/v1\/subscriptions\/([^/]+)$/.exec(path))) {
      const sub = this.subscriptions.get(r[1]);
      if (!sub) return missing;
      const now = sec(Date.now());
      if (method === 'POST') {
        if (q.has('cancel_at_period_end')) sub.cancel_at_period_end = q.get('cancel_at_period_end') === 'true';
        if (q.has('cancel_at')) sub.cancel_at = q.get('cancel_at') ? Number(q.get('cancel_at')) : null;
        sub.canceled_at = sub.cancel_at_period_end || sub.cancel_at ? now : null;
      }
      if (method === 'DELETE') Object.assign(sub, { status: 'canceled', cancel_at_period_end: false, canceled_at: now, ended_at: now });
      return [200, sub];
    }
    if (method === 'GET' && (r = /^\/v1\/invoices\/([^/]+)$/.exec(path))) {
      const inv = this.invoices.get(r[1]);
      return inv ? [200, inv] : missing;
    }
    if (method === 'GET' && path === '/v1/invoice_payments') {
      const inv = this.invoiceFor.get(q.get('payment[payment_intent]') || '');
      return [200, { object: 'list', url: path, has_more: false, data: inv ? [{ id: this.id('inpay'), object: 'invoice_payment', invoice: inv }] : [] }];
    }
    if (method === 'POST' && path === '/v1/refunds') {
      const pi = q.get('payment_intent') || '';
      const ch = this.charges.get(pi);
      if (!ch) return missing;
      return [200, { id: this.id('re'), object: 'refund', status: 'succeeded', amount: ch.amount, currency: 'cad', charge: ch.id, payment_intent: pi }];
    }
    return missing;
  }
}

function subscription(id: string, purchaseId: number, start: number, end: number): Json {
  return {
    id, object: 'subscription', status: 'active', customer: 'cus_0000000001', cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null,
    metadata: { app: 'hockeyweb', purchaseId: String(purchaseId) },
    items: { object: 'list', data: [{ id: `si_${id}`, object: 'subscription_item', current_period_start: start, current_period_end: end }] },
  };
}

function invoice(id: string, subId: string, amount: number, paidAt: number, paymentIntent: string): Json {
  return {
    id, object: 'invoice', status: 'paid', amount_paid: amount, currency: 'cad', number: `HW-${id.slice(-4)}`, created: paidAt,
    status_transitions: { paid_at: paidAt },
    parent: { type: 'subscription_details', subscription_details: { subscription: subId } },
    payments: { object: 'list', data: [{ object: 'invoice_payment', payment: { type: 'payment_intent', payment_intent: paymentIntent } }] },
  };
}

let evN = 0;
function event(type: string, object: Json): Json {
  return {
    id: `evt_${String(++evN).padStart(10, '0')}`, object: 'event', type, api_version: '2026-11-18', created: sec(Date.now()), livemode: false,
    pending_webhooks: 1, request: { id: null, idempotency_key: null }, data: { object },
  };
}

/** Stripe sends a notice: signed, received, and its job run. */
async function deliver(ev: Json, secret = SECRET) {
  const payload = JSON.stringify(ev);
  const res = await receiveWebhook(payload, stripe()!.webhooks.generateTestHeaderString({ payload, secret }));
  await settleInlineJobs();
  return res;
}

const money = () => db.select({ ref: payments.stripeRef, kind: payments.kind, amount: payments.amount }).from(payments).orderBy(payments.id);

describe.skipIf(!available)('Stripe', () => {
  const fake = new FakeStripe();
  const vars = process.env as Record<string, string | undefined>;
  const saved = { STRIPE_SECRET_KEY: vars.STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET: vars.STRIPE_WEBHOOK_SECRET, STRIPE_API_BASE: vars.STRIPE_API_BASE };
  let league: Awaited<ReturnType<typeof makeLeague>>;
  let pkg: Awaited<ReturnType<typeof makePackage>>;
  let monthly: Awaited<ReturnType<typeof makePrice>>;
  let pass: typeof monthly;
  let buyer: Awaited<ReturnType<typeof makeUser>>;
  let v: ReturnType<typeof viewerOf>;

  beforeAll(async () => {
    vars.STRIPE_API_BASE = await fake.start();
    vars.STRIPE_SECRET_KEY = 'sk_test_commercefake';
    vars.STRIPE_WEBHOOK_SECRET = SECRET;
  });

  afterAll(async () => {
    for (const [k, val] of Object.entries(saved)) {
      if (val === undefined) delete vars[k];
      else vars[k] = val;
    }
    await fake.stop();
  });

  beforeEach(async () => {
    await truncateAll();
    fake.reset();
    league = await makeLeague('aaa');
    pkg = await makePackage('east', { leagueIds: [league.id] });
    monthly = await makePrice(pkg.id);
    pass = await makePrice(pkg.id, { label: '30 days', kind: 'one_time', interval: null, amount: 2999, accessDays: 30 });
    buyer = await makeUser('buyer@example.com');
    v = viewerOf(buyer);
  });

  it('accepts only notices signed with a webhook secret, on the exact body', async () => {
    const ev = event('customer.created', { id: 'cus_1', object: 'customer' });
    const payload = JSON.stringify(ev);
    const sign = (secret: string) => stripe()!.webhooks.generateTestHeaderString({ payload, secret });
    expect(await receiveWebhook(payload, null)).toEqual({ status: 400, body: { error: 'No signature' } });
    expect(await receiveWebhook(payload, sign('whsec_someone_else'))).toEqual({ status: 400, body: { error: 'Bad signature' } });
    expect(await receiveWebhook(payload.replace('cus_1', 'cus_2'), sign(SECRET))).toEqual({ status: 400, body: { error: 'Bad signature' } });
    expect(await db.$count(stripeEvents)).toBe(0);
    // kinds the store doesn't use are kept as handled
    expect(await receiveWebhook(payload, sign(SECRET))).toEqual({ status: 200, body: { received: true, ignored: true } });
    expect(await db.select({ id: stripeEvents.id }).from(stripeEvents).where(isNotNull(stripeEvents.processedAt))).toEqual([{ id: ev.id }]);

    // the secret saved when the console connected Stripe works too, for its own mode only
    await setSecret('stripe.webhook', { secret: 'whsec_saved_by_connect', mode: 'test' });
    expect((await deliver(event('customer.created', { id: 'cus_3' }), 'whsec_saved_by_connect')).status).toBe(200);
    await setSecret('stripe.webhook', { secret: 'whsec_saved_by_connect', mode: 'live' });
    expect((await deliver(event('customer.created', { id: 'cus_4' }), 'whsec_saved_by_connect')).status).toBe(400);

    // no secret at all: payments aren't set up here
    delete vars.STRIPE_WEBHOOK_SECRET;
    try {
      expect((await receiveWebhook(payload, sign(SECRET))).status).toBe(404);
    } finally {
      vars.STRIPE_WEBHOOK_SECRET = SECRET;
    }
  });

  it('starts a subscription from its checkout once, then follows its renewals, changes and end', async () => {
    const r = await startPackageCheckout({ viewer: v, priceId: monthly.id });
    expect(r).toEqual({ url: expect.stringMatching(/^https:\/\/checkout\.stripe\.test\/cs_test_/) });
    const [p0] = await db.select().from(purchases);
    expect(p0).toMatchObject({ status: 'pending', source: 'stripe', stripeMode: 'test', kind: 'subscription', amount: 1499 });
    expect(p0.stripeCustomerId).toMatch(/^cus_/);
    const created = fake.seen.find(x => x.method === 'POST' && x.path === '/v1/checkout/sessions')!;
    expect(created.headers['idempotency-key']).toBe(`checkout-${p0.id}`);
    expect(Object.fromEntries(created.params)).toMatchObject({
      mode: 'subscription',
      customer: p0.stripeCustomerId,
      'line_items[0][price_data][unit_amount]': '1499',
      'line_items[0][price_data][currency]': 'cad',
      'line_items[0][price_data][recurring][interval]': 'month',
      'metadata[app]': 'hockeyweb',
      'metadata[purchaseId]': String(p0.id),
      'subscription_data[metadata][purchaseId]': String(p0.id),
      allow_promotion_codes: 'true',
    });
    const sessionId = p0.stripeCheckoutId!;
    expect(fake.sessions.has(sessionId)).toBe(true);

    // the buyer pays: Stripe makes the subscription and its first invoice
    const t0 = sec(Date.now());
    const end1 = t0 + MONTH_S;
    fake.subscriptions.set('sub_1', subscription('sub_1', p0.id, t0, end1));
    fake.invoices.set('in_1', invoice('in_1', 'sub_1', 1499, t0, 'pi_in_1'));
    Object.assign(fake.sessions.get(sessionId)!, { status: 'complete', payment_status: 'paid', subscription: 'sub_1', invoice: 'in_1' });
    const completed = event('checkout.session.completed', { id: sessionId, object: 'checkout.session' });
    expect(await deliver(completed)).toEqual({ status: 200, body: { received: true } });
    let p = (await purchaseById(p0.id))!;
    expect(p).toMatchObject({ status: 'active', stripeSubscriptionId: 'sub_1', cancelAtPeriodEnd: false });
    expect(p.currentPeriodEnd!.getTime()).toBe(end1 * 1000);
    expect(p.accessUntil!.getTime()).toBe(end1 * 1000 + RENEWAL_GRACE_MS);
    expect(await money()).toEqual([{ ref: 'in_1', kind: 'charge', amount: 1499 }]);
    expect(await coveringEntitlement(buyer.id, league.id, 'live')).toMatchObject({ purchaseId: p0.id });

    // Stripe sends a notice again when it isn't sure it arrived: handled once
    expect(await deliver(completed)).toEqual({ status: 200, body: { received: true, duplicate: true } });
    expect(await money()).toHaveLength(1);

    // a month later it renews (the same invoice may come in more than one notice)
    const end2 = end1 + MONTH_S;
    Object.assign(fake.subscriptions.get('sub_1')!, subscription('sub_1', p0.id, end1, end2));
    fake.invoices.set('in_2', invoice('in_2', 'sub_1', 1499, end1, 'pi_in_2'));
    await deliver(event('invoice.paid', fake.invoices.get('in_2')!));
    await deliver(event('invoice.paid', fake.invoices.get('in_2')!));
    p = (await purchaseById(p0.id))!;
    expect(p.currentPeriodEnd!.getTime()).toBe(end2 * 1000);
    expect(await money()).toEqual([{ ref: 'in_1', kind: 'charge', amount: 1499 }, { ref: 'in_2', kind: 'charge', amount: 1499 }]);
    const [renewal] = await db.select().from(payments).where(eq(payments.stripeRef, 'in_2'));
    expect(renewal.occurredAt.getTime()).toBe(end1 * 1000);

    // the buyer stops the renewal from their purchases page, then turns it back on in Stripe's portal
    p = (await setRenewal(p, false))!;
    expect(fake.last()).toMatchObject({ method: 'POST', path: '/v1/subscriptions/sub_1' });
    expect(fake.last().params.get('cancel_at_period_end')).toBe('true');
    expect(p).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(p.accessUntil!.getTime()).toBe(end2 * 1000);
    fake.subscriptions.get('sub_1')!.cancel_at_period_end = false;
    await deliver(event('customer.subscription.updated', { id: 'sub_1', object: 'subscription' }));
    p = (await purchaseById(p0.id))!;
    expect(p).toMatchObject({ cancelAtPeriodEnd: false, canceledAt: null });
    expect(p.accessUntil!.getTime()).toBe(end2 * 1000 + RENEWAL_GRACE_MS);

    // a renewal fails: Stripe tries again, and the buyer keeps a day's grace meanwhile
    fake.subscriptions.get('sub_1')!.status = 'past_due';
    await deliver(event('customer.subscription.updated', { id: 'sub_1', object: 'subscription' }));
    p = (await purchaseById(p0.id))!;
    expect(p.status).toBe('past_due');
    expect(p.accessUntil!.getTime()).toBe(end1 * 1000 + RENEWAL_GRACE_MS);

    // Stripe gives up: the subscription ends
    const endedAt = sec(Date.now());
    Object.assign(fake.subscriptions.get('sub_1')!, { status: 'canceled', canceled_at: endedAt, ended_at: endedAt });
    await deliver(event('customer.subscription.deleted', fake.subscriptions.get('sub_1')!));
    p = (await purchaseById(p0.id))!;
    expect(p).toMatchObject({ status: 'canceled', cancelAtPeriodEnd: false });
    expect(p.accessUntil!.getTime()).toBe(endedAt * 1000);
    expect(await coveringEntitlement(buyer.id, league.id, 'live')).toBeNull();

    // a late copy of the checkout notice doesn't bring it back
    await deliver(event('checkout.session.completed', { id: sessionId, object: 'checkout.session' }));
    expect(await purchaseById(p0.id)).toMatchObject({ status: 'canceled' });
    expect(await money()).toHaveLength(2);
  });

  it('starts a pass when its payment goes through, and ends it when the money is given back', async () => {
    expect(await startPackageCheckout({ viewer: v, priceId: pass.id })).toHaveProperty('url');
    const [p0] = await db.select().from(purchases);
    const created = fake.seen.find(x => x.path === '/v1/checkout/sessions')!;
    expect(created.params.get('mode')).toBe('payment');
    expect(created.params.get('payment_intent_data[metadata][purchaseId]')).toBe(String(p0.id));
    expect(created.params.has('line_items[0][price_data][recurring][interval]')).toBe(false);

    Object.assign(fake.sessions.get(p0.stripeCheckoutId!)!, { status: 'complete', payment_status: 'paid', payment_intent: 'pi_pass' });
    const before = Date.now();
    await deliver(event('checkout.session.completed', { id: p0.stripeCheckoutId, object: 'checkout.session' }));
    let p = (await purchaseById(p0.id))!;
    expect(p).toMatchObject({ status: 'active', stripePaymentIntentId: 'pi_pass', amount: 2999 });
    expect(p.accessUntil!.getTime()).toBeGreaterThanOrEqual(before + 30 * DAY);
    expect(p.accessUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 30 * DAY);
    expect(await money()).toEqual([{ ref: 'pi_pass', kind: 'charge', amount: 2999 }]);

    // part of it given back in Stripe's Dashboard, then the rest: one refund line with the total
    const charge = (refunded: number) => ({ id: 'ch_pass', object: 'charge', payment_intent: 'pi_pass', amount: 2999, amount_refunded: refunded, refunded: refunded === 2999, currency: 'cad' });
    await deliver(event('charge.refunded', charge(1000)));
    expect(await purchaseById(p0.id)).toMatchObject({ status: 'active' });
    expect(await money()).toEqual([{ ref: 'pi_pass', kind: 'charge', amount: 2999 }, { ref: 'refund:ch_pass', kind: 'refund', amount: 1000 }]);
    await deliver(event('charge.refunded', charge(2999)));
    p = (await purchaseById(p0.id))!;
    expect(p.status).toBe('refunded');
    expect(p.accessUntil!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await money()).toEqual([{ ref: 'pi_pass', kind: 'charge', amount: 2999 }, { ref: 'refund:ch_pass', kind: 'refund', amount: 2999 }]);

    // a late copy of the checkout notice doesn't start it again
    await deliver(event('checkout.session.completed', { id: p0.stripeCheckoutId, object: 'checkout.session' }));
    expect(await purchaseById(p0.id)).toMatchObject({ status: 'refunded' });
    expect(await money()).toHaveLength(2);
  });

  it('drops checkouts that expired, and marks ones whose bank payment failed', async () => {
    await startPackageCheckout({ viewer: v, priceId: pass.id });
    const [p0] = await db.select().from(purchases);
    await deliver(event('checkout.session.expired', { id: 'cs_test_someone_elses', object: 'checkout.session', metadata: {} }));
    expect(await db.$count(purchases)).toBe(1);
    await deliver(event('checkout.session.expired', { ...fake.sessions.get(p0.stripeCheckoutId!)!, status: 'expired' }));
    expect(await db.$count(purchases)).toBe(0);

    await startPackageCheckout({ viewer: v, priceId: pass.id });
    const [p1] = await db.select().from(purchases);
    await deliver(event('checkout.session.async_payment_failed', { ...fake.sessions.get(p1.stripeCheckoutId!)!, status: 'complete' }));
    expect(await purchaseById(p1.id)).toMatchObject({ status: 'failed' });
    expect(await db.$count(payments)).toBe(0);
  });

  it('keeps a notice it could not handle, with the error, and handles it when Stripe tries again', async () => {
    await startPackageCheckout({ viewer: v, priceId: pass.id });
    const [p0] = await db.select().from(purchases);
    const id = p0.stripeCheckoutId!;
    const session = Object.assign(fake.sessions.get(id)!, { status: 'complete', payment_status: 'paid', payment_intent: 'pi_retry' });
    fake.sessions.delete(id); // Stripe can't find it for now
    const ev = event('checkout.session.completed', { id, object: 'checkout.session' });
    expect(await deliver(ev)).toEqual({ status: 200, body: { received: true } });
    const [failed] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, ev.id));
    expect(failed.processedAt).toBeNull();
    expect(failed.error).toMatch(/No such object/);
    expect(await purchaseById(p0.id)).toMatchObject({ status: 'pending' });

    fake.sessions.set(id, session);
    expect(await deliver(ev)).toEqual({ status: 200, body: { received: true } });
    expect(await purchaseById(p0.id)).toMatchObject({ status: 'active', stripePaymentIntentId: 'pi_retry' });
    const [done] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, ev.id));
    expect(done.error).toBeNull();
    expect(done.processedAt).not.toBeNull();
  });

  it('refunds from the console at Stripe, recorded once whichever side records it first', async () => {
    // a pass
    const p1 = await makePurchase({
      userId: buyer.id, email: buyer.email, kind: 'one_time', packageId: pkg.id, priceId: pass.id, label: 'east pass · 30 days', amount: 2999,
      stripePaymentIntentId: 'pi_one', stripeMode: 'test', accessUntil: new Date(Date.now() + 20 * DAY),
    });
    await recordPayment({ purchase: p1, kind: 'charge', amount: 2999, currency: 'cad', stripeRef: 'pi_one' });
    fake.charges.set('pi_one', { id: 'ch_one', amount: 2999 });
    await refundPurchase(p1);
    const call = fake.seen.find(x => x.method === 'POST' && x.path === '/v1/refunds')!;
    expect(call.params.get('payment_intent')).toBe('pi_one');
    expect(call.params.get('metadata[purchaseId]')).toBe(String(p1.id));
    expect(call.headers['idempotency-key']).toBe(`refund-${p1.id}-pi_one`);
    expect(await purchaseById(p1.id)).toMatchObject({ status: 'refunded' });
    await deliver(event('charge.refunded', { id: 'ch_one', object: 'charge', payment_intent: 'pi_one', amount: 2999, amount_refunded: 2999, refunded: true, currency: 'cad' }));
    const refunds = () => db.select({ ref: payments.stripeRef, amount: payments.amount }).from(payments).where(eq(payments.kind, 'refund')).orderBy(payments.id);
    expect(await refunds()).toEqual([{ ref: 'refund:ch_one', amount: 2999 }]);

    // a subscription: its last invoice is refunded, and it ends now
    const t0 = sec(Date.now());
    const p2 = await makePurchase({
      userId: buyer.id, email: buyer.email, packageId: pkg.id, priceId: monthly.id, label: 'east pass · Monthly', amount: 1499,
      stripeSubscriptionId: 'sub_r', stripeMode: 'test', currentPeriodEnd: new Date((t0 + MONTH_S) * 1000), accessUntil: new Date((t0 + MONTH_S) * 1000 + RENEWAL_GRACE_MS),
    });
    await recordPayment({ purchase: p2, kind: 'charge', amount: 1499, currency: 'cad', stripeRef: 'in_r' });
    fake.subscriptions.set('sub_r', subscription('sub_r', p2.id, t0, t0 + MONTH_S));
    fake.invoices.set('in_r', invoice('in_r', 'sub_r', 1499, t0, 'pi_r'));
    fake.charges.set('pi_r', { id: 'ch_r', amount: 1499 });
    fake.invoiceFor.set('pi_r', 'in_r');
    await refundPurchase(p2);
    expect(fake.seen.some(x => x.method === 'DELETE' && x.path === '/v1/subscriptions/sub_r')).toBe(true);
    const ended = (await purchaseById(p2.id))!;
    expect(ended.status).toBe('refunded');
    expect(ended.accessUntil!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await refunds()).toEqual([{ ref: 'refund:ch_one', amount: 2999 }, { ref: 'refund:ch_r', amount: 1499 }]);

    // Stripe's notice finds the subscription through the invoice the payment paid
    await deliver(event('charge.refunded', { id: 'ch_r', object: 'charge', payment_intent: 'pi_r', amount: 1499, amount_refunded: 1499, refunded: true, currency: 'cad' }));
    expect(fake.seen.some(x => x.path === '/v1/invoice_payments' && x.params.get('payment[payment_intent]') === 'pi_r')).toBe(true);
    expect(await refunds()).toHaveLength(2);
    // and the subscription's end, when Stripe reports it, leaves it refunded
    await deliver(event('customer.subscription.deleted', fake.subscriptions.get('sub_r')!));
    expect(await purchaseById(p2.id)).toMatchObject({ status: 'refunded' });
  });
});
