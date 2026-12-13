// League plans at Stripe. A league pays by card on Stripe's checkout page; its subscription
// renews every year by itself. Stripe's notices (the same webhook as the store: see
// src/lib/commerce/stripe-sync.ts, which hands league plans over to this file) keep the league's
// billing row up to date: renewals, failed payments, plan changes, cancellations and refunds.
// A job every ten minutes catches anything a missed notice left behind. Without a Stripe key,
// where it can't be a real store, the demo checkout stands in and no money moves.
import 'server-only';
import type Stripe from 'stripe';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { leagueBilling, leagueInvoices, leaguePlans, leagues } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { addInterval } from '@/lib/commerce/pricing';
import { getSecret, platformName, setSecret } from '@/lib/commerce/settings';
import { client, keyProblem, PaymentError } from '@/lib/commerce/stripe-sync';
import { env } from '@/lib/env';
import { getLeagueById } from '@/lib/leagues';
import { demoPayments, stripe, stripeMode } from '@/lib/stripe';
import { planReceipt, paymentFailed, signupWelcome } from './emails';
import { onSale, planById, type PlanRow } from './plans';
import { isUpgrade } from './rules';
import type { BillingRow } from './standing';

export const LEAGUE_PLAN_KIND = 'league_plan';

const idOf = (x: string | { id: string } | null | undefined): string | null => (typeof x === 'string' ? x : x?.id ?? null);
const isMissing = (err: unknown) => (err as { code?: string } | null)?.code === 'resource_missing';
const ms = (sec: number | null | undefined) => (sec ? sec * 1000 : null);
const LIVE = ['trialing', 'active', 'past_due'];

/** Whether Stripe metadata marks a league plan of this platform. */
export const isLeaguePlan = (m: Stripe.Metadata | null | undefined) => m?.app === 'hockeyweb' && m?.kind === LEAGUE_PLAN_KIND;

function touched(leagueId: number) {
  invalidateLeague(leagueId);
  invalidate(scopes.platform());
}

export async function billingOf(leagueId: number): Promise<BillingRow | null> {
  const [row] = await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
  return row ?? null;
}

/** Whether a Stripe subscription is a league's plan (one the platform has recorded). */
export async function isLeagueSubscription(subId: string): Promise<boolean> {
  return !!(await billingBySubscription(subId));
}

async function billingBySubscription(subId: string): Promise<BillingRow | null> {
  const [row] = await db.select().from(leagueBilling).where(eq(leagueBilling.stripeSubscriptionId, subId)).limit(1);
  return row ?? null;
}

/** A league paying by card whose subscription is still running. */
export const paysByCard = (b: BillingRow | null): boolean =>
  !!b && b.source === 'stripe' && !!b.stripeSubscriptionId && LIVE.includes(b.status) && b.stripeMode === stripeMode();

