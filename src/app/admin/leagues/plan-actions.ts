'use server';
// A league's plan from the console: put it on a plan without Stripe (free, paid outside Stripe,
// or a trial), record a payment made by e-transfer or cheque, end the plan now, or take the league
// off plans altogether.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { assignPlan, endPlanNow, recordManualPayment, removePlan } from '@/lib/billing/console';
import { parseAmount } from '@/lib/commerce/schemas';
import { zonedToUtc } from '@/lib/dates';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { getLeagueById } from '@/lib/leagues';
import { CURRENCIES } from '@/lib/money';

const back = (id: number) => `/admin/leagues/${id}`;

const money = (label: string, required: boolean) => z.string().trim().optional().transform((v, ctx) => {
  if (!v) {
    if (required) ctx.addIssue({ code: 'custom', message: `Enter ${label}` });
    return null;
  }
  const cents = parseAmount(v);
  if (cents == null) {
    ctx.addIssue({ code: 'custom', message: `Enter ${label} like 1200.00` });
    return z.NEVER;
  }
  return cents;
});

const AssignSchema = z.object({
  kind: z.enum(['comp', 'manual', 'trial']),
  planId: z.string().optional().transform(v => (v && /^\d+$/.test(v) ? Number(v) : null)),
  until: f.optDay(),
  amount: money('the yearly amount', false),
  billingEmail: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  note: f.optional(300),
});

export async function assignPlanAction(leagueId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const league = await getLeagueById(leagueId);
  if (!league) return { ok: false, error: 'That league was not found.' };
  const parsed = parseForm(AssignSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  const until = d.until ? zonedToUtc(d.until, '23:59', league.timezone) : null;
  const r = await assignPlan(leagueId, { kind: d.kind, planId: d.planId, until, amount: d.amount, billingEmail: d.billingEmail, note: d.note }, viewer);
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  redirect(withFlash(back(leagueId), { ok: d.kind === 'comp' ? 'The league is on a free plan.' : d.kind === 'trial' ? 'The league is on a free trial.' : 'The league is on its plan, paid outside Stripe.' }));
}

const PaymentSchema = z.object({
  amount: money('the amount paid', true),
  currency: z.enum(CURRENCIES),
  number: f.optional(60),
  paidThrough: f.optDay(),
  note: f.optional(300),
});

export async function recordPaymentAction(leagueId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const league = await getLeagueById(leagueId);
  if (!league) return { ok: false, error: 'That league was not found.' };
  const parsed = parseForm(PaymentSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  if (!d.paidThrough) return { ok: false, error: 'Give the date it pays through.', fieldErrors: { paidThrough: 'Give the date it pays through' } };
  const r = await recordManualPayment(leagueId, {
    amount: d.amount!, currency: d.currency, number: d.number, paidThrough: zonedToUtc(d.paidThrough, '23:59', league.timezone), note: d.note,
  }, viewer);
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  redirect(withFlash(back(leagueId), { ok: 'Payment recorded. A receipt went to the league.' }));
}

export async function endPlanAction(leagueId: number): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const r = await endPlanNow(leagueId, viewer);
  redirect(withFlash(back(leagueId), 'error' in r ? { err: r.error } : { ok: 'The plan has ended. The grace period has started.' }));
}

export async function removePlanAction(leagueId: number): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const r = await removePlan(leagueId, viewer);
  redirect(withFlash(back(leagueId), 'error' in r ? { err: r.error } : { ok: 'The league is off plans: it has every feature, as before.' }));
}
