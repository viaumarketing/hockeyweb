// Demo data for league plans, added after the core demo (src/server/demo/seed.ts) in the same
// transaction: the three plans on the pricing page and where each demo league stands, so the
// pricing page, each office's Plan & billing page and the console's League plans have
// something real to show. Every demo league is on Pro, each paid a different way: Great Lakes
// through checkout, Prairie Women's by e-transfer recorded in the console, and Coastal U15 a few
// days from the end of its free trial.
import { inArray } from 'drizzle-orm';
import { leagueBilling, leagueInvoices, leaguePlans, leagues } from '@/db/schema';
import type { DemoContext } from '../context';

const DAY = 86_400_000;

export async function seed({ tx, leagueIds, users }: DemoContext): Promise<void> {
  const plans = await tx.insert(leaguePlans).values([
    {
      slug: 'community', name: 'Community', tagline: 'Everything a small league needs to run its season.',
      description: 'Schedules, live scoring, stats, standings and a league website, for leagues of up to eight teams.',
      amount: 49_000, currency: 'cad', trialDays: 30, features: [], maxTeams: 8, sortOrder: 0, status: 'active',
      highlights: ['League website and office', 'Live scoring console', 'Stats, standings and playoffs', 'Up to 8 teams'],
    },
    {
      slug: 'league', name: 'League', tagline: 'Sell passes, use your own domain, let Claude write the recaps.',
      description: 'Everything in Community for up to sixteen teams, plus the league store, custom domains and game recaps written by Claude.',
      amount: 149_000, currency: 'cad', trialDays: 30, features: ['store', 'domains', 'ai_recaps'], maxTeams: 16, sortOrder: 1,
      status: 'active', highlight: 'Most popular',
      highlights: ['Everything in Community', 'League store: passes and packages', 'Your own domain', 'Recaps written by Claude', 'Up to 16 teams'],
    },
    {
      slug: 'pro', name: 'Pro', tagline: 'Live video and every feature, with no team limit.',
      description: 'Everything in League, plus live and on-demand game video, for any number of teams.',
      amount: 349_000, currency: 'cad', trialDays: 14, features: ['video', 'store', 'domains', 'ai_recaps'], maxTeams: null, sortOrder: 2,
      status: 'active',
      highlights: ['Everything in League', 'Live and on-demand game video', 'Single-game passes', 'No team limit'],
    },
  ]).returning();
  const pro = plans.find(p => p.slug === 'pro')!;
  const names = new Map((await tx.select({ id: leagues.id, name: leagues.name }).from(leagues).where(inArray(leagues.id, leagueIds)))
    .map(l => [l.id, l.name]));
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY);
  const [gljhl, pswl, coastal] = leagueIds;

  await tx.insert(leagueBilling).values([
    {
      leagueId: gljhl, planId: pro.id, status: 'active', source: 'demo', amount: pro.amount, currency: pro.currency,
      currentPeriodEnd: at(200), billingEmail: 'office@gljhl.example.com', billingName: 'Great Lakes JHL office', signupUserId: users.leagueAdminId,
    },
    {
      leagueId: pswl, planId: pro.id, status: 'active', source: 'manual', amount: pro.amount, currency: pro.currency,
      currentPeriodEnd: at(150), billingEmail: 'office@pswl.example.com', billingName: 'Prairie Senior Women’s League',
      note: 'Pays each fall by e-transfer.',
    },
    {
      leagueId: coastal, planId: pro.id, status: 'trialing', source: 'demo', amount: pro.amount, currency: pro.currency,
      currentPeriodEnd: at(6), trialEndsAt: at(6), billingEmail: 'office@coastal-u15.example.com', billingName: 'Coastal U15 AAA League',
    },
  ]);

  await tx.insert(leagueInvoices).values([
    {
      leagueId: gljhl, leagueName: names.get(gljhl) ?? 'Great Lakes JHL', planId: pro.id, kind: 'charge', amount: pro.amount, currency: pro.currency,
      source: 'demo', number: 'DEMO-0001', description: 'Pro · 1 year', periodStart: at(-165), periodEnd: at(200), occurredAt: at(-165),
    },
    {
      leagueId: pswl, leagueName: names.get(pswl) ?? 'Prairie Senior Women’s League', planId: pro.id, kind: 'charge', amount: pro.amount,
      currency: pro.currency, source: 'manual', number: 'ET-0142', description: 'Pro · 1 year, paid by e-transfer',
      periodStart: at(-215), periodEnd: at(150), occurredAt: at(-215), createdBy: users.ownerId,
    },
  ]);
}
