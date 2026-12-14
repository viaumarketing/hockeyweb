// Sign-ups. Sending one from the public form: on the waiting list when the form is full, waiting
// to be paid when the form has a fee, else straight to the league (or approved, where the form
// approves sign-ups by itself). A person's own sign-ups, withdrawing one, and the office's list.
// Public sign-ups and payments aren't in the change history (no one in the office made them).
import 'server-only';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { inTx } from '@/db/actor';
import { leagues, payments, purchases, registrationForms, registrations, teams, users } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { shortDate } from '@/lib/commerce/pricing';
import { words } from '@/lib/text';
import { emailQuietly, tellOfficeQuietly, type SignupEmail } from './emails';
import { takenSpots, type FormRow, type SignupRow } from './forms';
import { closeCheckout } from './payments';
import { canWithdraw, formState, isSignupStatus, type SignupDraft, type SignupStatus } from './rules';

/** Sign-ups still in play: the same player can't sign up twice while one of these stands. */
const LIVE: SignupStatus[] = ['pending_payment', 'submitted', 'approved', 'waitlist'];

export type SubmitResult =
  | { ok: true; signup: SignupRow }
  | { ok: false; error: string; existingId?: number };

/**
 * Send a sign-up for a form that takes them now. The form's row is locked while its spots are
 * counted, so two people can't take its last spot at once. A sign-up the same person left at the
 * payment step for the same player is replaced, not doubled.
 */
export async function submitSignup(i: { viewer: Viewer; leagueId: number; formId: number; draft: SignupDraft; tz: string; now?: Date }): Promise<SubmitResult> {
  const now = i.now ?? new Date();
  if (!(await allow(`registration:${i.viewer.id}`, 10, 3600))) {
    return { ok: false, error: 'Too many registrations sent from this account. Wait an hour, then try again.' };
  }
  const d = i.draft;
  const out = await inTx(async (tx): Promise<SubmitResult> => {
    const [form] = await tx.select().from(registrationForms)
      .where(and(eq(registrationForms.id, i.formId), eq(registrationForms.leagueId, i.leagueId))).for('update');
    if (!form) return { ok: false, error: 'This form was not found.' };
    const state = formState(form, now);
    if (state === 'upcoming') return { ok: false, error: `This form takes registrations from ${shortDate(form.opensAt, i.tz)}.` };
    if (state !== 'open') return { ok: false, error: 'This form is closed: it no longer takes registrations.' };

    const mine = await tx.select().from(registrations).where(and(
      eq(registrations.formId, form.id), eq(registrations.userId, i.viewer.id), inArray(registrations.status, LIVE),
    ));
    const name = words(`${d.firstName} ${d.lastName}`);
    const same = mine.find(r => words(`${r.firstName} ${r.lastName}`) === name && (!r.birthdate || !d.birthdate || r.birthdate === d.birthdate));
    if (same && same.status !== 'pending_payment') {
      return { ok: false, error: `${d.firstName} ${d.lastName} is already registered for this form.`, existingId: same.id };
    }

    const taken = await takenSpots(form.id, { now, exceptId: same?.id ?? null }, tx);
    const full = form.capacity != null && taken >= form.capacity;
    const status: SignupStatus = full ? 'waitlist' : form.fee > 0 ? 'pending_payment' : form.autoApprove ? 'approved' : 'submitted';
    const values = {
      email: i.viewer.email, firstName: d.firstName, lastName: d.lastName, birthdate: d.birthdate, position: d.position,
      answers: d.answers, waivers: d.waivers, status, amount: form.fee, currency: form.currency,
      reviewedAt: status === 'approved' ? now : null, updatedAt: now,
    };
    if (same) {
      // left at the payment step: the new answers replace it (a checkout of another amount starts again)
      const [row] = await tx.update(registrations).set({ ...values, purchaseId: same.amount === form.fee ? same.purchaseId : null })
        .where(eq(registrations.id, same.id)).returning();
      return { ok: true, signup: row };
    }
    const [row] = await tx.insert(registrations).values({ ...values, leagueId: form.leagueId, formId: form.id, userId: i.viewer.id }).returning();
    return { ok: true, signup: row };
  });
  if (!out.ok) return out;
  const kind: SignupEmail | null = out.signup.status === 'approved' ? 'approved' : out.signup.status === 'waitlist' ? 'waitlist' : out.signup.status === 'submitted' ? 'received' : null;
  if (kind) {
    await emailQuietly(out.signup.id, kind);
    await tellOfficeQuietly(out.signup.id);
  }
  return out;
}

/** A person's own sign-up for a form (null when it isn't theirs). */
export async function ownSignup(viewer: Viewer, formId: number, id: number | null): Promise<SignupRow | null> {
  if (!id) return null;
  const [row] = await db.select().from(registrations)
    .where(and(eq(registrations.id, id), eq(registrations.formId, formId), eq(registrations.userId, viewer.id))).limit(1);
  return row ?? null;
}

/** The person's live sign-ups for a form (shown above the form: "You registered Alex"). */
export async function signupsFor(viewer: Viewer, formId: number): Promise<SignupRow[]> {
  return db.select().from(registrations)
    .where(and(eq(registrations.formId, formId), eq(registrations.userId, viewer.id), inArray(registrations.status, LIVE)))
    .orderBy(asc(registrations.createdAt));
}

/** The person withdraws a sign-up they haven't paid for (a paid one is the league's to cancel). */
export async function withdrawSignup(viewer: Viewer, r: SignupRow): Promise<{ ok: true } | { error: string }> {
  if (r.userId !== viewer.id) return { error: 'That registration was not found.' };
  if (!canWithdraw(r)) {
    return { error: r.paidAt ? 'The fee is paid, so only the league can cancel this registration. Contact the league.' : 'This registration can no longer be withdrawn.' };
  }
  const [row] = await db.update(registrations).set({ status: 'cancelled' })
    .where(and(eq(registrations.id, r.id), inArray(registrations.status, LIVE), isNull(registrations.paidAt))).returning({ id: registrations.id });
  if (!row) return { error: 'This registration changed meanwhile. Reload the page to see where it stands.' };
  await closeCheckout(r.purchaseId);
  return { ok: true };
}

