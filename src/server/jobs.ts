// Every kind of background job, registered by importing the module that defines it. The worker
// (src/server/boot.ts, or `npm run worker`) imports this file before it starts.
import { lt } from 'drizzle-orm';
import { db } from '@/db';
import { stripeEvents, userTokens } from '@/db/schema';
import { pruneRateLimits } from '@/lib/auth/rate-limit';
import { pruneSessions } from '@/lib/auth/session';
import { defineJob } from '@/lib/jobs';
import { pruneEmailLog } from '@/lib/mail';
import '@/lib/mail';
import '@/lib/game-events';
import '@/lib/people/reports';
// each module's jobs and game-event listeners
import './tasks/accounts';
import './tasks/billing';
import './tasks/commerce';
import './tasks/office';
import './tasks/people';
import './tasks/scoring';
import './tasks/site';
import './tasks/social';
import './tasks/video';
import '@/lib/draft/on-the-clock';

defineJob({
  name: 'housekeeping',
  cron: '17 * * * *',
  retryLimit: 0,
  async run() {
    await pruneSessions();
    await pruneRateLimits();
    await pruneEmailLog();
    const day = 86_400_000;
    await db.delete(userTokens).where(lt(userTokens.expiresAt, new Date(Date.now() - 7 * day)));
    await db.delete(stripeEvents).where(lt(stripeEvents.receivedAt, new Date(Date.now() - 60 * day)));
  },
});
