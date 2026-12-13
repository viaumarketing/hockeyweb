// League plans in the database: the console's list, the pricing page, and saving a plan.
import 'server-only';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { leagueBilling, leaguePlans } from '@/db/schema';
import type { PlanFeature } from '@/db/schema/types';
import { cached, invalidate, scopes } from '@/lib/cache';
import { PLAN_FEATURE_KEYS, planProblem } from './rules';

export type PlanRow = typeof leaguePlans.$inferSelect;

export interface PlanInput {
  name: string;
  slug: string;
  tagline: string | null;
  description: string | null;
  amount: number;
  currency: string;
  trialDays: number | null;
  features: string[];
  maxTeams: number | null;
  highlights: string[];
  status: 'draft' | 'active' | 'archived';
  visibility: 'public' | 'unlisted';
  highlight: string | null;
  sortOrder: number;
}

/** Every plan, for the console (archived last). */
export async function allPlans(): Promise<(PlanRow & { leagues: number })[]> {
  const rows = await db.select({
    plan: leaguePlans,
    leagues: sql<number>`(select count(*)::int from ${leagueBilling} b where b.plan_id = ${leaguePlans.id} and b.status <> 'pending')`,
  }).from(leaguePlans).orderBy(sql`${leaguePlans.status} = 'archived'`, asc(leaguePlans.sortOrder), asc(leaguePlans.amount));
  return rows.map(r => ({ ...r.plan, leagues: Number(r.leagues) || 0 }));
}

/** The plans on the pricing page: active and public, cheapest first unless ordered. */
export function publicPlans(): Promise<PlanRow[]> {
  return cached('plans:public', [scopes.platform()], () =>
    db.select().from(leaguePlans)
      .where(and(eq(leaguePlans.status, 'active'), eq(leaguePlans.visibility, 'public')))
      .orderBy(asc(leaguePlans.sortOrder), asc(leaguePlans.amount)), 60_000);
}

/** Plans a league can move to from its billing page: on sale, plus the one it has. */
export async function plansForLeague(currentPlanId: number | null): Promise<PlanRow[]> {
  const rows = await db.select().from(leaguePlans)
    .where(sql`(${leaguePlans.status} = 'active' and ${leaguePlans.visibility} = 'public')${currentPlanId ? sql` or ${leaguePlans.id} = ${currentPlanId}` : sql``}`)
    .orderBy(asc(leaguePlans.sortOrder), asc(leaguePlans.amount));
  return rows;
}

export function planById(id: number | null | undefined): Promise<PlanRow | null> {
  if (!id || !Number.isInteger(id)) return Promise.resolve(null);
  return cached(`plan:${id}`, [scopes.platform()], async () => {
    const [row] = await db.select().from(leaguePlans).where(eq(leaguePlans.id, id)).limit(1);
    return row ?? null;
  }, 60_000);
}

export async function planBySlug(slug: string): Promise<PlanRow | null> {
  const s = String(slug || '').toLowerCase();
  if (!/^[a-z0-9-]{1,60}$/.test(s)) return null;
  const [row] = await db.select().from(leaguePlans).where(eq(leaguePlans.slug, s)).limit(1);
  return row ?? null;
}

/** A plan a league can sign up for or move to: active (public, or unlisted by its link). */
export const onSale = (p: PlanRow | null): boolean => !!p && p.status === 'active';

/** Create (id null) or update a plan. */
export async function savePlan(id: number | null, input: PlanInput, actor?: Actor): Promise<{ id: number } | { error: string; field?: string }> {
  const features = input.features.filter((f): f is PlanFeature => (PLAN_FEATURE_KEYS as string[]).includes(f));
  const why = planProblem(input);
  if (why) return why;
  const [taken] = await db.select({ id: leaguePlans.id }).from(leaguePlans)
    .where(id ? and(eq(leaguePlans.slug, input.slug), ne(leaguePlans.id, id)) : eq(leaguePlans.slug, input.slug)).limit(1);
  if (taken) return { error: 'Another plan already has that address.', field: 'slug' };
  const values = {
    name: input.name, slug: input.slug, tagline: input.tagline, description: input.description, amount: input.amount,
    currency: input.currency, trialDays: input.trialDays, features, maxTeams: input.maxTeams, highlights: input.highlights,
    status: input.status, visibility: input.visibility, highlight: input.highlight, sortOrder: input.sortOrder,
  };
  const write = async (tx: Tx) => {
    if (id) {
      const [row] = await tx.update(leaguePlans).set({ ...values, updatedAt: new Date() }).where(eq(leaguePlans.id, id)).returning({ id: leaguePlans.id });
      return row?.id ?? null;
    }
    const [row] = await tx.insert(leaguePlans).values(values).returning({ id: leaguePlans.id });
    return row.id;
  };
  const planId = actor ? await withActor(actor, write) : await db.transaction(write);
  if (!planId) return { error: 'That plan was not found.' };
  invalidate(scopes.platform());
  return { id: planId };
}