/** The plan's product at Stripe (made the first time it sells in this mode). */
export async function planProduct(plan: PlanRow): Promise<string> {
  const s = client();
  const mode = stripeMode();
  const fields = {
    name: `${await platformName()} ${plan.name} plan`.slice(0, 250),
    description: (plan.tagline || `${plan.name}: a yearly league plan`).slice(0, 500),
    metadata: { app: 'hockeyweb', kind: LEAGUE_PLAN_KIND, planId: String(plan.id) },
  };
  if (plan.stripeProductId && plan.stripeMode === mode) {
    try {
      await s.products.update(plan.stripeProductId, fields);
      return plan.stripeProductId;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  const prod = await s.products.create(fields);
  await db.update(leaguePlans).set({ stripeProductId: prod.id, stripeMode: mode }).where(eq(leaguePlans.id, plan.id));
  invalidate(scopes.platform());
  return prod.id;
}

// ---------------------------------------------------------------------------------------------
// Checkout

/** Whether a league already had its free trial (one per league). */
async function hadTrial(b: BillingRow | null, leagueId: number): Promise<boolean> {
  if (b?.trialEndsAt) return true;
  const [paid] = await db.select({ id: leagueInvoices.id }).from(leagueInvoices).where(eq(leagueInvoices.leagueId, leagueId)).limit(1);
  return !!paid;
}

/** Why a league can't start paying for a plan, or null. */
async function checkoutProblem(viewer: Pick<Viewer, 'id'>, b: BillingRow | null, plan: PlanRow | null): Promise<string | null> {
  if (!(await allow(`plan-checkout:${viewer.id}`, 10, 600))) return 'Too many checkouts started. Wait a few minutes, then try again.';
  if (!demoPayments() && (!env.stripeSecretKey || keyProblem())) return "Payments aren't set up yet. Write to us and we'll set your league up.";
  if (!plan || (!onSale(plan) && plan.id !== b?.planId)) return "That plan isn't available.";
  if (paysByCard(b)) return 'This league already pays by card. Change its plan instead.';
  return null;
}

export type StartResult = { url: string } | { error: string };

/** Start paying for a plan: Stripe's checkout page (or the demo's). Nothing changes until it's paid. */
export async function startPlanCheckout({ leagueId, planId, viewer }: { leagueId: number; planId: number; viewer: Pick<Viewer, 'id' | 'email'> }): Promise<StartResult> {
  const [league, plan, b] = await Promise.all([getLeagueById(leagueId), planById(planId), billingOf(leagueId)]);
  if (!league) return { error: 'That league was not found.' };
  const why = await checkoutProblem(viewer, b, plan);
  if (why || !plan) return { error: why || "That plan isn't available." };
  if (demoPayments()) return { url: `/join/demo/${league.id}?plan=${plan.id}` };

  const trialDays = plan.trialDays && !(await hadTrial(b, league.id)) ? plan.trialDays : null;
  const meta = {
    app: 'hockeyweb', kind: LEAGUE_PLAN_KIND, leagueId: String(league.id), planId: String(plan.id), userId: String(viewer.id),
    league: league.name.slice(0, 200),
  };
  try {
    const s = client();
    const product = await planProduct(plan);
    const mode = stripeMode();
    const customer = b?.stripeCustomerId && b.stripeMode === mode ? b.stripeCustomerId : null;
    const session = await s.checkout.sessions.create({
      mode: 'subscription',
      ...(customer ? { customer } : { customer_email: b?.billingEmail || viewer.email }),
      client_reference_id: `league-${league.id}`,
      line_items: [{ quantity: 1, price_data: { currency: plan.currency, unit_amount: plan.amount, product, recurring: { interval: 'year' } } }],
      metadata: meta,
      subscription_data: {
        metadata: meta,
        description: `${league.name} · ${plan.name} plan`.slice(0, 500),
        ...(trialDays ? { trial_period_days: trialDays } : {}),
      },
      billing_address_collection: 'required',
      success_url: `${env.appUrl}/join/done?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.appUrl}/office/${league.slug}/billing?checkout=cancelled`,
    });
    if (!session.url) throw new PaymentError('Stripe did not send back a checkout page');
    return { url: session.url };
  } catch (err) {
    console.error('[plans] checkout:', (err as Error).message);
    return { error: "Checkout isn't working right now. Try again in a few minutes." };
  }
}

type BillingFields = Partial<typeof leagueBilling.$inferInsert>;

/** The billing row as Stripe's subscription says (null: nothing to change, e.g. a first payment still failing). */
export function subscriptionState(sub: Stripe.Subscription, now = Date.now()): BillingFields | null {
  const items = sub.items?.data ?? [];
  const periodEnd = ms(Math.max(0, ...items.map(i => i.current_period_end || 0))) || null;
  const periodStart = ms(Math.max(0, ...items.map(i => i.current_period_start || 0))) || null;
  const price = items[0]?.price;
  const base: BillingFields = {
    stripeSubscriptionId: sub.id,
    stripeCustomerId: idOf(sub.customer as string | { id: string } | null),
    stripeMode: stripeMode(),
    trialEndsAt: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end || !!sub.cancel_at,
    canceledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000) : null,
    ...(price?.unit_amount != null ? { amount: price.unit_amount, currency: price.currency } : {}),
    updatedAt: new Date(now),
  };
  const planId = Number(sub.metadata?.planId) || null;
  if (planId) base.planId = planId;
  switch (sub.status) {
    case 'active':
      return { ...base, status: 'active', currentPeriodEnd: periodEnd ? new Date(periodEnd) : null };
    case 'trialing':
      return { ...base, status: 'trialing', currentPeriodEnd: periodEnd ? new Date(periodEnd) : null };
    case 'past_due':
    case 'paused':
      return { ...base, status: 'past_due', currentPeriodEnd: periodEnd ? new Date(periodEnd) : null };
    case 'unpaid':
      // Stripe stopped retrying: the time paid for ended when this period began
      return { ...base, status: 'expired', currentPeriodEnd: periodStart ? new Date(periodStart) : new Date(now) };
    case 'canceled': {
      const ended = ms(sub.ended_at) ?? ms(sub.canceled_at) ?? now;
      return { ...base, status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: new Date(ended) };
    }
    default: // incomplete, incomplete_expired: the first payment hasn't gone through
      return null;
  }
}

/**
 * A finished checkout: the league is on its plan, paying by card. Asked by the success page and by
 * Stripe's notices; whichever comes first does the work, and doing it twice changes nothing.
 */
export async function applyLeagueCheckout(idOrSession: string | Stripe.Checkout.Session): Promise<{ leagueId: number; slug: string; done: boolean } | null> {
  const s = typeof idOrSession === 'string'
    ? (/^cs_[A-Za-z0-9_]{6,250}$/.test(idOrSession) ? await client().checkout.sessions.retrieve(idOrSession) : null)
    : idOrSession;
  if (!s || !isLeaguePlan(s.metadata)) return null;
  const leagueId = Number(s.metadata?.leagueId);
  const league = leagueId ? await getLeagueById(leagueId) : null;
  if (!league) return null;
  if (s.status !== 'complete') return { leagueId, slug: league.slug, done: false };
  const subId = idOf(s.subscription as string | { id: string } | null);
  if (!subId) return { leagueId, slug: league.slug, done: false };
  const sub = typeof s.subscription === 'object' && s.subscription?.items ? s.subscription : await client().subscriptions.retrieve(subId);
  const state = subscriptionState(sub);
  if (!state) return { leagueId, slug: league.slug, done: false };

  const before = await billingOf(leagueId);
  if (before?.stripeSubscriptionId && paysByCard(before) && before.stripeSubscriptionId !== sub.id) {
    // paid twice (two checkouts open at once): keep the new subscription, stop the old one
    try {
      await client().subscriptions.cancel(before.stripeSubscriptionId, { prorate: true });
    } catch (err) {
      console.error('[plans] replacing a subscription:', (err as Error).message);
    }
  }
  const planId = Number(s.metadata?.planId) || before?.planId || null;
  const customer = idOf(s.customer as string | { id: string } | null);
  const fields: BillingFields = {
    ...state, planId, source: 'stripe', stripeCheckoutId: s.id,
    ...(customer ? { stripeCustomerId: customer } : {}),
    billingEmail: before?.billingEmail || s.customer_details?.email || null,
    billingName: before?.billingName || s.customer_details?.name || null,
  };
  await db.insert(leagueBilling).values({ leagueId, status: state.status!, source: 'stripe', ...fields })
    .onConflictDoUpdate({ target: leagueBilling.leagueId, set: fields });
  touched(leagueId);

  const invId = idOf(s.invoice as string | { id: string } | null);
  if (invId) {
    try {
      await applyLeagueInvoice(await client().invoices.retrieve(invId));
    } catch (err) {
      console.error('[plans] first invoice:', (err as Error).message);
    }
  }
  if (before?.status === 'pending') await signupWelcome(leagueId).catch(err => console.error('[plans] welcome:', (err as Error).message));
  return { leagueId, slug: league.slug, done: true };
}

// ---------------------------------------------------------------------------------------------
// Subscriptions, invoices and refunds (from the webhook)

/** Bring a league's subscription up to date with Stripe. False: not a league plan. */
export async function syncLeagueSubscription(subOrId: Stripe.Subscription | string): Promise<boolean> {
  const id = typeof subOrId === 'string' ? subOrId : subOrId.id;
  let row = await billingBySubscription(id);
  if (!row && typeof subOrId !== 'string' && !isLeaguePlan(subOrId.metadata)) return false;
  const sub = typeof subOrId === 'string' ? await client().subscriptions.retrieve(subOrId) : subOrId;
  if (!row) {
    if (!isLeaguePlan(sub.metadata)) return false;
    const leagueId = Number(sub.metadata?.leagueId);
    if (!leagueId || !(await getLeagueById(leagueId))) return true;
    row = await billingOf(leagueId);
    // an older subscription the league has since replaced: nothing to do
    if (row?.stripeSubscriptionId && row.stripeSubscriptionId !== sub.id && LIVE.includes(row.status)) return true;
    const state = subscriptionState(sub);
    if (!state) return true;
    await db.insert(leagueBilling).values({ leagueId, status: state.status!, source: 'stripe', ...state })
      .onConflictDoUpdate({ target: leagueBilling.leagueId, set: { ...state, source: 'stripe' } });
    touched(leagueId);
    return true;
  }
  const state = subscriptionState(sub);
  if (!state) return true;
  await db.update(leagueBilling).set(state).where(eq(leagueBilling.leagueId, row.leagueId));
  touched(row.leagueId);
  return true;
}

const subscriptionOf = (inv: Stripe.Invoice) => idOf(inv.parent?.subscription_details?.subscription as string | { id: string } | null | undefined);

/** A league's invoice: a payment is recorded (and a receipt sent), a failure is told once. False: not a league plan. */
export async function applyLeagueInvoice(inv: Stripe.Invoice, opts: { failed?: boolean } = {}): Promise<boolean> {
  const subId = subscriptionOf(inv);
  if (!subId) return false;
  let row = await billingBySubscription(subId);
  if (!row) {
    if (!isLeaguePlan(inv.parent?.subscription_details?.metadata)) return false;
    await syncLeagueSubscription(subId);
    row = await billingBySubscription(subId);
    if (!row) return true;
  }
  const league = await getLeagueById(row.leagueId);
  if (!opts.failed && inv.amount_paid > 0 && inv.id) {
    const line = inv.lines?.data?.[0];
    const [fresh] = await db.insert(leagueInvoices).values({
      leagueId: row.leagueId, leagueName: league?.name ?? 'League', planId: row.planId, kind: 'charge', amount: inv.amount_paid,
      currency: inv.currency, source: 'stripe', stripeRef: inv.id, number: inv.number ?? null,
      description: line?.description?.slice(0, 300) || 'League plan',
      hostedUrl: inv.hosted_invoice_url ?? null, pdfUrl: inv.invoice_pdf ?? null,
      periodStart: line?.period?.start ? new Date(line.period.start * 1000) : null,
      periodEnd: line?.period?.end ? new Date(line.period.end * 1000) : null,
      occurredAt: new Date(ms(inv.status_transitions?.paid_at) ?? ms(inv.created) ?? Date.now()),
    }).onConflictDoNothing({ target: leagueInvoices.stripeRef }).returning({ id: leagueInvoices.id });
    if (fresh) await planReceipt(row.leagueId, fresh.id).catch(err => console.error('[plans] receipt:', (err as Error).message));
  }
  if (opts.failed && (inv.attempt_count ?? 1) <= 1) {
    await paymentFailed(row.leagueId).catch(err => console.error('[plans] failed-payment email:', (err as Error).message));
  }
  await syncLeagueSubscription(subId);
  return true;
}

/** Money given back on a league's invoice. False: not a league plan. */
export async function applyLeagueRefund(ch: Stripe.Charge): Promise<boolean> {
  const pi = idOf(ch.payment_intent as string | { id: string } | null);
  if (!pi || !ch.amount_refunded) return false;
  let invId: string | null = null;
  try {
    const list = await client().invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: pi }, limit: 1 });
    invId = idOf(list.data[0]?.invoice as string | { id: string } | null | undefined);
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
  if (!invId) return false;
  const [paid] = await db.select().from(leagueInvoices).where(eq(leagueInvoices.stripeRef, invId)).limit(1);
  if (!paid) return false;
  const ref = `refund:${ch.id}`;
  await db.insert(leagueInvoices).values({
    leagueId: paid.leagueId, leagueName: paid.leagueName, planId: paid.planId, kind: 'refund', amount: ch.amount_refunded, currency: ch.currency,
    source: 'stripe', stripeRef: ref, number: paid.number, description: `Refund · ${paid.description ?? 'League plan'}`,
  }).onConflictDoUpdate({ target: leagueInvoices.stripeRef, set: { amount: ch.amount_refunded } });
  return true;
}

