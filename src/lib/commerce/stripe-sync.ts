// Stripe's side of purchases. The site never sees a card: buyers pay on Stripe's checkout page,
// then Stripe tells the site (a webhook) when a payment goes through, a subscription renews,
// changes or ends, or a payment is refunded. The success page also asks Stripe directly, so a
// purchase starts at once even before the notice arrives, and a job every ten minutes catches
// anything a missed notice left behind. Every update here is safe to repeat.
import 'server-only';
import type Stripe from 'stripe';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { db } from '@/db';
import { packagePrices, packages, payments, purchases, stripeEvents, users } from '@/db/schema';
import { env } from '@/lib/env';
import { enqueue } from '@/lib/jobs';
import { demoPayments, stripe, stripeMode } from '@/lib/stripe';
import { addInterval, oneTimeAccessEnd, RENEWAL_GRACE_MS } from './pricing';
import { countPromoUse, purchaseById, recordPayment, sendPurchaseEmail, type PurchaseRow } from './purchases';
import { getGeneralSettings, getSecret, platformName, setSecret } from './settings';

export class PaymentError extends Error {}

/** The notices the webhook asks Stripe for. */
export const STRIPE_EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.paid', 'invoice.payment_failed', 'charge.refunded',
] as const;

const ACTIVE = ['active', 'trialing'];

export function client(): Stripe {
  const s = stripe();
  if (!s) throw new PaymentError('Stripe is not set up (STRIPE_SECRET_KEY).');
  return s;
}

/** Why the secret key can't work, or null. */
export function keyProblem(): string | null {
  const k = env.stripeSecretKey;
  if (!k) return null;
  if (/^pk_/.test(k)) return 'STRIPE_SECRET_KEY holds the publishable key (pk_…). Use the secret key (sk_…) or a restricted key (rk_…).';
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(k)) return "STRIPE_SECRET_KEY doesn't look like a Stripe secret key (sk_live_… or sk_test_…).";
  return null;
}

/** Packages can be bought: Stripe works, or the demo checkout is allowed. */
export function storeOpen(): boolean {
  return (!!env.stripeSecretKey && !keyProblem()) || demoPayments();
}

const idOf = (x: string | { id: string } | null | undefined): string | null => (typeof x === 'string' ? x : x?.id ?? null);
const isMissing = (err: unknown) => (err as { code?: string } | null)?.code === 'resource_missing';
const ms = (sec: number | null | undefined) => (sec ? sec * 1000 : null);

// ---------------------------------------------------------------------------------------------
// Customers and products (one of each per mode: test objects don't exist in live mode)

