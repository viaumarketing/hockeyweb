// A league signs itself up: the person fills in the league's details on /join, the league is made
// (hidden, with them as its admin) and its billing row waits as "pending" while they pay on
// Stripe's checkout page. If they leave before paying, the office opens on Plan & billing with a
// "continue to payment" button; nothing else works until the plan is paid for.
import 'server-only';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { leagueBilling, leagueMembers } from '@/db/schema';
import { displayName, type Viewer } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { invalidate, scopes } from '@/lib/cache';
import { insertLeague, leagueSlugProblem } from '@/lib/commerce/console';
import { keyProblem } from '@/lib/commerce/stripe-sync';
import { env } from '@/lib/env';
import { demoPayments } from '@/lib/stripe';
import { onSale, planById } from './plans';
import { startPlanCheckout } from './stripe';

export interface SignupInput {
  planId: number;
  name: string;
  slug: string;
  shortName: string | null;
  abbreviation: string;
  level: string | null;
  region: string | null;
  country: string | null;
  timezone: string;
  seasonName: string;
  billingName: string | null;
  billingEmail: string;
}

export type SignupResult = { url: string; leagueId: number } | { error: string; field?: string };

/** Whether leagues can sign up and pay here (Stripe works, or the demo checkout is allowed). */
export const signupOpen = () => demoPayments() || (!!env.stripeSecretKey && !keyProblem());

export async function startLeagueSignup(viewer: Viewer, input: SignupInput): Promise<SignupResult> {
  if (!signupOpen()) return { error: "Sign-ups aren't open yet. Write to us and we'll set your league up." };
  if (!(await allow(`league-signup:${viewer.id}`, 5, 86_400))) return { error: "You've started several leagues today. Write to us if you need more." };
  const plan = await planById(input.planId);
  if (!plan || !onSale(plan)) return { error: "That plan isn't available any more. Choose another.", field: 'planId' };
  const slugWhy = await leagueSlugProblem(input.slug);
  if (slugWhy) return { error: slugWhy, field: 'slug' };

  const league = await withActor({ userId: viewer.id, name: displayName(viewer), role: 'signup', via: 'join' }, async tx => {
    const row = await insertLeague(tx, {
      name: input.name, slug: input.slug, shortName: input.shortName, abbreviation: input.abbreviation, level: input.level,
      region: input.region, country: input.country, timezone: input.timezone, seasonName: input.seasonName, seasonStart: null,
      status: 'hidden', listed: true,
    });
    await tx.insert(leagueMembers).values({ leagueId: row.id, userId: viewer.id, role: 'admin', createdBy: viewer.id }).onConflictDoNothing();
    await tx.insert(leagueBilling).values({
      leagueId: row.id, planId: plan.id, status: 'pending', source: demoPayments() ? 'demo' : 'stripe', amount: plan.amount, currency: plan.currency,
      billingEmail: input.billingEmail, billingName: input.billingName, signupUserId: viewer.id,
    });
    return row;
  });
  invalidate(scopes.platform());

  const r = await startPlanCheckout({ leagueId: league.id, planId: plan.id, viewer });
  // the league is made either way: its office opens on Plan & billing until the plan is paid for
  if ('error' in r) return { url: `/office/${league.slug}/billing?err=${encodeURIComponent(r.error)}`, leagueId: league.id };
  return { url: r.url, leagueId: league.id };
}
