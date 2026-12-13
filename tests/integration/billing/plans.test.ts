// League plans against the database: a league signs up and pays (demo checkout: no Stripe key
// in tests), the console puts leagues on plans by hand, and what a plan allows (teams, the store).
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db';
import { leagueBilling, leagueInvoices, leagueMembers, leaguePlans, leagues, seasons, teams } from '@/db/schema';
import type { PlanFeature } from '@/db/schema/types';
import { assignPlan, endPlanNow, planMetrics, recordManualPayment, removePlan } from '@/lib/billing/console';
import { startLeagueSignup } from '@/lib/billing/signup';
import { leaguePlanState, leagueSells, teamLimitProblem } from '@/lib/billing/standing';
import { completeDemoPlanCheckout } from '@/lib/billing/stripe';
import { clearAllCaches } from '@/lib/cache';
import { storePackages } from '@/lib/commerce/catalog';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { DAY, makeLeague, makePackage, makePrice, makeUser, viewerOf } from '../commerce/fixtures';

const available = await dbAvailable();
const later = (ms: number) => new Date(Date.now() + ms);

async function makePlan(slug: string, v: { amount?: number; features?: PlanFeature[]; maxTeams?: number | null; trialDays?: number | null } = {}) {
  const [row] = await db.insert(leaguePlans).values({
    slug, name: slug[0].toUpperCase() + slug.slice(1), amount: v.amount ?? 149_000, currency: 'cad', status: 'active',
    features: v.features ?? ['store', 'domains', 'ai_recaps'], maxTeams: v.maxTeams ?? null, trialDays: v.trialDays ?? null,
  }).returning();
  return row;
}

const signupInput = (planId: number, slug = 'river-valley') => ({
  planId, name: 'River Valley Hockey League', slug, shortName: 'River Valley', abbreviation: 'RVHL', level: 'Senior', region: 'Ontario',
  country: 'Canada', timezone: 'America/Toronto', seasonName: '2026-27', billingName: 'RVHL office', billingEmail: 'office@rvhl.example.com',
});