/** The person's customer at Stripe, kept up to date with their email (receipts go there). */
export async function customerFor(userId: number): Promise<string> {
  const s = client();
  const mode = stripeMode();
  const [u] = await db.select({ id: users.id, email: users.email, name: users.name, cus: users.stripeCustomerId, mode: users.stripeMode })
    .from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw new PaymentError('No such account');
  const fields = { email: u.email, ...(u.name ? { name: u.name } : {}), metadata: { userId: String(u.id) } };
  if (u.cus && u.mode === mode) {
    try {
      await s.customers.update(u.cus, fields);
      return u.cus;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  const c = await s.customers.create(fields, { idempotencyKey: `customer-${u.id}-${mode}-${u.cus || 'new'}` });
  await db.update(users).set({ stripeCustomerId: c.id, stripeMode: mode }).where(eq(users.id, u.id));
  return c.id;
}

/** The package's product at Stripe (made the first time it sells in this mode). */
export async function productFor(packageId: number): Promise<string> {
  const s = client();
  const mode = stripeMode();
  const [p] = await db.select().from(packages).where(eq(packages.id, packageId)).limit(1);
  if (!p) throw new PaymentError('No such package');
  const fields = { name: p.name.slice(0, 250), description: (p.tagline || p.description || p.name).slice(0, 500), metadata: { packageId: String(p.id) } };
  if (p.stripeProductId && p.stripeMode === mode) {
    try {
      await s.products.update(p.stripeProductId, fields);
      return p.stripeProductId;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  const prod = await s.products.create(fields);
  await db.update(packages).set({ stripeProductId: prod.id, stripeMode: mode }).where(eq(packages.id, p.id));
  return prod.id;
}

// ---------------------------------------------------------------------------------------------
// Subscriptions

type PurchaseFields = Partial<typeof purchases.$inferInsert>;

/** A subscription purchase as Stripe's subscription says. */
export function subscriptionFields(sub: Stripe.Subscription, now = Date.now()): PurchaseFields {
  const items = sub.items?.data ?? [];
  const periodEnd = ms(Math.max(0, ...items.map(i => i.current_period_end || 0))) || null;
  const periodStart = ms(Math.max(0, ...items.map(i => i.current_period_start || 0))) || null;
  const cancelAt = ms(sub.cancel_at);
  const base: PurchaseFields = {
    stripeSubscriptionId: sub.id,
    stripeCustomerId: idOf(sub.customer as string | { id: string } | null),
    currentPeriodEnd: periodEnd ? new Date(periodEnd) : null,
    updatedAt: new Date(now),
  };
  switch (sub.status) {
    case 'active':
    case 'trialing': {
      const stopping = !!sub.cancel_at_period_end || !!cancelAt;
      const stopAt = cancelAt && periodEnd ? Math.min(cancelAt, periodEnd) : cancelAt ?? periodEnd;
      return {
        ...base, status: sub.status, cancelAtPeriodEnd: stopping, canceledAt: stopping ? new Date(ms(sub.canceled_at) ?? now) : null,
        // renewing: it plays a day past the period while the renewal arrives; stopping: until it stops
        accessUntil: stopping ? (stopAt ? new Date(stopAt) : null) : periodEnd ? new Date(periodEnd + RENEWAL_GRACE_MS) : null,
      };
    }
    case 'past_due':
      // the renewal failed and Stripe is trying again: a day's grace from the start of the unpaid period
      return { ...base, status: 'past_due', cancelAtPeriodEnd: !!sub.cancel_at_period_end, accessUntil: new Date((periodStart ?? periodEnd ?? now) + RENEWAL_GRACE_MS) };
    case 'incomplete':
      return { ...base, status: 'pending' };
    case 'incomplete_expired':
      return { ...base, status: 'failed', accessUntil: new Date(now) };
    default: {
      // canceled, unpaid, paused: it has ended
      const ended = Math.min(ms(sub.ended_at) ?? now, now);
      return { ...base, status: 'canceled', cancelAtPeriodEnd: false, canceledAt: new Date(ms(sub.canceled_at) ?? ended), accessUntil: new Date(ended) };
    }
  }
}

/** Purchase statuses a late or repeated notice must not undo. */
const FINAL = ['refunded'];

async function update(p: PurchaseRow, fields: PurchaseFields): Promise<PurchaseRow> {
  if (FINAL.includes(p.status) && fields.status && fields.status !== p.status) delete fields.status;
  const [row] = await db.update(purchases).set(fields).where(eq(purchases.id, p.id)).returning();
  const started = p.status === 'pending' && row && ACTIVE.includes(row.status);
  if (started) {
    // a registration fee: the sign-up goes to the league (src/lib/registration)
    if (row.kind === 'registration') await (await import('@/lib/registration/payments')).registrationPaid(row.id).catch(err => console.error('[store] registration:', (err as Error).message));
    await countPromoUse(row.promoCode);
    await sendPurchaseEmail(row.id).catch(err => console.error('[store] receipt:', (err as Error).message));
  }
  return row ?? p;
}

/** Bring a subscription purchase up to date with Stripe. */
export async function syncSubscription(subOrId: Stripe.Subscription | string): Promise<PurchaseRow | null> {
  const sub = typeof subOrId === 'string' ? await client().subscriptions.retrieve(subOrId) : subOrId;
  if (!sub?.id) return null;
  let [p] = await db.select().from(purchases).where(eq(purchases.stripeSubscriptionId, sub.id)).orderBy(desc(purchases.id)).limit(1);
  if (!p) {
    // the checkout isn't recorded yet: the subscription carries the purchase's id
    const pid = Number(sub.metadata?.purchaseId);
    const byId = pid ? await purchaseById(pid) : null;
    if (!byId || (byId.stripeSubscriptionId && byId.stripeSubscriptionId !== sub.id)) return null;
    p = byId;
  }
  return update(p, subscriptionFields(sub));
}

// ---------------------------------------------------------------------------------------------
// Checkout sessions

/** A purchase for a finished checkout whose pending row is gone (cleaned up before the payment came). */
async function purchaseFromMetadata(s: Stripe.Checkout.Session): Promise<PurchaseRow | null> {
  const m = s.metadata || {};
  const userId = Number(m.userId) || Number(s.client_reference_id) || null;
  const [u] = userId ? await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, userId)).limit(1) : [];
  const email = u?.email || s.customer_details?.email || s.customer_email;
  if (!email || !m.kind) return null;
  const [row] = await db.insert(purchases).values({
    userId: u?.id ?? null, email: email.toLowerCase(), kind: m.kind, status: 'pending', source: 'stripe',
    packageId: Number(m.packageId) || null, priceId: Number(m.priceId) || null,
    leagueId: Number(m.leagueId) || null, gameId: Number(m.gameId) || null,
    label: m.label || 'Purchase', amount: s.amount_total ?? 0, currency: (s.currency || 'cad').toLowerCase(),
    stripeCheckoutId: s.id, stripeMode: stripeMode(), promoCode: m.promoCode || null,
  }).onConflictDoNothing({ target: purchases.stripeCheckoutId }).returning();
  if (row) return row;
  const [existing] = await db.select().from(purchases).where(eq(purchases.stripeCheckoutId, s.id)).limit(1);
  return existing ?? null;
}

/**
 * A finished checkout becomes the buyer's purchase, once. Asked by the success page and by
 * Stripe's notices; whichever comes first does the work.
 */
export async function applyCheckoutSession(idOrSession: string | Stripe.Checkout.Session, opts: { failed?: boolean } = {}): Promise<PurchaseRow | null> {
  const s = typeof idOrSession === 'string'
    ? (/^cs_[A-Za-z0-9_]{6,250}$/.test(idOrSession) ? await client().checkout.sessions.retrieve(idOrSession) : null)
    : idOrSession;
  if (!s || s.metadata?.app !== 'hockeyweb') return null; // not ours (the account may sell other things)
  if (s.metadata?.kind === 'league_plan') return null; // a league's plan: src/lib/billing/stripe.ts
  let [p]: (PurchaseRow | null)[] = await db.select().from(purchases).where(eq(purchases.stripeCheckoutId, s.id)).limit(1);
  if (!p) {
    const pid = Number(s.metadata?.purchaseId);
    const byId = pid ? await purchaseById(pid) : null;
    p = byId && (!byId.stripeCheckoutId || byId.stripeCheckoutId === s.id) ? byId : await purchaseFromMetadata(s);
    if (!p) return null;
  }
  const customer = idOf(s.customer as string | { id: string } | null);
  if (opts.failed) return update(p, { status: p.status === 'pending' ? 'failed' : p.status, stripeCheckoutId: s.id, updatedAt: new Date() });
  if (s.status !== 'complete') return p;

  if (s.mode === 'subscription') {
    const subId = idOf(s.subscription as string | { id: string } | null);
    if (!subId) return p;
    const sub = typeof s.subscription === 'object' && s.subscription?.items ? s.subscription : await client().subscriptions.retrieve(subId);
    const row = await update(p, { ...subscriptionFields(sub), stripeCheckoutId: s.id, ...(customer ? { stripeCustomerId: customer } : {}) });
    // the first invoice (nothing to record for a free trial)
    const invId = idOf(s.invoice as string | { id: string } | null);
    if (invId) {
      try {
        await applyInvoice(await client().invoices.retrieve(invId));
      } catch (err) {
        console.error('[store] first invoice:', (err as Error).message);
      }
    }
    return row;
  }

  const paid = s.payment_status === 'paid' || s.payment_status === 'no_payment_required';
  if (!paid) return update(p, { stripeCheckoutId: s.id, updatedAt: new Date() });
  if (p.status !== 'pending') return p; // already started (or refunded since): nothing to move forward
  const pi = idOf(s.payment_intent as string | { id: string } | null);
  const now = new Date();
  let accessUntil: Date | null = null;
  if (p.kind === 'one_time' && p.priceId) {
    const [price] = await db.select().from(packagePrices).where(eq(packagePrices.id, p.priceId)).limit(1);
    if (price) accessUntil = oneTimeAccessEnd(price, now, (await getGeneralSettings()).timezone);
  }
  const amount = s.amount_total ?? p.amount;
  if (amount > 0) {
    await recordPayment({ purchase: p, kind: 'charge', amount, currency: s.currency || p.currency, stripeRef: pi || s.id });
  }
  return update(p, {
    status: 'active', startsAt: now, accessUntil, amount, stripeCheckoutId: s.id, stripePaymentIntentId: pi,
    ...(customer ? { stripeCustomerId: customer } : {}), updatedAt: now,
  });
}

/** An abandoned checkout: its waiting purchase goes. */
export async function expireCheckout(s: Stripe.Checkout.Session): Promise<void> {
  await db.delete(purchases).where(and(eq(purchases.stripeCheckoutId, s.id), eq(purchases.status, 'pending')));
}

// ---------------------------------------------------------------------------------------------
// Invoices and refunds

/** A subscription's invoice: its payment is recorded, and the subscription read again. */
export async function applyInvoice(inv: Stripe.Invoice, opts: { failed?: boolean } = {}): Promise<PurchaseRow | null> {
  const subId = idOf(inv.parent?.subscription_details?.subscription as string | { id: string } | null | undefined);
  if (!subId) return null;
  const [p] = await db.select().from(purchases).where(eq(purchases.stripeSubscriptionId, subId)).orderBy(desc(purchases.id)).limit(1);
  if (!p) return syncSubscription(subId); // the checkout may not be recorded yet
  if (!opts.failed && inv.amount_paid > 0 && inv.id) {
    await recordPayment({
      purchase: p, kind: 'charge', amount: inv.amount_paid, currency: inv.currency, stripeRef: inv.id,
      occurredAt: new Date(ms(inv.status_transitions?.paid_at) ?? ms(inv.created) ?? Date.now()),
      description: `${p.label}${inv.number ? ` · invoice ${inv.number}` : ''}`,
    });
  }
  return syncSubscription(subId);
}

/** The purchase a payment intent paid for: a one-time purchase, or a subscription's invoice. */
async function purchaseForPaymentIntent(pi: string): Promise<PurchaseRow | null> {
  const [p] = await db.select().from(purchases).where(eq(purchases.stripePaymentIntentId, pi)).limit(1);
  if (p) return p;
  try {
    const list = await client().invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: pi }, limit: 1 });
    const invId = idOf(list.data[0]?.invoice as string | { id: string } | null | undefined);
    if (!invId) return null;
    const inv = await client().invoices.retrieve(invId);
    const subId = idOf(inv.parent?.subscription_details?.subscription as string | { id: string } | null | undefined);
    if (!subId) return null;
    const [s] = await db.select().from(purchases).where(eq(purchases.stripeSubscriptionId, subId)).orderBy(desc(purchases.id)).limit(1);
    return s ?? null;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** Money given back: recorded (the charge's refunded total), and a fully refunded pass ends. */
export async function applyRefund(ch: Stripe.Charge): Promise<PurchaseRow | null> {
  const pi = idOf(ch.payment_intent as string | { id: string } | null);
  if (!pi || !ch.amount_refunded) return null;
  const p = await purchaseForPaymentIntent(pi);
  if (!p) return null;
  await recordPayment({ purchase: p, kind: 'refund', amount: ch.amount_refunded, currency: ch.currency, stripeRef: `refund:${ch.id}`, description: `Refund · ${p.label}` });
  if (ch.refunded && p.kind !== 'subscription' && p.status !== 'refunded') {
    const now = new Date();
    const [row] = await db.update(purchases).set({ status: 'refunded', accessUntil: now, updatedAt: now }).where(eq(purchases.id, p.id)).returning();
    return row ?? p;
  }
  return p;
}

// ---------------------------------------------------------------------------------------------
// Notices (the webhook)

/** Handle one verified notice. Unknown kinds are ignored. */
export async function handleStripeEvent(ev: Stripe.Event): Promise<void> {
  // league plans (what leagues pay the platform) share the webhook: src/lib/billing/stripe.ts
  const plans = await import('@/lib/billing/stripe');
  switch (ev.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      // asked again rather than trusted as sent: the latest state, the subscription included
      if (plans.isLeaguePlan(ev.data.object.metadata)) await plans.applyLeagueCheckout(ev.data.object.id);
      else await applyCheckoutSession(ev.data.object.id);
      return;
    case 'checkout.session.async_payment_failed':
      if (!plans.isLeaguePlan(ev.data.object.metadata)) await applyCheckoutSession(ev.data.object, { failed: true });
      return;
    case 'checkout.session.expired':
      if (ev.data.object.metadata?.app === 'hockeyweb' && !plans.isLeaguePlan(ev.data.object.metadata)) await expireCheckout(ev.data.object);
      return;
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = ev.data.object;
      if (plans.isLeaguePlan(sub.metadata) || await plans.isLeagueSubscription(sub.id)) {
        await plans.syncLeagueSubscription(ev.type === 'customer.subscription.deleted' ? sub : sub.id);
        return;
      }
      await syncSubscription(ev.type === 'customer.subscription.deleted' ? sub : sub.id);
      return;
    }
    case 'invoice.paid':
      if (!(await plans.applyLeagueInvoice(ev.data.object))) await applyInvoice(ev.data.object);
      return;
    case 'invoice.payment_failed':
      if (!(await plans.applyLeagueInvoice(ev.data.object, { failed: true }))) await applyInvoice(ev.data.object, { failed: true });
      return;
    case 'charge.refunded':
      if (!(await applyRefund(ev.data.object))) await plans.applyLeagueRefund(ev.data.object);
      return;
    default:
  }
}

/** The signing secrets a notice may be signed with: the environment's, and the one Connect saved. */
async function webhookSecrets(): Promise<string[]> {
  const stored = await getSecret<{ secret?: string; mode?: string }>('stripe.webhook');
  return [env.stripeWebhookSecret, stored?.mode === stripeMode() ? stored?.secret : null].filter((x): x is string => !!x);
}

/**
 * A notice from Stripe: checked against its signature (on the raw body), stored so each is
 * handled once, then handled by a job so Stripe gets its answer at once.
 */
export async function receiveWebhook(raw: string, signature: string | null): Promise<{ status: number; body: Record<string, unknown> }> {
  const s = stripe();
  const secrets = await webhookSecrets();
  if (!s || !secrets.length) return { status: 404, body: { error: 'Payments are not set up' } };
  if (!signature) return { status: 400, body: { error: 'No signature' } };
  let ev: Stripe.Event | null = null;
  for (const secret of secrets) {
    try {
      ev = s.webhooks.constructEvent(raw, signature, secret);
      break;
    } catch {
      /* the next secret */
    }
  }
  if (!ev) return { status: 400, body: { error: 'Bad signature' } };
  const [fresh] = await db.insert(stripeEvents).values({ id: ev.id, type: ev.type }).onConflictDoNothing().returning({ id: stripeEvents.id });
  if (!fresh) {
    const [seen] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, ev.id)).limit(1);
    if (seen?.processedAt) return { status: 200, body: { received: true, duplicate: true } };
  }
  if (!(STRIPE_EVENTS as readonly string[]).includes(ev.type)) {
    await db.update(stripeEvents).set({ processedAt: new Date() }).where(eq(stripeEvents.id, ev.id));
    return { status: 200, body: { received: true, ignored: true } };
  }
  await enqueue('stripe.event', { event: ev }, { singletonKey: ev.id });
  return { status: 200, body: { received: true } };
}

