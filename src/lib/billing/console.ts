// The platform console's side of league plans: put a league on a plan without Stripe (free, or
// paid by e-transfer, cheque or invoice), record those payments, end or remove a plan, and the
// numbers for the dashboard.
import 'server-only';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { leagueBilling, leagueInvoices, leaguePlans, leagues } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { consoleActor } from '@/lib/commerce/console';
import { getStoreSettings } from '@/lib/commerce/settings';
import { getLeagueById } from '@/lib/leagues';
import { planReceipt } from './emails';
import { planById } from './plans';
import { standingOf, type StandingKind } from './rules';
import type { BillingRow } from './standing';
import { billingOf, cancelLeagueSubscription, paysByCard } from './stripe';

function touched(leagueId: number) {
  invalidateLeague(leagueId);
  invalidate(scopes.platform());
}

export interface AssignInput {
  planId: number | null;
  /** comp: free | manual: paid outside Stripe | trial: a free trial without a card */
  kind: 'comp' | 'manual' | 'trial';
  /** paid (or free) through; empty: no end (comp only) */
  until: Date | null;
  /** what the league pays a year (manual) */
  amount: number | null;
  billingEmail: string | null;
  note: string | null;
}

/** Put a league on a plan without Stripe. A league paying by card has to stop its subscription first. */
export async function assignPlan(leagueId: number, input: AssignInput, viewer: Viewer): Promise<{ ok: true } | { error: string; field?: string }> {
  const league = await getLeagueById(leagueId);
  if (!league) return { error: 'That league was not found.' };
  const b = await billingOf(leagueId);
  if (paysByCard(b)) return { error: 'This league pays by card. End its subscription first (it stops at once), then put it on a plan here.' };
  const plan = input.planId ? await planById(input.planId) : null;
  if (input.planId && !plan) return { error: 'Choose a plan.', field: 'planId' };
  if (input.kind !== 'comp' && !input.until) return { error: 'Give the date it runs until.', field: 'until' };
  if (input.kind !== 'comp' && !plan) return { error: 'Choose a plan.', field: 'planId' };
  if (input.until && input.until.getTime() <= Date.now()) return { error: 'Choose a date in the future.', field: 'until' };
  const fields = {
    planId: plan?.id ?? null,
    source: input.kind === 'manual' ? 'manual' : 'comp',
    status: input.kind === 'trial' ? 'trialing' : 'active',
    amount: input.kind === 'manual' ? input.amount ?? plan?.amount ?? 0 : 0,
    currency: plan?.currency ?? b?.currency ?? 'cad',
    currentPeriodEnd: input.until,
    trialEndsAt: input.kind === 'trial' ? input.until : null,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    stripeSubscriptionId: null,
    billingEmail: input.billingEmail ?? b?.billingEmail ?? null,
    note: input.note,
    renewalNoticeFor: null,
    trialNoticeFor: null,
    lapseNoticeFor: null,
    updatedAt: new Date(),
  };
  await withActor({ ...consoleActor(viewer, `console: leagues/${leagueId}`), leagueId }, tx =>
    tx.insert(leagueBilling).values({ leagueId, ...fields }).onConflictDoUpdate({ target: leagueBilling.leagueId, set: fields }));
  touched(leagueId);
  return { ok: true };
}

export interface ManualPaymentInput {
  amount: number;
  currency: string;
  number: string | null;
  paidThrough: Date;
  note: string | null;
}

/** A payment made outside Stripe (e-transfer, cheque, invoice): recorded, and the plan runs to its new date. */
export async function recordManualPayment(leagueId: number, input: ManualPaymentInput, viewer: Viewer): Promise<{ ok: true } | { error: string; field?: string }> {
  const league = await getLeagueById(leagueId);
  if (!league) return { error: 'That league was not found.' };
  const b = await billingOf(leagueId);
  if (!b?.planId) return { error: 'Put the league on a plan first.' };
  if (paysByCard(b)) return { error: 'This league pays by card: its payments are recorded by themselves.' };
  if (input.paidThrough.getTime() <= Date.now()) return { error: 'Choose a date in the future.', field: 'paidThrough' };
  const now = new Date();
  const inv = await withActor({ ...consoleActor(viewer, `console: leagues/${leagueId}`), leagueId }, async tx => {
    const [row] = await tx.insert(leagueInvoices).values({
      leagueId, leagueName: league.name, planId: b.planId, kind: 'charge', amount: input.amount, currency: input.currency, source: 'manual',
      number: input.number, description: input.note || 'League plan (paid outside Stripe)', periodStart: b.currentPeriodEnd && b.currentPeriodEnd > now ? b.currentPeriodEnd : now,
      periodEnd: input.paidThrough, occurredAt: now, createdBy: viewer.id,
    }).returning({ id: leagueInvoices.id });
    await tx.update(leagueBilling).set({
      source: 'manual', status: 'active', currentPeriodEnd: input.paidThrough, trialEndsAt: null, cancelAtPeriodEnd: false, canceledAt: null,
      renewalNoticeFor: null, lapseNoticeFor: null, updatedAt: now,
    }).where(eq(leagueBilling.leagueId, leagueId));
    return row;
  });
  touched(leagueId);
  await planReceipt(leagueId, inv.id).catch(err => console.error('[plans] receipt:', (err as Error).message));
  return { ok: true };
}

