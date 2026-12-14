// Paying a registration fee. A sign-up with a fee waits to be paid (pending_payment); paying goes
// through the store's checkout (a purchase of kind registration: Stripe's page, or the demo
// checkout where no Stripe key is set). Once the store has the money it calls registrationPaid:
// the sign-up goes to the league, or is approved where the form approves sign-ups by itself. A
// sign-up taken off the waiting list by the office is approved first and paid after.
//
// The store's hook runs once, when the purchase starts; healSignup catches up a payment whose hook
// failed, when the person opens their sign-up.
import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { inTx } from '@/db/actor';
import { purchases, registrationForms, registrations } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { completeDemoCheckout, startRegistrationCheckout } from '@/lib/commerce/checkout';
import { purchaseById } from '@/lib/commerce/purchases';
import { applyCheckoutSession, client } from '@/lib/commerce/stripe-sync';
import { demoPayments } from '@/lib/stripe';
import { emailQuietly, tellOfficeQuietly } from './emails';
import { takenSpots, type FormRow, type SignupRow } from './forms';
import { demoPayPath, signupPath } from './paths';
import { holdsSpot, paymentDue } from './rules';

/**
 * The store has the fee (the purchase is active): the sign-up waiting to be paid goes to the
 * league, or is approved where the form approves sign-ups by itself; one approved from the waiting
 * list is now paid. Safe to call again: a paid sign-up doesn't change.
 */
export async function registrationPaid(purchaseId: number): Promise<SignupRow | null> {
  const p = await purchaseById(purchaseId);
  if (!p || p.kind !== 'registration' || p.status !== 'active') return null;
  const out = await inTx(async tx => {
    const [r] = await tx.select().from(registrations).where(eq(registrations.purchaseId, purchaseId)).limit(1).for('update');
    if (!r) return { row: null, sent: false };
    if (r.paidAt) return { row: r, sent: false };
    const now = new Date();
    const fields: Partial<typeof registrations.$inferInsert> = { paidAt: now, amount: p.amount, currency: p.currency };
    let sent = false;
    if (r.status === 'pending_payment') {
      const [form] = await tx.select({ autoApprove: registrationForms.autoApprove }).from(registrationForms).where(eq(registrationForms.id, r.formId)).limit(1);
      fields.status = form?.autoApprove ? 'approved' : 'submitted';
      if (form?.autoApprove) fields.reviewedAt = now;
      sent = true;
    }
    const [row] = await tx.update(registrations).set(fields).where(eq(registrations.id, r.id)).returning();
    return { row, sent };
  });
  if (!out.row) {
    console.error(`[registration] purchase ${purchaseId} was paid but no sign-up points to it`);
    return null;
  }
  if (out.sent) await tellOfficeQuietly(out.row.id);
  return out.row;
}

/**
 * A sign-up whose payment went through but wasn't recorded on it yet: back from Stripe (with the
 * checkout's id) before Stripe's notice came, or a hook that failed. Returns the sign-up as it is now.
 */
export async function healSignup(r: SignupRow, sessionId?: string | null): Promise<SignupRow> {
  if (r.paidAt || !r.purchaseId) return r;
  if (r.status !== 'pending_payment' && !paymentDue(r)) return r;
  let p = await purchaseById(r.purchaseId);
  if (p && p.status === 'pending' && p.source === 'stripe' && sessionId && p.stripeCheckoutId === sessionId) {
    try {
      p = (await applyCheckoutSession(sessionId)) ?? p;
    } catch (err) {
      console.error('[registration] checkout:', (err as Error).message);
    }
  }
  if (p?.status === 'active') return (await registrationPaid(p.id)) ?? r;
  return r;
}

export type PayStart = { url: string } | { paid: true } | { waitlisted: true } | { error: string };

/**
 * Pay a sign-up's fee: the address of Stripe's checkout page (or the demo checkout's). A checkout
 * already open for the sign-up is picked up, never started twice. A sign-up waiting to pay holds
 * its spot for a while (rules.ts: HOLD_MS); when that time is over and the form filled up
 * meanwhile, it goes on the waiting list instead.
 */