/** The job behind the webhook. */
export async function processStoredEvent(ev: Stripe.Event): Promise<void> {
  try {
    await handleStripeEvent(ev);
    await db.update(stripeEvents).set({ processedAt: new Date(), error: null }).where(eq(stripeEvents.id, ev.id));
  } catch (err) {
    await db.update(stripeEvents).set({ error: String((err as Error).message || err).slice(0, 500) }).where(eq(stripeEvents.id, ev.id));
    throw err; // retried
  }
}

// ---------------------------------------------------------------------------------------------
// Buyers and the office managing purchases

/** A subscription stops at the end of the period paid for, or keeps renewing after all. */
export async function setRenewal(p: PurchaseRow, renew: boolean): Promise<PurchaseRow | null> {
  if (p.kind !== 'subscription') throw new PaymentError("This purchase doesn't renew.");
  if (p.source === 'demo') {
    const end = p.currentPeriodEnd?.getTime() ?? Date.now();
    const [row] = await db.update(purchases).set({
      cancelAtPeriodEnd: !renew, canceledAt: renew ? null : new Date(),
      accessUntil: new Date(renew ? end + RENEWAL_GRACE_MS : end), updatedAt: new Date(),
    }).where(eq(purchases.id, p.id)).returning();
    return row ?? null;
  }
  if (!p.stripeSubscriptionId) throw new PaymentError("This purchase isn't a Stripe subscription.");
  const s = client();
  const sub = await s.subscriptions.retrieve(p.stripeSubscriptionId);
  const params: Stripe.SubscriptionUpdateParams = renew && sub.cancel_at && !sub.cancel_at_period_end
    ? { cancel_at: '' }
    : { cancel_at_period_end: !renew };
  return syncSubscription(await s.subscriptions.update(sub.id, params));
}