// ---------------------------------------------------------------------------------------------
// The league office: change plan, stop or resume renewal, Stripe's billing page

/** Move a league to another plan. A dearer plan is charged now for the rest of the year; a cheaper one leaves a credit for the renewal. */
export async function changeLeaguePlan(leagueId: number, planId: number): Promise<{ ok: true; charged: boolean } | { error: string }> {
  const [b, plan] = await Promise.all([billingOf(leagueId), planById(planId)]);
  if (!b) return { error: 'This league has no plan to change.' };
  if (!plan || (!onSale(plan) && plan.id !== b.planId)) return { error: "That plan isn't available." };
  if (plan.id === b.planId) return { error: 'The league is already on that plan.' };
  const from = await planById(b.planId);
  if (b.source === 'demo') {
    await db.update(leagueBilling).set({ planId: plan.id, amount: plan.amount, currency: plan.currency, updatedAt: new Date() }).where(eq(leagueBilling.leagueId, leagueId));
    touched(leagueId);
    return { ok: true, charged: false };
  }
  if (!paysByCard(b)) return { error: "This league's plan is managed by the platform. Write to us to change it." };
  if (plan.currency !== b.currency) return { error: `That plan is priced in ${plan.currency.toUpperCase()}; this league pays in ${b.currency.toUpperCase()}. Write to us to move it.` };
  const s = client();
  try {
    const sub = await s.subscriptions.retrieve(b.stripeSubscriptionId!);
    const item = sub.items.data[0];
    if (!item) return { error: "The league's subscription can't be read at Stripe." };
    const up = isUpgrade(from, plan);
    const trialing = sub.status === 'trialing';
    const product = await planProduct(plan);
    const updated = await s.subscriptions.update(sub.id, {
      items: [{ id: item.id, price_data: { currency: plan.currency, product, unit_amount: plan.amount, recurring: { interval: 'year' } } }],
      metadata: { ...sub.metadata, planId: String(plan.id) },
      proration_behavior: trialing ? 'none' : up ? 'always_invoice' : 'create_prorations',
      ...(up && !trialing ? { payment_behavior: 'error_if_incomplete' as const } : {}),
      description: `${(await getLeagueById(leagueId))?.name ?? 'League'} · ${plan.name} plan`.slice(0, 500),
    });
    await syncLeagueSubscription(updated);
    return { ok: true, charged: up && !trialing };
  } catch (err) {
    const e = err as { type?: string; message?: string };
    if (e.type === 'StripeCardError') return { error: `The card was declined: ${e.message}. Update the card from Stripe's billing page, then try again.` };
    console.error('[plans] change plan:', e.message);
    return { error: "The plan couldn't be changed right now. Try again in a few minutes." };
  }
}

