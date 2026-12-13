'use server';
// Plan & billing in the league office (league admins): start paying for a plan or finish signing
// up, change plan, stop or resume renewal, Stripe's billing page, and who gets the billing emails.
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withActor } from '@/db/actor';
import { leagueBilling } from '@/db/schema';
import { planById } from '@/lib/billing/plans';
import { billingRow } from '@/lib/billing/standing';
import { changeLeaguePlan, leaguePortalUrl, setLeagueRenewal, startPlanCheckout } from '@/lib/billing/stripe';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { env } from '@/lib/env';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { actorFor, officeAdmin, toId as idOf } from '@/lib/office/context';

const back = (slug: string) => `/office/${slug}/billing`;

/** Stripe's checkout page (or the demo's) for a plan: a first payment, a renewal, or a sign-up to finish. */
export async function checkoutAction(slug: string, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const planId = idOf(fd.get('planId'));
  if (!planId) redirect(withFlash(back(o.league.slug), { err: 'Choose a plan.' }));
  const r = await startPlanCheckout({ leagueId: o.league.id, planId, viewer: o.viewer });
  if ('error' in r) redirect(withFlash(back(o.league.slug), { err: r.error }));
  redirect(r.url);
}

export async function changePlanAction(slug: string, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const planId = idOf(fd.get('planId'));
  if (!planId) redirect(withFlash(back(o.league.slug), { err: 'Choose a plan.' }));
  const r = await changeLeaguePlan(o.league.id, planId);
  if ('error' in r) redirect(withFlash(back(o.league.slug), { err: r.error }));
  const plan = await planById(planId);
  redirect(withFlash(back(o.league.slug), {
    ok: r.charged
      ? `The league is on the ${plan?.name ?? 'new'} plan. The difference for the rest of the year was charged to the card on file.`
      : `The league is on the ${plan?.name ?? 'new'} plan.`,
  }));
}

export async function renewalAction(slug: string, renew: boolean): Promise<void> {
  const o = await officeAdmin(slug);
  const r = await setLeagueRenewal(o.league.id, renew);
  if ('error' in r) redirect(withFlash(back(o.league.slug), { err: r.error }));
  redirect(withFlash(back(o.league.slug), {
    ok: renew ? 'Renewal is back on: the plan renews by itself each year.' : "Renewal is off. The plan runs to the end of the year paid for, and nothing more is charged.",
  }));
}

/** Stripe's billing page: the card on file, past invoices, the billing address. */
export async function portalAction(slug: string): Promise<void> {
  const o = await officeAdmin(slug);
  let url: string | null = null;
  try {
    url = await leaguePortalUrl(o.league.id, `${env.appUrl}${back(o.league.slug)}`);
  } catch (err) {
    console.error('[plans] portal:', (err as Error).message);
  }
  if (!url) redirect(withFlash(back(o.league.slug), { err: "Stripe's billing page isn't available right now. Try again in a few minutes." }));
  redirect(url);
}

const ContactSchema = z.object({
  billingEmail: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  billingName: f.optional(120),
});

/** Who the receipts and reminders go to (the league's admins get them too). */
export async function contactAction(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const parsed = parseForm(ContactSchema, fd);
  if (!parsed.ok) return parsed.state;
  if (!(await billingRow(o.league.id))) return { error: 'The league has no plan yet.' };
  await withActor(await actorFor(o, 'billing'), tx =>
    tx.update(leagueBilling).set({ billingEmail: parsed.data.billingEmail, billingName: parsed.data.billingName, updatedAt: new Date() })
      .where(eq(leagueBilling.leagueId, o.league.id)));
  invalidateLeague(o.league.id);
  invalidate(scopes.platform());
  redirect(withFlash(back(o.league.slug), { ok: 'Billing contact saved.' }));
}