/** A subscription ends now (the period already paid for isn't refunded). */
export async function cancelNow(p: PurchaseRow): Promise<void> {
  if (p.kind === 'subscription' && p.source === 'stripe' && p.stripeSubscriptionId) {
    try {
      await syncSubscription(await client().subscriptions.cancel(p.stripeSubscriptionId));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  const cur = await purchaseById(p.id);
  if (cur && ['active', 'trialing', 'past_due', 'pending', 'canceled'].includes(cur.status)) {
    const now = new Date();
    await db.update(purchases).set({
      status: cur.kind === 'subscription' ? 'canceled' : 'expired', accessUntil: now, cancelAtPeriodEnd: false, canceledAt: now, updatedAt: now,
    }).where(eq(purchases.id, p.id));
  }
}

/**
 * Give the money back: a one-time purchase is refunded and ends; a subscription's last payment is
 * refunded and the subscription ends now.
 */
export async function refundPurchase(p: PurchaseRow): Promise<void> {
  const now = new Date();
  if (p.source === 'stripe') {
    const s = client();
    let pi = p.stripePaymentIntentId;
    if (p.kind === 'subscription') {
      const [last] = await db.select().from(payments)
        .where(and(eq(payments.purchaseId, p.id), eq(payments.kind, 'charge'))).orderBy(desc(payments.occurredAt)).limit(1);
      if (last?.stripeRef?.startsWith('in_')) {
        const inv = await s.invoices.retrieve(last.stripeRef, { expand: ['payments'] });
        pi = idOf(inv.payments?.data?.[0]?.payment?.payment_intent as string | { id: string } | null | undefined);
      }
    }
    if (pi) {
      try {
        const r = await s.refunds.create({ payment_intent: pi, metadata: { purchaseId: String(p.id) } }, { idempotencyKey: `refund-${p.id}-${pi}` });
        const chargeId = idOf(r.charge as string | { id: string } | null);
        if (chargeId) await recordPayment({ purchase: p, kind: 'refund', amount: r.amount, currency: r.currency, stripeRef: `refund:${chargeId}`, description: `Refund · ${p.label}` });
      } catch (err) {
        if ((err as { code?: string }).code !== 'charge_already_refunded') throw err;
      }
    } else if (p.amount > 0) {
      throw new PaymentError("This purchase's payment can't be found at Stripe: refund it in Stripe's Dashboard.");
    }
    if (p.kind === 'subscription') await cancelNow(p);
  } else if (p.source === 'demo') {
    const [last] = await db.select({ paid: payments.amount }).from(payments)
      .where(and(eq(payments.purchaseId, p.id), eq(payments.kind, 'charge'))).orderBy(desc(payments.occurredAt)).limit(1);
    if (last?.paid) await recordPayment({ purchase: p, kind: 'refund', amount: last.paid, currency: p.currency, description: `Refund · ${p.label}` });
  }
  await db.update(purchases).set({ status: 'refunded', accessUntil: now, cancelAtPeriodEnd: false, canceledAt: now, updatedAt: now }).where(eq(purchases.id, p.id));
}

/** Before an account is deleted: its subscriptions stop, so it isn't charged again. */
export async function endSubscriptions(userId: number): Promise<void> {
  const subs = await db.select().from(purchases).where(and(
    eq(purchases.userId, userId), eq(purchases.kind, 'subscription'), inArray(purchases.status, ['active', 'trialing', 'past_due', 'pending']),
  ));
  for (const p of subs) await cancelNow(p);
}

/** Stripe's own receipt for a recorded payment (an invoice, a payment or a refunded charge), or null. */
export async function stripeReceiptUrl(stripeRef: string | null): Promise<string | null> {
  if (!stripeRef || !stripe()) return null;
  try {
    const s = client();
    if (stripeRef.startsWith('in_')) return (await s.invoices.retrieve(stripeRef)).hosted_invoice_url ?? null;
    if (stripeRef.startsWith('pi_')) {
      const pi = await s.paymentIntents.retrieve(stripeRef, { expand: ['latest_charge'] });
      return typeof pi.latest_charge === 'object' ? pi.latest_charge?.receipt_url ?? null : null;
    }
    const ch = /^refund:(ch_[A-Za-z0-9]+)$/.exec(stripeRef)?.[1];
    if (ch) return (await s.charges.retrieve(ch)).receipt_url ?? null;
  } catch (err) {
    if (!isMissing(err)) console.error('[store] receipt link:', (err as Error).message);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Stripe's billing page (receipts, the card on file, cancelling)

async function portalConfiguration(fresh = false): Promise<string> {
  const mode = stripeMode();
  const saved = await getSecret<{ id: string; mode: string }>('stripe.portal');
  if (!fresh && saved?.id && saved.mode === mode) return saved.id;
  const cfg = await client().billingPortal.configurations.create({
    business_profile: { headline: `${await platformName()} packages`.slice(0, 60) },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end' },
      customer_update: { enabled: true, allowed_updates: ['email', 'name'] },
    },
    metadata: { app: 'hockeyweb' },
  });
  await setSecret('stripe.portal', { id: cfg.id, mode, at: Date.now() });
  return cfg.id;
}

/** A link to Stripe's billing page for this person, or null when they've never paid through Stripe. */
export async function billingPortalUrl(userId: number, returnUrl: string): Promise<string | null> {
  const [u] = await db.select({ cus: users.stripeCustomerId, mode: users.stripeMode }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u?.cus || u.mode !== stripeMode()) return null;
  const open = (configuration: string | undefined) => client().billingPortal.sessions.create({ customer: u.cus!, return_url: returnUrl, ...(configuration ? { configuration } : {}) });
  let cfg: string | undefined;
  try {
    cfg = await portalConfiguration();
  } catch {
    cfg = undefined; // the account's own settings from Stripe's Dashboard
  }
  try {
    return (await open(cfg)).url;
  } catch (err) {
    if (!cfg || !isMissing(err)) throw err;
    return (await open(await portalConfiguration(true))).url;
  }
}

// ---------------------------------------------------------------------------------------------
// Connecting Stripe (the platform console): check the key, register the webhook, set up the billing page

export interface StripeStatus {
  configured: boolean;
  mode: 'test' | 'live' | null;
  keyProblem: string | null;
  demo: boolean;
  open: boolean;
  webhook: { source: 'environment' | 'connected' | null; url: string | null; at: number | null };
  lastCheck: { ok: boolean; at: number; error?: string | null } | null;
  pendingEvents: number;
  failedEvents: number;
}

export async function stripeStatus(): Promise<StripeStatus> {
  const mode = stripeMode();
  const hook = await getSecret<{ url?: string; at?: number; mode?: string; secret?: string }>('stripe.webhook');
  const check = await getSecret<{ ok: boolean; at: number; error?: string; mode?: string }>('stripe.check');
  const ours = hook && hook.mode === mode && hook.secret ? hook : null;
  const [pending, failed] = await Promise.all([
    db.$count(stripeEvents, and(isNull(stripeEvents.processedAt), isNull(stripeEvents.error), lt(stripeEvents.receivedAt, new Date(Date.now() - 300_000)))),
    db.$count(stripeEvents, and(isNull(stripeEvents.processedAt), isNotNull(stripeEvents.error))),
  ]);
  return {
    configured: !!env.stripeSecretKey,
    mode,
    keyProblem: keyProblem(),
    demo: demoPayments(),
    open: storeOpen(),
    webhook: env.stripeWebhookSecret
      ? { source: 'environment', url: `${env.appUrl}/api/stripe/webhook`, at: null }
      : ours ? { source: 'connected', url: ours.url ?? null, at: ours.at ?? null } : { source: null, url: null, at: null },
    lastCheck: check && (!mode || check.mode === mode) ? check : null,
    pendingEvents: pending,
    failedEvents: failed,
  };
}

/** Check the key, ask Stripe to send its notices here, and set up the billing page. */
export async function connectStripe(): Promise<{ webhookError: string | null; portalError: string | null }> {
  const bad = keyProblem();
  if (bad) throw new PaymentError(bad);
  const s = client();
  const mode = stripeMode();
  const out = { webhookError: null as string | null, portalError: null as string | null };
  let list: Stripe.WebhookEndpoint[];
  try {
    list = (await s.webhookEndpoints.list({ limit: 100 })).data;
  } catch (err) {
    await setSecret('stripe.check', { ok: false, at: Date.now(), mode, error: (err as Error).message });
    throw err;
  }
  const url = `${env.appUrl}/api/stripe/webhook`;
  const have = await getSecret<{ id?: string; secret?: string; mode?: string }>('stripe.webhook');
  const mine = have?.mode === mode && have.secret ? list.find(e => e.id === have.id) : null;
  const sameEvents = (e: Stripe.WebhookEndpoint) => STRIPE_EVENTS.every(x => e.enabled_events.includes(x) || e.enabled_events.includes('*'));
  if (!(mine && mine.url === url && mine.status !== 'disabled' && sameEvents(mine))) {
    // our old address, and any for this address whose secret the platform doesn't hold
    for (const e of list) {
      if (e.id !== have?.id && e.url !== url) continue;
      try {
        await s.webhookEndpoints.del(e.id);
      } catch {
        /* already gone */
      }
    }
    try {
      const w = await s.webhookEndpoints.create({
        url, enabled_events: [...STRIPE_EVENTS], description: `${await platformName()}: packages and passes`.slice(0, 300), metadata: { app: 'hockeyweb' },
      });
      if (!w.secret) throw new PaymentError('Stripe did not send back a signing secret');
      await setSecret('stripe.webhook', { id: w.id, secret: w.secret, url, mode, at: Date.now() });
    } catch (err) {
      out.webhookError = (err as Error).message;
      if (have?.mode === mode) await setSecret('stripe.webhook', null);
    }
  }
  try {
    await portalConfiguration(true);
  } catch (err) {
    out.portalError = (err as Error).message;
  }
  await setSecret('stripe.check', { ok: true, at: Date.now(), mode, error: out.webhookError || out.portalError });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Every ten minutes: what a missed notice may have left behind

export async function reconcile(now = Date.now()): Promise<{ synced: number; cleaned: number; renewedDemo: number; expired: number }> {
  const out = { synced: 0, cleaned: 0, renewedDemo: 0, expired: 0 };
  const recent = new Date(now - 30 * 60_000);
  if (stripe() && !keyProblem()) {
    const mode = stripeMode();
    // subscriptions at their renewal, and checkouts still waiting
    const due = await db.select().from(purchases).where(and(
      eq(purchases.source, 'stripe'), eq(purchases.stripeMode, mode ?? ''), lt(purchases.updatedAt, recent),
      or(
        and(eq(purchases.kind, 'subscription'), inArray(purchases.status, ['active', 'trialing', 'past_due']), lt(purchases.currentPeriodEnd, new Date(now + 10 * 60_000))),
        and(eq(purchases.status, 'pending'), lt(purchases.createdAt, recent)),
      ),
    )).orderBy(purchases.updatedAt).limit(25);
    for (const p of due) {
      await db.update(purchases).set({ updatedAt: new Date(now) }).where(eq(purchases.id, p.id));
      try {
        if (p.stripeSubscriptionId) await syncSubscription(p.stripeSubscriptionId);
        else if (p.stripeCheckoutId) await applyCheckoutSession(p.stripeCheckoutId);
        out.synced++;
      } catch (err) {
        // gone at Stripe (a test subscription, once the live key is in): it ends
        if (isMissing(err) && p.kind === 'subscription') {
          await db.update(purchases).set({ status: 'canceled', accessUntil: new Date(now), updatedAt: new Date(now) }).where(eq(purchases.id, p.id));
        } else {
          console.error('[store] reconcile', p.id, (err as Error).message);
        }
      }
    }
  }
  // checkouts abandoned for two days
  const stale = await db.delete(purchases).where(and(eq(purchases.status, 'pending'), lt(purchases.createdAt, new Date(now - 2 * 86_400_000))))
    .returning({ id: purchases.id });
  out.cleaned = stale.length;
  // demo subscriptions renew by themselves (no money moves)
  out.renewedDemo = await renewDemoSubscriptions(now);
  // passes whose time ran out
  const ended = await db.update(purchases).set({ status: 'expired', updatedAt: new Date(now) }).where(and(
    inArray(purchases.kind, ['one_time', 'game_pass', 'comp']), eq(purchases.status, 'active'), lt(purchases.accessUntil, new Date(now)),
  )).returning({ id: purchases.id });
  out.expired = ended.length;
  return out;
}

/** Demo subscriptions past their period: the next period starts (with a demo payment), or they end. */
export async function renewDemoSubscriptions(now = Date.now()): Promise<number> {
  const due = await db.select({ p: purchases, interval: packagePrices.interval, count: packagePrices.intervalCount, amount: packagePrices.amount })
    .from(purchases).leftJoin(packagePrices, eq(packagePrices.id, purchases.priceId))
    .where(and(eq(purchases.source, 'demo'), eq(purchases.kind, 'subscription'), inArray(purchases.status, ['active', 'trialing']), lt(purchases.currentPeriodEnd, new Date(now))))
    .limit(200);
  let n = 0;
  for (const { p, interval, count, amount } of due) {
    if (p.cancelAtPeriodEnd) {
      await db.update(purchases).set({ status: 'canceled', accessUntil: p.currentPeriodEnd, updatedAt: new Date(now) }).where(eq(purchases.id, p.id));
      n++;
      continue;
    }
    let end = p.currentPeriodEnd!;
    // like Stripe, a subscriber keeps the price they signed up at (a changed price is for new buyers)
    const charge = p.amount > 0 ? p.amount : amount ?? 0;
    while (end.getTime() <= now) {
      await recordPayment({ purchase: p, kind: 'charge', amount: charge, currency: p.currency, occurredAt: end, description: `${p.label} · renewal (demo)` });
      end = addInterval(end, interval ?? 'month', count ?? 1);
    }
    await db.update(purchases).set({ status: 'active', currentPeriodEnd: end, accessUntil: new Date(end.getTime() + RENEWAL_GRACE_MS), amount: charge, updatedAt: new Date(now) })
      .where(eq(purchases.id, p.id));
    n++;
  }
  return n;
}