/** Stop renewing at the end of the year paid for, or keep renewing after all. */
export async function setLeagueRenewal(leagueId: number, renew: boolean): Promise<{ ok: true } | { error: string }> {
  const b = await billingOf(leagueId);
  if (!b) return { error: 'This league has no plan.' };
  if (b.source === 'demo') {
    await db.update(leagueBilling).set({ cancelAtPeriodEnd: !renew, canceledAt: renew ? null : new Date(), updatedAt: new Date() }).where(eq(leagueBilling.leagueId, leagueId));
    touched(leagueId);
    return { ok: true };
  }
  if (!paysByCard(b)) return { error: "This league's plan is managed by the platform. Write to us to change it." };
  try {
    const s = client();
    const sub = await s.subscriptions.retrieve(b.stripeSubscriptionId!);
    const params: Stripe.SubscriptionUpdateParams = renew && sub.cancel_at && !sub.cancel_at_period_end ? { cancel_at: '' } : { cancel_at_period_end: !renew };
    await syncLeagueSubscription(await s.subscriptions.update(sub.id, params));
    return { ok: true };
  } catch (err) {
    console.error('[plans] renewal:', (err as Error).message);
    return { error: "That didn't go through. Try again in a few minutes." };
  }
}

async function leaguePortalConfiguration(fresh = false): Promise<string> {
  const mode = stripeMode();
  const saved = await getSecret<{ id: string; mode: string }>('stripe.portal.leagues');
  if (!fresh && saved?.id && saved.mode === mode) return saved.id;
  const cfg = await client().billingPortal.configurations.create({
    business_profile: { headline: `${await platformName()} league plans`.slice(0, 60) },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: false },
      customer_update: { enabled: true, allowed_updates: ['email', 'name', 'address', 'tax_id'] },
    },
    metadata: { app: 'hockeyweb', kind: LEAGUE_PLAN_KIND },
  });
  await setSecret('stripe.portal.leagues', { id: cfg.id, mode, at: Date.now() });
  return cfg.id;
}

