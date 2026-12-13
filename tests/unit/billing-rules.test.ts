// Where a league's plan stands, what it unlocks, and the console's plan checks.
import { describe, expect, it } from 'vitest';
import {
  featuresFor, highlightsFrom, isUpgrade, PLAN_FEATURE_KEYS, planEnd, planProblem, standingOf, teamLimitLabel, type BillingLike, type PlanDraft,
} from '@/lib/billing/rules';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 12);
const at = (days: number) => new Date(NOW + days * DAY);
const row = (v: Partial<BillingLike>): BillingLike => ({
  status: 'active', source: 'stripe', planId: 1, currentPeriodEnd: null, trialEndsAt: null, cancelAtPeriodEnd: false, canceledAt: null, ...v,
});

describe('standingOf', () => {
  it('a league with no plan row has everything', () => {
    expect(standingOf(null, NOW)).toMatchObject({ kind: 'none', officeLocked: false, sitePaused: false });
  });

  it('an unfinished sign-up locks the office and pauses the site', () => {
    expect(standingOf(row({ status: 'pending' }), NOW)).toMatchObject({ kind: 'setup', officeLocked: true, sitePaused: true });
  });

  it('a Stripe subscription renews on its own, and ends when renewal is stopped', () => {
    expect(standingOf(row({ currentPeriodEnd: at(100) }), NOW)).toMatchObject({ kind: 'active', endsAt: null });
    expect(standingOf(row({ currentPeriodEnd: at(100), cancelAtPeriodEnd: true }), NOW)).toMatchObject({ kind: 'ending', endsAt: at(100) });
    // a renewal can arrive a little late: no change for a day or two
    expect(standingOf(row({ currentPeriodEnd: at(-1) }), NOW).kind).toBe('active');
    // a period long gone means the notice was missed: it ended
    expect(standingOf(row({ currentPeriodEnd: at(-5) }), NOW).kind).toBe('grace');
  });

  it('a plan paid outside Stripe runs through its date, then the grace period, then lapses', () => {
    const manual = (end: Date) => row({ source: 'manual', currentPeriodEnd: end });
    expect(standingOf(manual(at(30)), NOW, 14)).toMatchObject({ kind: 'active', endsAt: at(30) });
    const grace = standingOf(manual(at(-3)), NOW, 14);
    expect(grace).toMatchObject({ kind: 'grace', endsAt: at(-3), officeLocked: false, sitePaused: false });
    expect(grace.graceEndsAt).toEqual(at(11));
    expect(standingOf(manual(at(-20)), NOW, 14)).toMatchObject({ kind: 'lapsed', officeLocked: true, sitePaused: true });
    // no grace at all: it lapses the moment it ends
    expect(standingOf(manual(at(-1)), NOW, 0).kind).toBe('lapsed');
  });

  it('a free plan with no end never ends; the demo renews itself', () => {
    expect(standingOf(row({ source: 'comp', currentPeriodEnd: null }), NOW)).toMatchObject({ kind: 'active', endsAt: null });
    expect(standingOf(row({ source: 'demo', currentPeriodEnd: at(-30) }), NOW).kind).toBe('active');
  });

  it('trials, failed renewals and cancelled plans', () => {
    expect(standingOf(row({ status: 'trialing', trialEndsAt: at(5), currentPeriodEnd: at(5) }), NOW)).toMatchObject({ kind: 'trial', endsAt: at(5) });
    expect(standingOf(row({ status: 'past_due', currentPeriodEnd: at(-1) }), NOW).kind).toBe('past_due');
    expect(standingOf(row({ status: 'canceled', currentPeriodEnd: at(10) }), NOW)).toMatchObject({ kind: 'ending', endsAt: at(10) });
    expect(standingOf(row({ status: 'expired', currentPeriodEnd: at(-40) }), NOW).kind).toBe('lapsed');
  });
});

describe('planEnd', () => {
  it('a cancelled plan with no period end counts from when it was cancelled', () => {
    expect(planEnd(row({ status: 'canceled', currentPeriodEnd: null, canceledAt: at(-2) }), NOW)).toEqual(at(-2));
  });
});

describe('what a plan unlocks', () => {
  const plan = { id: 1, features: ['store' as const], maxTeams: 10 };

  it('no plan: every feature and no team limit', () => {
    const f = featuresFor(null, null);
    expect([...f.features].sort()).toEqual([...PLAN_FEATURE_KEYS].sort());
    expect(f.maxTeams).toBeNull();
  });

  it("a plan: its own features and team limit", () => {
    const f = featuresFor({ planId: 1 }, plan);
    expect([...f.features]).toEqual(['store']);
    expect(f.maxTeams).toBe(10);
    expect(teamLimitLabel(10)).toBe('Up to 10 teams');
    expect(teamLimitLabel(null)).toBe('Any number of teams');
  });

  it('a dearer plan is an upgrade', () => {
    expect(isUpgrade({ amount: 49_000 }, { amount: 149_000 })).toBe(true);
    expect(isUpgrade({ amount: 149_000 }, { amount: 49_000 })).toBe(false);
    expect(isUpgrade(null, { amount: 1 })).toBe(true);
  });
});

describe('planProblem', () => {
  const ok: PlanDraft = { name: 'League', slug: 'league', amount: 149_000, currency: 'cad', trialDays: 30, maxTeams: 16, highlights: ['Store'] };

  it('accepts a sound plan', () => {
    expect(planProblem(ok)).toBeNull();
    expect(planProblem({ ...ok, trialDays: null, maxTeams: null })).toBeNull();
  });

  it('names the field that is wrong', () => {
    expect(planProblem({ ...ok, slug: 'Big League' })?.field).toBe('slug');
    expect(planProblem({ ...ok, slug: '-league' })?.field).toBe('slug');
    expect(planProblem({ ...ok, amount: 50 })?.field).toBe('amount');
    expect(planProblem({ ...ok, amount: 20_000_000 })?.field).toBe('amount');
    expect(planProblem({ ...ok, trialDays: 120 })?.field).toBe('trialDays');
    expect(planProblem({ ...ok, maxTeams: 1 })?.field).toBe('maxTeams');
    expect(planProblem({ ...ok, highlights: Array.from({ length: 13 }, (_, i) => `Point ${i}`) })?.field).toBe('highlights');
  });

  it('reads selling points one per line, without bullets', () => {
    expect(highlightsFrom('- Live scoring\r\n\n• Stats \n* Your own domain')).toEqual(['Live scoring', 'Stats', 'Your own domain']);
    expect(highlightsFrom(null)).toEqual([]);
  });
});
