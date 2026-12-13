// Background jobs of the commerce module. src/server/jobs.ts imports this file.
//  stripe.event        one verified Stripe notice (queued by /api/stripe/webhook), retried on failure
//  commerce.reconcile  every 10 minutes: checks subscriptions with Stripe when a notice may have been
//                      missed, renews demo subscriptions, ends passes that ran out and clears
//                      abandoned checkouts
import type Stripe from 'stripe';
import { processStoredEvent, reconcile } from '@/lib/commerce/stripe-sync';
import { defineJob } from '@/lib/jobs';

defineJob<{ event: Stripe.Event }>({
  name: 'stripe.event',
  concurrency: 4,
  retryLimit: 5,
  retryDelaySec: 60,
  async run({ event }) {
    await processStoredEvent(event);
  },
});

defineJob({
  name: 'commerce.reconcile',
  cron: '*/10 * * * *',
  retryLimit: 0,
  expireInSec: 9 * 60,
  async run() {
    const r = await reconcile();
    if (r.synced || r.cleaned || r.renewedDemo || r.expired) console.log('[commerce] reconcile', r);
  },
});