export interface MySignup {
  id: number;
  status: string;
  firstName: string;
  lastName: string;
  amount: number;
  currency: string;
  paidAt: Date | null;
  createdAt: Date;
  form: { id: number; slug: string; title: string; kind: string };
  league: { id: number; slug: string; name: string; timezone: string };
}

/** Everything a person signed up for, newest first ("My registrations"). */
export async function mySignups(userId: number, limit = 30): Promise<MySignup[]> {
  return db.select({
    id: registrations.id, status: registrations.status, firstName: registrations.firstName, lastName: registrations.lastName,
    amount: registrations.amount, currency: registrations.currency, paidAt: registrations.paidAt, createdAt: registrations.createdAt,
    form: { id: registrationForms.id, slug: registrationForms.slug, title: registrationForms.title, kind: registrationForms.kind },
    league: { id: leagues.id, slug: leagues.slug, name: leagues.name, timezone: leagues.timezone },
  }).from(registrations)
    .innerJoin(registrationForms, eq(registrationForms.id, registrations.formId))
    .innerJoin(leagues, eq(leagues.id, registrations.leagueId))
    .where(eq(registrations.userId, userId))
    .orderBy(desc(registrations.createdAt), desc(registrations.id))
    .limit(limit);
}

// ---------------------------------------------------------------------------------------------
// The office
// ---------------------------------------------------------------------------------------------

export interface SignupFilter {
  status?: string | null;
  q?: string | null;
}

export interface OfficeSignup extends SignupRow {
  team: { id: number; city: string; name: string } | null;
}

function filterWhere(formId: number, f: SignupFilter): SQL | undefined {
  const conds: SQL[] = [eq(registrations.formId, formId)];
  if (f.status && isSignupStatus(f.status)) conds.push(eq(registrations.status, f.status));
  const q = String(f.q ?? '').trim().slice(0, 80);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    conds.push(or(
      ilike(sql`${registrations.firstName} || ' ' || ${registrations.lastName}`, like),
      ilike(registrations.email, like),
      ilike(sql`${registrations.answers}->>'guardian.name'`, like),
    )!);
  }
  return and(...conds);
}

/** A form's sign-ups for the office: oldest first (first come, first served), with the team each was placed on. */
export async function officeSignups(formId: number, f: SignupFilter = {}): Promise<OfficeSignup[]> {
  const rows = await db.select({ r: registrations, team: { id: teams.id, city: teams.city, name: teams.name } })
    .from(registrations).leftJoin(teams, eq(teams.id, registrations.teamId))
    .where(filterWhere(formId, f))
    .orderBy(asc(registrations.createdAt), asc(registrations.id));
  return rows.map(x => ({ ...x.r, team: x.team?.id ? x.team : null }));
}

/** A form's sign-ups counted by status (the filter's numbers). */
export async function signupCounts(formId: number): Promise<Record<string, number>> {
  const rows = await db.select({ status: registrations.status, n: sql<number>`count(*)`.mapWith(Number) })
    .from(registrations).where(eq(registrations.formId, formId)).groupBy(registrations.status);
  return Object.fromEntries(rows.map(r => [r.status, r.n]));
}

/** One sign-up of the league, with its form. */
export async function officeSignup(leagueId: number, formId: number, id: number | null): Promise<{ r: SignupRow; form: FormRow } | null> {
  if (!id) return null;
  const [row] = await db.select({ r: registrations, form: registrationForms }).from(registrations)
    .innerJoin(registrationForms, eq(registrationForms.id, registrations.formId))
    .where(and(eq(registrations.id, id), eq(registrations.formId, formId), eq(registrations.leagueId, leagueId))).limit(1);
  return row ?? null;
}

export interface SignupExtras {
  reviewer: string | null;
  purchase: { id: number; status: string; source: string; amount: number; currency: string } | null;
  payments: { id: number; kind: string; amount: number; currency: string; occurredAt: Date; stripeRef: string | null; description: string | null }[];
  account: { name: string | null; email: string } | null;
}

/** What the office's page of a sign-up shows beside it: who decided, the account, the purchase and its payments. */
export async function signupExtras(r: SignupRow): Promise<SignupExtras> {
  const ids = [r.reviewedBy, r.userId].filter((x): x is number => !!x);
  const [people, purchase, money] = await Promise.all([
    ids.length ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : Promise.resolve([]),
    r.purchaseId
      ? db.select({ id: purchases.id, status: purchases.status, source: purchases.source, amount: purchases.amount, currency: purchases.currency })
        .from(purchases).where(eq(purchases.id, r.purchaseId)).limit(1).then(x => x[0] ?? null)
      : Promise.resolve(null),
    r.purchaseId
      ? db.select({ id: payments.id, kind: payments.kind, amount: payments.amount, currency: payments.currency, occurredAt: payments.occurredAt, stripeRef: payments.stripeRef, description: payments.description })
        .from(payments).where(eq(payments.purchaseId, r.purchaseId)).orderBy(asc(payments.occurredAt))
      : Promise.resolve([]),
  ]);
  const reviewer = people.find(p => p.id === r.reviewedBy);
  const account = people.find(p => p.id === r.userId);
  return {
    reviewer: reviewer ? reviewer.name || reviewer.email : null,
    purchase,
    payments: money,
    account: account ? { name: account.name, email: account.email } : null,
  };
}
