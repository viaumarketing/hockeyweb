// Demo data for the accounts module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { leagueFollows, sessions, users } from '@/db/schema';
import type { DemoContext } from '../context';

export async function seed(ctx: DemoContext): Promise<void> {
  const { tx, users: u, leagueIds } = ctx;
  const day = 86_400_000;
  const now = Date.now();

  // the demo fan gets game-day and final-score emails, and follows a second league as a whole
  await tx.update(users).set({ alertPrefs: { emailGameDay: true, emailFinals: true, emailChanges: true } as Record<string, boolean> })
    .where(eq(users.id, u.fanId));
  if (leagueIds[1]) await tx.insert(leagueFollows).values({ userId: u.fanId, leagueId: leagueIds[1] }).onConflictDoNothing();

  // and was signed in on a phone a couple of days ago (Sign-in & security lists it, and can sign it out)
  const token = Array.from({ length: 4 }, () => Math.floor(ctx.random() * 2 ** 32).toString(36)).join('');
  await tx.insert(sessions).values({
    id: createHash('sha256').update(`demo-session:${token}`).digest('hex'),
    userId: u.fanId,
    createdAt: new Date(now - 9 * day),
    lastSeenAt: new Date(now - 2 * day - 3 * 3_600_000),
    expiresAt: new Date(now + 28 * day),
    ip: '203.0.113.24',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    twoStepPending: false,
  }).onConflictDoNothing();
}
