// The office's decisions on a sign-up: approve (and place the player on a team), the waiting list,
// decline (with a message), cancel, refund the fee, and the office's private note. Each runs as
// the admin who made it (the change history records it), then the person gets an email.
import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { rosterEntries, registrations, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { purchaseById } from '@/lib/commerce/purchases';
import { refundPurchase } from '@/lib/commerce/stripe-sync';
import { formatMoney } from '@/lib/money';
import { audited, type Office } from '@/lib/people/context';
import { teamName } from '@/lib/text';
import { emailQuietly, type SignupEmail } from './emails';
import { officeSignup } from './signups';
import { closeCheckout } from './payments';
import { place, planPlacement } from './placement';
import { ALLOWED, paymentDue, statusLabel, type SignupStatus } from './rules';
import type { FormRow, SignupRow } from './forms';

export type ReviewResult = { ok: string; warning?: string } | { error: string; field?: string } | { confirm: string };

const nameOf = (r: Pick<SignupRow, 'firstName' | 'lastName'>) => `${r.firstName} ${r.lastName}`;
const via = (r: Pick<SignupRow, 'formId' | 'id'>) => `registration/${r.formId}/${r.id}`;

async function load(o: Office, formId: number, id: number): Promise<{ r: SignupRow; form: FormRow } | { error: string }> {
  const found = await officeSignup(o.league.id, formId, id);
  return found ?? { error: 'That registration was not found. It may have been deleted with its form.' };
}

const notFrom = (r: SignupRow, what: keyof typeof ALLOWED, verb: string) =>
  ALLOWED[what].includes(r.status as SignupStatus) ? null : `A registration that is “${statusLabel(r.status)}” can’t be ${verb}.`;

/** A placed player stays on the roster when their sign-up is cancelled: the office is told. */
async function stillOnRoster(r: SignupRow): Promise<string> {
  if (!r.teamId || !r.playerId) return '';
  const [t] = await db.select({ city: teams.city, name: teams.name }).from(rosterEntries).innerJoin(teams, eq(teams.id, rosterEntries.teamId))
    .where(and(eq(rosterEntries.playerId, r.playerId), eq(rosterEntries.teamId, r.teamId), inArray(rosterEntries.status, ['active', 'injured', 'suspended', 'ap']))).limit(1);
  return t ? ` ${nameOf(r)} is still on the ${teamName(t)} roster: remove them there if they’re leaving.` : '';
}

export interface ApproveInput {
  /** place on this team (null: approve only) */
  teamId: number | null;
  /** the league's player they are, or a new one */
  player: 'new' | number;
  /** go over the roster limits the league warns about */
  force: boolean;
}

/**
 * Approve a sign-up, and place the player on a team when one is chosen. A sign-up with a fee still
 * to pay (from the waiting list) is approved, and the person gets a link to pay.
 */
export async function approveSignup(o: Office, formId: number, id: number, input: ApproveInput): Promise<ReviewResult> {
  const found = await load(o, formId, id);
  if ('error' in found) return found;
  const { r, form } = found;
  const stop = notFrom(r, 'approve', 'approved');
  if (stop) return { error: stop };
  if (r.status === 'approved' && !input.teamId) return { error: `${nameOf(r)} is already approved. Choose a team to place them on.`, field: 'teamId' };
  if (r.status === 'approved' && r.teamId && input.teamId === r.teamId) return { error: `${nameOf(r)} is already on that team.`, field: 'teamId' };

  const plan = input.teamId ? await planPlacement(o.league, form, r, input.teamId, input.player) : null;
  if (plan && 'error' in plan) return plan;
  if (plan?.problems.length) {
    const what = plan.problems.join('; ');
    if (plan.blocked) return { error: `The ${teamName(plan.team)} roster would go over the league’s limits (${what}). Choose another team, or make room on the roster first.`, field: 'teamId' };
    if (!input.force) return { confirm: `The ${teamName(plan.team)} roster would go over the league’s limits: ${what}.` };
  }

  const now = new Date();
  const updated = await audited(o, via(r), async tx => {
    const playerId = plan ? await place(tx, o.league, plan, r, o.viewer.id) : r.playerId;
    const [row] = await tx.update(registrations).set({
      status: 'approved', reviewedBy: o.viewer.id, reviewedAt: now,
      ...(plan ? { playerId, teamId: plan.team.id } : {}),
    }).where(and(eq(registrations.id, r.id), inArray(registrations.status, [...ALLOWED.approve]))).returning();
    return row ?? null;
  });
  if (!updated) return { error: 'This registration changed meanwhile. Reload the page and try again.' };
  if (plan) invalidateLeague(o.league.id);
  if (r.status !== 'approved') await emailQuietly(r.id, 'approved');
  const placed = plan ? ` and put on the ${teamName(plan.team)} roster${plan.player ? '' : ' as a new player'}` : '';
  const pay = paymentDue(updated) ? ` They got an email with a link to pay the ${formatMoney(updated.amount, updated.currency)} fee.` : '';
  return {
    ok: `${nameOf(r)} approved${placed}.${pay}`,
    warning: plan?.problems.length ? `The roster is over the league’s limits: ${plan.problems.join('; ')}.` : undefined,
  };
}

/** Put a sign-up on the waiting list (the form filled up, or the office isn't ready to decide). */
export async function waitlistSignup(o: Office, formId: number, id: number): Promise<ReviewResult> {
  const found = await load(o, formId, id);
  if ('error' in found) return found;
  const { r } = found;
  const stop = notFrom(r, 'waitlist', 'put on the waiting list');
  if (stop) return { error: stop };
  const row = await setStatus(o, r, 'waitlist', ALLOWED.waitlist);
  if (!row) return { error: 'This registration changed meanwhile. Reload the page and try again.' };
  await emailQuietly(r.id, 'waitlist');
  return { ok: `${nameOf(r)} is on the waiting list.${await stillOnRoster(r)}` };
}

export interface CloseInput {
  /** emailed to the person with the decision */
  message: string | null;
  /** give the fee back */
  refund: boolean;
}

/** Decline a sign-up: the person gets an email, with the office's message. */
export function declineSignup(o: Office, formId: number, id: number, input: CloseInput): Promise<ReviewResult> {
  return close(o, formId, id, 'rejected', input);
}

/** Cancel a sign-up (the person dropped out, or a mistake). */
export function cancelSignup(o: Office, formId: number, id: number, input: CloseInput): Promise<ReviewResult> {
  return close(o, formId, id, 'cancelled', input);
}

async function close(o: Office, formId: number, id: number, to: 'rejected' | 'cancelled', input: CloseInput): Promise<ReviewResult> {
  const found = await load(o, formId, id);
  if ('error' in found) return found;
  const { r } = found;
  const what = to === 'rejected' ? 'decline' : 'cancel';
  const stop = notFrom(r, what, to === 'rejected' ? 'declined' : 'cancelled');
  if (stop) return { error: stop };
  const row = await setStatus(o, r, to, ALLOWED[what]);
  if (!row) return { error: 'This registration changed meanwhile. Reload the page and try again.' };
  if (!r.paidAt) await closeCheckout(r.purchaseId);
  const refund = input.refund && r.paidAt ? await refund_(r) : null;
  await emailQuietly(r.id, (to === 'rejected' ? 'declined' : 'cancelled') satisfies SignupEmail, { message: input.message });
  const done = `${nameOf(r)}’s registration ${to === 'rejected' ? 'declined' : 'cancelled'}.`;
  const roster = await stillOnRoster(r);
  if (refund && 'error' in refund) return { error: `${done} ${refund.error}${roster}` };
  return { ok: `${done}${refund ? ` ${refund.ok}` : ''}${roster}` };
}

/** Give back the fee of a sign-up (already declined or cancelled, or staying). */
export async function refundSignup(o: Office, formId: number, id: number): Promise<ReviewResult> {
  const found = await load(o, formId, id);
  if ('error' in found) return found;
  const { r } = found;
  if (!r.paidAt || !r.purchaseId) return { error: 'This registration has no payment to refund.' };
  const out = await refund_(r);
  return 'error' in out ? out : { ok: out.ok };
}

async function refund_(r: SignupRow): Promise<{ ok: string } | { error: string }> {
  const p = r.purchaseId ? await purchaseById(r.purchaseId) : null;
  if (!p) return { error: 'The payment can’t be found here: refund it in Stripe’s Dashboard.' };
  if (p.status === 'refunded') return { error: 'The fee was already refunded.' };
  try {
    await refundPurchase(p);
  } catch (err) {
    console.error('[registration] refund:', (err as Error).message);
    return { error: 'The refund didn’t go through: refund the payment in Stripe’s Dashboard (Payments, then the payment, then Refund).' };
  }
  return { ok: p.source === 'demo' ? `${formatMoney(p.amount, p.currency)} refunded (demo checkout: no money moved).` : `${formatMoney(p.amount, p.currency)} refunded to their card.` };
}

/** The office's private note on a sign-up (never shown to the person). */
export async function saveSignupNote(o: Office, formId: number, id: number, note: string | null): Promise<ReviewResult> {
  const found = await load(o, formId, id);
  if ('error' in found) return found;
  const { r } = found;
  await audited(o, via(r), tx => tx.update(registrations).set({ note: note?.trim().slice(0, 4000) || null }).where(eq(registrations.id, r.id)));
  return { ok: 'Note saved.' };
}

async function setStatus(o: Office, r: SignupRow, status: SignupStatus, from: readonly SignupStatus[]): Promise<SignupRow | null> {
  return audited(o, via(r), async tx => {
    const [row] = await tx.update(registrations).set({ status, reviewedBy: o.viewer.id, reviewedAt: new Date() })
      .where(and(eq(registrations.id, r.id), inArray(registrations.status, [...from]))).returning();
    return row ?? null;
  });
}