/** Stripe's billing page for the league (the card on file, invoices, the billing address), or null. */
export async function leaguePortalUrl(leagueId: number, returnUrl: string): Promise<string | null> {
  const b = await billingOf(leagueId);
  if (!b?.stripeCustomerId || b.stripeMode !== stripeMode() || !stripe()) return null;
  const open = (configuration?: string) => client().billingPortal.sessions.create({ customer: b.stripeCustomerId!, return_url: returnUrl, ...(configuration ? { configuration } : {}) });
  let cfg: string | undefined;
  try {
    cfg = await leaguePortalConfiguration();
  } catch {
    cfg = undefined;
  }
  try {
    return (await open(cfg)).url;
  } catch (err) {
    if (!cfg || !isMissing(err)) throw err;
    return (await open(await leaguePortalConfiguration(true))).url;
  }
}

/** Stripe's Dashboard page for a league's customer or subscription (for the console). */
export function stripeDashboardUrl(b: Pick<BillingRow, 'stripeSubscriptionId' | 'stripeCustomerId' | 'stripeMode'>): string | null {
  const base = `https://dashboard.stripe.com/${b.stripeMode === 'test' ? 'test/' : ''}`;
  if (b.stripeSubscriptionId) return `${base}subscriptions/${b.stripeSubscriptionId}`;
  if (b.stripeCustomerId) return `${base}customers/${b.stripeCustomerId}`;
  return null;
}