/** End a league's plan now: a card subscription is cancelled (not refunded); the grace period starts. */
export async function endPlanNow(leagueId: number, viewer: Viewer): Promise<{ ok: true } | { error: string }> {
  const b = await billingOf(leagueId);
  if (!b) return { error: 'This league has no plan.' };
  if (b.source === 'stripe' && b.stripeSubscriptionId) await cancelLeagueSubscription(b);
  const now = new Date();
  await withActor({ ...consoleActor(viewer, `console: leagues/${leagueId}`), leagueId }, tx =>
    tx.update(leagueBilling).set({ status: 'canceled', currentPeriodEnd: now, cancelAtPeriodEnd: false, canceledAt: now, updatedAt: now })
      .where(eq(leagueBilling.leagueId, leagueId)));
  touched(leagueId);
  return { ok: true };
}

/** Take a league off plans altogether: it has everything, as before plans existed. */
export async function removePlan(leagueId: number, viewer: Viewer): Promise<{ ok: true } | { error: string }> {
  const b = await billingOf(leagueId);
  if (!b) return { ok: true };
  if (paysByCard(b)) return { error: 'This league pays by card. End its subscription first.' };
  await withActor({ ...consoleActor(viewer, `console: leagues/${leagueId}`), leagueId }, tx =>
    tx.delete(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)));
  touched(leagueId);
  return { ok: true };
}

export async function invoicesOf(leagueId: number, limit = 50) {
  return db.select().from(leagueInvoices).where(eq(leagueInvoices.leagueId, leagueId)).orderBy(desc(leagueInvoices.occurredAt)).limit(limit);
}

export interface PlanMetrics {
  /** what leagues pay a year, for plans that are running (card and outside Stripe; not free or demo) */
  yearly: number;
  currency: string;
  byStanding: Record<StandingKind, number>;
  /** money in from league plans (less refunds) */
  last30: number;
  last365: number;
  pendingSignups: number;
}

export async function planMetrics(now = Date.now()): Promise<PlanMetrics> {
  const [rows, store, [m30], [m365]] = await Promise.all([
    db.select().from(leagueBilling),
    getStoreSettings(),
    db.select({ n: sql<number>`coalesce(sum(case when kind = 'refund' then -amount else amount end), 0)::int` }).from(leagueInvoices)
      .where(and(gte(leagueInvoices.occurredAt, new Date(now - 30 * 86_400_000)), sql`${leagueInvoices.source} <> 'demo'`)),
    db.select({ n: sql<number>`coalesce(sum(case when kind = 'refund' then -amount else amount end), 0)::int` }).from(leagueInvoices)
      .where(and(gte(leagueInvoices.occurredAt, new Date(now - 365 * 86_400_000)), sql`${leagueInvoices.source} <> 'demo'`)),
  ]);
  const byStanding: Record<StandingKind, number> = { none: 0, setup: 0, trial: 0, active: 0, past_due: 0, ending: 0, grace: 0, lapsed: 0 };
  let yearly = 0;
  for (const b of rows) {
    const s = standingOf(b, now, store.planGraceDays);
    byStanding[s.kind]++;
    if ((b.source === 'stripe' || b.source === 'manual') && ['active', 'past_due', 'ending'].includes(s.kind)) yearly += b.amount;
  }
  const [{ n: total }] = await db.select({ n: sql<number>`count(*)::int` }).from(leagues);
  byStanding.none = Math.max(0, Number(total) - rows.length);
  return { yearly, currency: store.currency, byStanding, last30: Number(m30?.n) || 0, last365: Number(m365?.n) || 0, pendingSignups: byStanding.setup };
}

/** Every league's plan and standing, for the console's league list. */
export async function billingByLeague(): Promise<Map<number, { billing: BillingRow; planName: string | null }>> {
  const rows = await db.select({ billing: leagueBilling, planName: leaguePlans.name }).from(leagueBilling)
    .leftJoin(leaguePlans, eq(leaguePlans.id, leagueBilling.planId));
  return new Map(rows.map(r => [r.billing.leagueId, { billing: r.billing, planName: r.planName }]));
}
