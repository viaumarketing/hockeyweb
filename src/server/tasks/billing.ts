// Background jobs of league plans. src/server/jobs.ts imports this file.
//  plans.reconcile  every 10 minutes: subscriptions at their renewal checked with Stripe (in case a
//                   notice was missed), plans paid outside Stripe that ran out, demo renewals
//  plans.notices    every morning: a free trial ending in 3 days, a renewal (or a plan paid outside
//                   Stripe running out) in 30 days, a plan that just ended (the grace period starts)
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { leagueBilling } from '@/db/schema';
import { planEnded, renewalNotice, trialEnding } from '@/lib/billing/emails';
import { standingOf } from '@/lib/billing/rules';
import { reconcileLeaguePlans } from '@/lib/billing/stripe';
import { getStoreSettings } from '@/lib/commerce/settings';
import { defineJob } from '@/lib/jobs';

const DAY = 86_400_000;
const same = (a: Date | null, b: Date | null) => !!a && !!b && Math.abs(a.getTime() - b.getTime()) < 60_000;

defineJob({
  name: 'plans.reconcile',
  cron: '*/10 * * * *',
  retryLimit: 0,
  expireInSec: 9 * 60,
  async run() {
    const r = await reconcileLeaguePlans();
    if (r.synced || r.expired || r.renewedDemo) console.log('[plans] reconcile', r);
  },
});

/** The morning's plan emails, each sent once (the billing row remembers what it was sent for). */
export async function sendPlanNotices(now = Date.now()): Promise<{ trial: number; renewal: number; ended: number }> {
  const out = { trial: 0, renewal: 0, ended: 0 };
  const { planGraceDays } = await getStoreSettings();
  const rows = await db.select().from(leagueBilling).where(inArray(leagueBilling.status, ['trialing', 'active', 'past_due', 'canceled', 'expired']));
  for (const b of rows) {
    const s = standingOf(b, now, planGraceDays);
    const set: Partial<typeof leagueBilling.$inferInsert> = {};
    if (b.status === 'trialing' && b.trialEndsAt && b.trialEndsAt.getTime() > now && b.trialEndsAt.getTime() - now <= 3 * DAY && !same(b.trialNoticeFor, b.trialEndsAt)) {
      if (await trialEnding(b.leagueId)) out.trial++;
      set.trialNoticeFor = b.trialEndsAt;
    } else if (['active', 'past_due'].includes(b.status) && !b.cancelAtPeriodEnd && b.currentPeriodEnd
      && b.currentPeriodEnd.getTime() > now && b.currentPeriodEnd.getTime() - now <= 30 * DAY && !same(b.renewalNoticeFor, b.currentPeriodEnd)) {
      if (await renewalNotice(b.leagueId)) out.renewal++;
      set.renewalNoticeFor = b.currentPeriodEnd;
    }
    if (s.kind === 'grace' && s.endsAt && s.graceEndsAt && !same(b.lapseNoticeFor, s.endsAt)) {
      if (await planEnded(b.leagueId, s.graceEndsAt)) out.ended++;
      set.lapseNoticeFor = s.endsAt;
    }
    if (Object.keys(set).length) await db.update(leagueBilling).set(set).where(eq(leagueBilling.leagueId, b.leagueId));
  }
  return out;
}

defineJob({
  name: 'plans.notices',
  cron: '7 14 * * *',
  retryLimit: 1,
  async run() {
    const r = await sendPlanNotices();
    if (r.trial || r.renewal || r.ended) console.log('[plans] notices', r);
  },
});
