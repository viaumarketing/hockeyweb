// A league's plan and where it stands, for every page that needs to know: the office (its lock
// and banner), the public site (paused or not), and the features a plan includes (video, the
// store, domains, Claude's recaps, the team limit).
import 'server-only';
import { and, count, eq } from 'drizzle-orm';
import { db } from '@/db';
import { leagueBilling, teams } from '@/db/schema';
import type { PlanFeature } from '@/db/schema/types';
import { cached, scopes } from '@/lib/cache';
import { getStoreSettings } from '@/lib/commerce/settings';
import { planById, type PlanRow } from './plans';
import { featuresFor, standingOf, type Standing } from './rules';

export type BillingRow = typeof leagueBilling.$inferSelect;

export function billingRow(leagueId: number): Promise<BillingRow | null> {
  return cached(`billing:${leagueId}`, [scopes.league(leagueId), scopes.platform()], async () => {
    const [row] = await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
    return row ?? null;
  }, 60_000);
}

export interface LeaguePlanState {
  billing: BillingRow | null;
  plan: PlanRow | null;
  standing: Standing;
  features: Set<PlanFeature>;
  maxTeams: number | null;
  has: (f: PlanFeature) => boolean;
}

export async function leaguePlanState(leagueId: number, now = Date.now()): Promise<LeaguePlanState> {
  const billing = await billingRow(leagueId);
  const [plan, store] = await Promise.all([planById(billing?.planId), getStoreSettings()]);
  const standing = standingOf(billing, now, store.planGraceDays);
  const { features, maxTeams } = featuresFor(billing, plan);
  return { billing, plan, standing, features, maxTeams, has: f => features.has(f) };
}

/** Whether the league's plan includes a feature (a league with no plan has everything). */
export async function leagueHas(leagueId: number, feature: PlanFeature): Promise<boolean> {
  return (await leaguePlanState(leagueId)).has(feature);
}

/** The message shown where a plan doesn't include something. */
/** Whether the league may sell (its own packages, single-game passes): its plan has the store and its site is up. */
export async function leagueSells(leagueId: number): Promise<boolean> {
  const s = await leaguePlanState(leagueId);
  return s.has('store') && !s.standing.sitePaused;
}

export function notInPlan(what: string, planName: string | null | undefined): string {
  return planName
    ? `${what} isn't part of the ${planName} plan. Change the league's plan under Plan & billing to use it.`
    : `${what} isn't part of this league's plan.`;
}

/** The league's active teams: what a plan's team limit counts. */
export async function teamsInUse(leagueId: number): Promise<number> {
  const [row] = await db.select({ n: count() }).from(teams).where(and(eq(teams.leagueId, leagueId), eq(teams.active, true)));
  return Number(row?.n) || 0;
}

/** Why the league can't add another active team under its plan, or null. */
export async function teamLimitProblem(leagueId: number): Promise<string | null> {
  const { maxTeams, plan } = await leaguePlanState(leagueId);
  if (!maxTeams) return null;
  if ((await teamsInUse(leagueId)) < maxTeams) return null;
  return `The ${plan?.name ?? "league's"} plan allows ${maxTeams} active teams. Make a team inactive, or move to a bigger plan under Plan & billing.`;
}
