// Start-up, once per server process (src/instrumentation.ts): bring the database schema up to
// date, make sure someone can sign in, optionally load demo leagues, then start the live-update
// listener and the job runner.
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { runMigrations } from '@/db/migrate';
import { leagues, platformSettings, users } from '@/db/schema';
import { hashPassword } from '@/lib/auth/password';
import { hashToken, newToken } from '@/lib/auth/tokens';
import { env } from '@/lib/env';
import { startJobs } from '@/lib/jobs';
import { bus } from '@/lib/live/bus';

const g = globalThis as unknown as { __hwBooted?: Promise<void> };

export function boot(): Promise<void> {
  return (g.__hwBooted ??= run());
}

async function run() {
  const t0 = Date.now();
  if (env.migrateOnStart) {
    await runMigrations();
  }
  await ensureOwner();
  // TWO_STEP_OFF: two-step sign-in off, once, for the accounts it names (an owner locked out)
  if (process.env.TWO_STEP_OFF) {
    const { applyTwoStepOff } = await import('@/lib/accounts/lockout');
    await applyTwoStepOff().catch(err => console.error('[boot] TWO_STEP_OFF:', (err as Error).message));
  }
  if (env.demoData) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(leagues);
    if (n === 0) {
      const { seedDemo } = await import('@/server/demo/seed');
      await seedDemo();
    }
  }
  // DEMO_LEAGUE: a public demo league (no accounts, nothing for sale), loaded once
  if (env.demoLeagues.length) {
    const { seedShowcase } = await import('@/server/demo/seed');
    for (const slug of env.demoLeagues) {
      await seedShowcase(slug).catch(err => console.error(`[demo-league] ${slug}: ${(err as Error).message}`));
    }
  }
  void bus.start().catch(() => {});
  await import('@/server/jobs');
  await startJobs({ worker: env.runWorker });
  console.log(`[boot] ready in ${Date.now() - t0} ms (${env.platformName}, ${env.appUrl})`);
}

/**
 * The first platform owner: from ADMIN_EMAIL / ADMIN_PASSWORD when set; otherwise a one-time setup
 * link is printed in the logs (it works until an owner exists).
 */
export async function ensureOwner(): Promise<void> {
  const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, 'owner')).limit(1);
  if (owner) return;
  if (env.adminEmail && env.adminPassword) {
    const passwordHash = await hashPassword(env.adminPassword);
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, env.adminEmail)).limit(1);
    if (existing) {
      await db.update(users).set({ platformRole: 'owner', emailVerifiedAt: new Date() }).where(eq(users.id, existing.id));
    } else {
      await db.insert(users).values({ email: env.adminEmail, name: 'Platform owner', passwordHash, platformRole: 'owner', emailVerifiedAt: new Date() });
    }
    console.log(`[boot] platform owner account: ${env.adminEmail.replace(/^(.).*@/, '$1…@')}`);
    return;
  }
  const code = newToken(18);
  await db.insert(platformSettings).values({ key: 'setup_code', value: { hash: hashToken(code), at: Date.now() } })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: { hash: hashToken(code), at: Date.now() } } });
  console.log(`\n[boot] No platform owner yet. Create one at:\n  ${env.appUrl}/setup?code=${code}\n(or set ADMIN_EMAIL and ADMIN_PASSWORD and restart)\n`);
}