/** Cancel a league's card subscription now (the console ending a plan). The time paid for isn't refunded. */
export async function cancelLeagueSubscription(b: BillingRow): Promise<void> {
  if (!b.stripeSubscriptionId || b.source !== 'stripe') return;
  try {
    await syncLeagueSubscription(await client().subscriptions.cancel(b.stripeSubscriptionId));
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// The demo checkout (no Stripe key, not a real store)

export async function completeDemoPlanCheckout(leagueId: number, planId: number, viewer: Pick<Viewer, 'id' | 'email'>): Promise<{ ok: true; slug: string } | { error: string }> {
  if (!demoPayments()) return { error: "The demo checkout isn't available here." };
  const [league, plan, b] = await Promise.all([getLeagueById(leagueId), planById(planId), billingOf(leagueId)]);
  if (!league) return { error: 'That league was not found.' };
  if (!plan || (!onSale(plan) && plan.id !== b?.planId)) return { error: "That plan isn't available." };
  if (paysByCard(b)) return { error: 'This league already pays by card.' };
  const now = new Date();
  const trialDays = plan.trialDays && !(await hadTrial(b, leagueId)) ? plan.trialDays : null;
  const end = trialDays ? new Date(now.getTime() + trialDays * 86_400_000) : addInterval(now, 'year', 1);
  const fields: BillingFields = {
    planId: plan.id, source: 'demo', status: trialDays ? 'trialing' : 'active', amount: plan.amount, currency: plan.currency,
    currentPeriodEnd: end, trialEndsAt: trialDays ? end : null, cancelAtPeriodEnd: false, canceledAt: null,
    billingEmail: b?.billingEmail || viewer.email, stripeSubscriptionId: null, stripeCheckoutId: null, updatedAt: now,
  };
  await db.insert(leagueBilling).values({ leagueId, status: fields.status!, source: 'demo', signupUserId: viewer.id, ...fields })
    .onConflictDoUpdate({ target: leagueBilling.leagueId, set: fields });
  if (!trialDays) {
    const [inv] = await db.insert(leagueInvoices).values({
      leagueId, leagueName: league.name, planId: plan.id, kind: 'charge', amount: plan.amount, currency: plan.currency, source: 'demo',
      description: `${plan.name} plan · 1 year (demo)`, periodStart: now, periodEnd: end, occurredAt: now,
    }).returning({ id: leagueInvoices.id });
    await planReceipt(leagueId, inv.id).catch(err => console.error('[plans] receipt:', (err as Error).message));
  }
  touched(leagueId);
  if (b?.status === 'pending') await signupWelcome(leagueId).catch(err => console.error('[plans] welcome:', (err as Error).message));
  return { ok: true, slug: league.slug };
}

// ---------------------------------------------------------------------------------------------
// Every ten minutes: missed notices, plans paid outside Stripe that ran out, demo renewals

export async function reconcileLeaguePlans(now = Date.now()): Promise<{ synced: number; expired: number; renewedDemo: number }> {
  const out = { synced: 0, expired: 0, renewedDemo: 0 };
  const at = new Date(now);
  if (stripe() && !keyProblem()) {
    const due = await db.select().from(leagueBilling).where(and(
      eq(leagueBilling.source, 'stripe'), eq(leagueBilling.stripeMode, stripeMode() ?? ''), inArray(leagueBilling.status, LIVE),
      lt(leagueBilling.currentPeriodEnd, new Date(now + 10 * 60_000)), lt(leagueBilling.updatedAt, new Date(now - 30 * 60_000)),
    )).limit(25);
    for (const b of due) {
      await db.update(leagueBilling).set({ updatedAt: at }).where(eq(leagueBilling.leagueId, b.leagueId));
      try {
        if (b.stripeSubscriptionId) await syncLeagueSubscription(b.stripeSubscriptionId);
        out.synced++;
      } catch (err) {
        if (isMissing(err)) {
          // gone at Stripe (a test subscription once the live key is in): it ends
          await db.update(leagueBilling).set({ status: 'canceled', currentPeriodEnd: at, updatedAt: at }).where(eq(leagueBilling.leagueId, b.leagueId));
          touched(b.leagueId);
        } else {
          console.error('[plans] reconcile', b.leagueId, (err as Error).message);
        }
      }
    }
  }
  // plans paid outside Stripe (or free) through a date that has passed
  const ran = await db.update(leagueBilling).set({ status: 'expired', updatedAt: at }).where(and(
    inArray(leagueBilling.source, ['manual', 'comp']), inArray(leagueBilling.status, LIVE), lt(leagueBilling.currentPeriodEnd, at),
  )).returning({ leagueId: leagueBilling.leagueId });
  for (const r of ran) touched(r.leagueId);
  out.expired = ran.length;
  // demo plans renew by themselves, a year at a time (no money moves)
  const demo = await db.select().from(leagueBilling).where(and(
    eq(leagueBilling.source, 'demo'), inArray(leagueBilling.status, ['trialing', 'active']), lt(leagueBilling.currentPeriodEnd, at),
  )).limit(100);
  for (const b of demo) {
    if (b.cancelAtPeriodEnd) {
      await db.update(leagueBilling).set({ status: 'canceled', updatedAt: at }).where(eq(leagueBilling.leagueId, b.leagueId));
    } else {
      const plan = await planById(b.planId);
      const league = await getLeagueById(b.leagueId);
      let end = b.currentPeriodEnd!;
      while (end.getTime() <= now) {
        const next = addInterval(end, 'year', 1);
        await db.insert(leagueInvoices).values({
          leagueId: b.leagueId, leagueName: league?.name ?? 'League', planId: b.planId, kind: 'charge', amount: plan?.amount ?? b.amount,
          currency: b.currency, source: 'demo', description: `${plan?.name ?? 'League'} plan · renewal (demo)`, periodStart: end, periodEnd: next, occurredAt: end,
        });
        end = next;
      }
      await db.update(leagueBilling).set({ status: 'active', currentPeriodEnd: end, updatedAt: at }).where(eq(leagueBilling.leagueId, b.leagueId));
    }
    touched(b.leagueId);
    out.renewedDemo++;
  }
  return out;
}

/** Leagues whose sign-up checkout was never finished, for the console. */
export async function unfinishedSignups(): Promise<{ leagueId: number; name: string; slug: string; createdAt: Date; email: string | null }[]> {
  const rows = await db.select({ leagueId: leagueBilling.leagueId, name: leagues.name, slug: leagues.slug, createdAt: leagueBilling.createdAt, email: leagueBilling.billingEmail })
    .from(leagueBilling).innerJoin(leagues, eq(leagues.id, leagueBilling.leagueId))
    .where(eq(leagueBilling.status, 'pending')).orderBy(sql`${leagueBilling.createdAt} desc`).limit(50);
  return rows;
}