export async function startSignupPayment(
  viewer: Viewer, r: SignupRow, form: FormRow, league: { slug: string; name: string },
  /** the demo checkout's page as the league's site links it (where no Stripe key is set) */
  demoPath = demoPayPath(league.slug, form.slug, r.id),
): Promise<PayStart> {
  if (r.userId !== viewer.id) return { error: 'That registration was not found.' };
  if (r.paidAt) return { paid: true };
  if (r.status !== 'pending_payment' && !paymentDue(r)) return { error: 'This registration has nothing to pay.' };

  if (r.purchaseId) {
    const p = await purchaseById(r.purchaseId);
    if (p?.status === 'active') {
      await registrationPaid(p.id);
      return { paid: true };
    }
    if (p?.status === 'pending' && p.source === 'demo' && demoPayments()) {
      await touch(r.id);
      return { url: demoPath };
    }
    if (p?.status === 'pending' && p.source === 'stripe' && p.stripeCheckoutId) {
      try {
        const s = await client().checkout.sessions.retrieve(p.stripeCheckoutId);
        if (s.status === 'complete') {
          const done = await applyCheckoutSession(s);
          if (done?.status === 'active') {
            await registrationPaid(done.id);
            return { paid: true };
          }
        } else if (s.status === 'open' && s.url) {
          await touch(r.id);
          return { url: s.url };
        }
      } catch (err) {
        console.error('[registration] open checkout:', (err as Error).message);
      }
    }
  }

  if (r.status === 'pending_payment') {
    const kept = await keepSpot(r, form.id);
    if (kept !== 'kept') return kept;
  }

  const start = await startRegistrationCheckout({
    viewer,
    leagueId: r.leagueId,
    label: `${form.title} · ${r.firstName} ${r.lastName}`,
    description: `Registration fee, paid to the ${league.name}`,
    amount: r.amount,
    currency: r.currency,
    registrationId: r.id,
    returnPath: signupPath(league.slug, form.slug, r.id),
    demoPath,
  });
  if ('error' in start) return start;
  await db.update(registrations).set({ purchaseId: start.purchaseId, updatedAt: new Date() }).where(eq(registrations.id, r.id));
  return { url: start.url };
}

/**
 * A sign-up about to be paid keeps its spot: still held, or free again (held anew), or gone to
 * someone else meanwhile (then it goes on the waiting list, and nothing is charged).
 */
async function keepSpot(r: SignupRow, formId: number): Promise<'kept' | { waitlisted: true } | { error: string }> {
  const kept = await inTx(async tx => {
    const [f] = await tx.select({ capacity: registrationForms.capacity }).from(registrationForms).where(eq(registrationForms.id, formId)).for('update');
    const [cur] = await tx.select().from(registrations).where(eq(registrations.id, r.id)).limit(1);
    if (!cur || cur.status !== 'pending_payment') return 'changed';
    if (f?.capacity != null && !holdsSpot(cur) && (await takenSpots(formId, { exceptId: r.id }, tx)) >= f.capacity) {
      await tx.update(registrations).set({ status: 'waitlist' }).where(eq(registrations.id, r.id));
      return 'waitlist';
    }
    await tx.update(registrations).set({ updatedAt: new Date() }).where(eq(registrations.id, r.id));
    return 'kept';
  });
  if (kept === 'changed') return { error: 'This registration changed meanwhile. Reload the page to see where it stands.' };
  if (kept === 'waitlist') {
    await closeCheckout(r.purchaseId);
    await emailQuietly(r.id, 'waitlist');
    await tellOfficeQuietly(r.id);
    return { waitlisted: true };
  }
  return 'kept';
}

/** The demo checkout's pay button for a sign-up: its spot is checked, then the demo purchase completes (no card, no charge). */
export async function payDemoSignup(viewer: Viewer, r: SignupRow): Promise<{ paid: true } | { waitlisted: true } | { error: string }> {
  if (r.userId !== viewer.id || !r.purchaseId) return { error: 'That checkout was not found.' };
  if (r.paidAt) return { paid: true };
  if (r.status !== 'pending_payment' && !paymentDue(r)) return { error: 'This registration has nothing to pay.' };
  if (r.status === 'pending_payment') {
    const kept = await keepSpot(r, r.formId);
    if (kept !== 'kept') return kept;
  }
  const done = await completeDemoCheckout(r.purchaseId, viewer);
  if ('error' in done) return done;
  // the store's hook moved the sign-up along; a second call changes nothing
  await registrationPaid(done.purchase.id);
  return { paid: true };
}

/** The sign-up is being paid now: it keeps holding its spot. */
async function touch(id: number): Promise<void> {
  await db.update(registrations).set({ updatedAt: new Date() }).where(and(eq(registrations.id, id), eq(registrations.status, 'pending_payment')));
}

/** A checkout left open for a sign-up that won't be paid any more (withdrawn, declined, cancelled): it closes. */
export async function closeCheckout(purchaseId: number | null): Promise<void> {
  if (!purchaseId) return;
  const p = await purchaseById(purchaseId);
  if (!p || p.status !== 'pending') return;
  if (p.source === 'stripe' && p.stripeCheckoutId) {
    try {
      await client().checkout.sessions.expire(p.stripeCheckoutId); // Stripe's notice removes the waiting purchase
      return;
    } catch (err) {
      console.error('[registration] close checkout:', (err as Error).message);
    }
  }
  if (p.source === 'demo') await db.delete(purchases).where(and(eq(purchases.id, p.id), eq(purchases.status, 'pending')));
}