describe.skipIf(!available)('league plans', () => {
  beforeEach(async () => {
    await truncateAll();
    clearAllCaches();
  });

  it('a league signs up: hidden, locked until it pays, then on its plan with the signer as admin', async () => {
    const plan = await makePlan('league');
    const u = await makeUser('founder@example.com');
    const r = await startLeagueSignup(viewerOf(u), signupInput(plan.id));
    if (!('url' in r)) throw new Error(r.error);
    const [league] = await db.select().from(leagues).where(eq(leagues.id, r.leagueId));
    expect(league).toMatchObject({ slug: 'river-valley', status: 'hidden' });
    expect(await db.select({ role: leagueMembers.role }).from(leagueMembers).where(eq(leagueMembers.leagueId, league.id))).toEqual([{ role: 'admin' }]);
    expect(await db.select({ name: seasons.name }).from(seasons).where(eq(seasons.leagueId, league.id))).toEqual([{ name: '2026-27' }]);

    const before = await leaguePlanState(league.id);
    expect(before.standing).toMatchObject({ kind: 'setup', officeLocked: true, sitePaused: true });

    const paid = await completeDemoPlanCheckout(league.id, plan.id, u);
    expect(paid).toEqual({ ok: true, slug: 'river-valley' });
    const after = await leaguePlanState(league.id);
    expect(after.standing).toMatchObject({ kind: 'active', officeLocked: false });
    expect(after.plan?.id).toBe(plan.id);
    expect(after.has('store')).toBe(true);
    expect(after.has('video')).toBe(false);
    const inv = await db.select().from(leagueInvoices).where(eq(leagueInvoices.leagueId, league.id));
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ kind: 'charge', amount: 149_000, source: 'demo' });
  });

  it('a plan with a trial starts trialing, with no charge yet', async () => {
    const plan = await makePlan('community', { amount: 49_000, features: [], maxTeams: 8, trialDays: 30 });
    const u = await makeUser('trial@example.com');
    const r = await startLeagueSignup(viewerOf(u), signupInput(plan.id, 'trial-league'));
    if (!('url' in r)) throw new Error(r.error);
    await completeDemoPlanCheckout(r.leagueId, plan.id, u);
    const s = await leaguePlanState(r.leagueId);
    expect(s.standing.kind).toBe('trial');
    expect(Math.round((s.standing.endsAt!.getTime() - Date.now()) / DAY)).toBe(30);
    expect(await db.select().from(leagueInvoices).where(eq(leagueInvoices.leagueId, r.leagueId))).toHaveLength(0);
  });

  it('sign-up refuses a taken address and a plan not on sale', async () => {
    const plan = await makePlan('league');
    const hidden = await makePlan('secret');
    await db.update(leaguePlans).set({ status: 'draft' }).where(eq(leaguePlans.id, hidden.id));
    await makeLeague('taken');
    const v = viewerOf(await makeUser('again@example.com'));
    expect(await startLeagueSignup(v, signupInput(plan.id, 'taken'))).toMatchObject({ field: 'slug' });
    expect(await startLeagueSignup(v, signupInput(hidden.id, 'fresh-league'))).toMatchObject({ field: 'planId' });
  });

  it('the console puts a league on a plan, records a payment, ends it and takes it off plans', async () => {
    const plan = await makePlan('pro', { amount: 349_000, features: ['video', 'store', 'domains', 'ai_recaps'] });
    const league = await makeLeague('manual');
    const admin = viewerOf(await makeUser('owner@example.com'), { platformRole: 'owner' });

    expect((await leaguePlanState(league.id)).standing.kind).toBe('none');
    expect(await assignPlan(league.id, { planId: plan.id, kind: 'manual', until: later(30 * DAY), amount: 300_000, billingEmail: null, note: 'Paid by cheque' }, admin))
      .toEqual({ ok: true });
    const assigned = await leaguePlanState(league.id);
    expect(assigned.standing).toMatchObject({ kind: 'active' });
    expect(assigned.billing).toMatchObject({ source: 'manual', amount: 300_000, note: 'Paid by cheque' });

    const through = later(395 * DAY);
    expect(await recordManualPayment(league.id, { amount: 300_000, currency: 'cad', number: 'CHQ-1', paidThrough: through, note: null }, admin))
      .toEqual({ ok: true });
    expect((await leaguePlanState(league.id)).billing?.currentPeriodEnd?.getTime()).toBe(through.getTime());
    const [inv] = await db.select().from(leagueInvoices).where(eq(leagueInvoices.leagueId, league.id));
    expect(inv).toMatchObject({ kind: 'charge', amount: 300_000, source: 'manual', number: 'CHQ-1' });
    expect(await planMetrics()).toMatchObject({ yearly: 300_000, last365: 300_000 });

    expect(await endPlanNow(league.id, admin)).toEqual({ ok: true });
    // ended today: the grace period keeps everything working for now
    expect((await leaguePlanState(league.id)).standing).toMatchObject({ kind: 'grace', officeLocked: false });

    expect(await removePlan(league.id, admin)).toEqual({ ok: true });
    expect(await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, league.id))).toHaveLength(0);
    expect((await leaguePlanState(league.id)).standing.kind).toBe('none');
  });

  it('a lapsed plan locks the office and pauses the site', async () => {
    const plan = await makePlan('league');
    const league = await makeLeague('lapsed');
    await db.insert(leagueBilling).values({ leagueId: league.id, planId: plan.id, status: 'active', source: 'manual', currentPeriodEnd: later(-60 * DAY) });
    const s = await leaguePlanState(league.id);
    expect(s.standing).toMatchObject({ kind: 'lapsed', officeLocked: true, sitePaused: true });
    expect(await leagueSells(league.id)).toBe(false);
  });

  it("a plan's team limit, and the store only for plans that include it", async () => {
    const small = await makePlan('small', { features: [], maxTeams: 2 });
    const league = await makeLeague('small');
    await db.insert(leagueBilling).values({ leagueId: league.id, planId: small.id, status: 'active', source: 'comp' });
    await db.insert(teams).values([
      { leagueId: league.id, slug: 'a', city: 'Alpha', name: 'Aces', abbr: 'AAA' },
      { leagueId: league.id, slug: 'b', city: 'Beta', name: 'Bears', abbr: 'BBB' },
    ]);
    expect(await teamLimitProblem(league.id)).toMatch(/2/);

    // its own package is off the store while the plan lacks the store, and back once it has it
    const own = await makePackage('small-pass', { ownerLeagueId: league.id });
    await makePrice(own.id);
    expect(await leagueSells(league.id)).toBe(false);
    expect((await storePackages('UTC')).map(p => p.slug)).not.toContain('small-pass');

    await db.update(leaguePlans).set({ features: ['store'], maxTeams: null }).where(eq(leaguePlans.id, small.id));
    clearAllCaches();
    expect(await teamLimitProblem(league.id)).toBeNull();
    expect(await leagueSells(league.id)).toBe(true);
    expect((await storePackages('UTC')).map(p => p.slug)).toContain('small-pass');
  });
});
