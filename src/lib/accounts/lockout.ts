// Help for someone locked out of their account. From the Platform console (a person's page): turn
// off their two-step sign-in, set a new password (signing them out everywhere), or mark their email
// address verified; each is recorded in the change history with the platform admin who did it. And
// at startup, TWO_STEP_OFF turns off two-step sign-in for the accounts it names, once.
import 'server-only';
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { platformSettings, sessions, users } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { hashPassword, passwordProblem } from '@/lib/auth/password';
import { revokeUserTokens } from '@/lib/auth/user-tokens';
import { consoleActor } from '@/lib/commerce/console';
import { normalizeEmail } from '@/lib/text';

export type LockoutOp = 'two-step-off' | 'new-password' | 'verify-email';
type Result = { ok: string } | { error: string };

const TWO_STEP_OFF = { totpSecret: null, totpPending: null, totpEnabledAt: null, totpLastStep: null, totpBackupCodes: null } as const;

/** Who may help whom: not yourself (your own account page asks for your password), and only an owner helps a platform admin. */
async function target(userId: number, viewer: Viewer): Promise<{ id: number; email: string; name: string | null } | { error: string }> {
  if (userId === viewer.id) return { error: 'Use your own account page for your account.' };
  const [u] = await db.select({ id: users.id, email: users.email, name: users.name, role: users.platformRole }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return { error: 'That account was not found.' };
  if (u.role && viewer.platformRole !== 'owner') return { error: 'Only an owner can change a platform admin’s sign-in.' };
  return u;
}

export async function turnOffTwoStepFor(userId: number, viewer: Viewer): Promise<Result> {
  const u = await target(userId, viewer);
  if ('error' in u) return u;
  await withActor(consoleActor(viewer, `console: users/${u.id}/two-step-off`), tx => tx.update(users).set({ ...TWO_STEP_OFF, updatedAt: new Date() }).where(eq(users.id, u.id)));
  return { ok: 'Two-step sign-in is off: they sign in with their password alone, and can set it up again.' };
}

/** A new password from the console: every browser signed in as them is signed out, and unused reset links stop working. */
export async function setPasswordFor(userId: number, password: string, viewer: Viewer): Promise<Result> {
  const u = await target(userId, viewer);
  if ('error' in u) return u;
  const bad = passwordProblem(password, u.email);
  if (bad) return { error: bad };
  const passwordHash = await hashPassword(password);
  await withActor(consoleActor(viewer, `console: users/${u.id}/new-password`), async tx => {
    await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, u.id));
    await tx.delete(sessions).where(eq(sessions.userId, u.id));
    await revokeUserTokens('reset', u.email, tx);
  });
  return { ok: 'New password set: they were signed out everywhere. Give it to them privately, and ask them to change it.' };
}

export async function markEmailVerifiedFor(userId: number, viewer: Viewer): Promise<Result> {
  const u = await target(userId, viewer);
  if ('error' in u) return u;
  await withActor(consoleActor(viewer, `console: users/${u.id}/verify-email`), tx => tx.update(users).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, u.id)));
  return { ok: `${u.email} is marked verified.` };
}

/** The addresses in TWO_STEP_OFF: one, or a comma (or space) separated list. */
export function twoStepOffList(raw: string | undefined): string[] {
  return [...new Set(String(raw ?? '').split(/[\s,;]+/).map(e => normalizeEmail(e)).filter(e => e.includes('@')))].sort();
}

const DONE_KEY = 'two_step_off_done';

/**
 * At startup: TWO_STEP_OFF names accounts whose owners are locked out and no platform admin can get
 * in (an owner who lost their phone). Each listed account gets its two-step sign-in turned off once:
 * the list is remembered, so a restart with the same value changes nothing, while a new value acts
 * again. Logged; recorded in the change history as the platform itself.
 */
export async function applyTwoStepOff(raw = process.env.TWO_STEP_OFF): Promise<string[]> {
  const emails = twoStepOffList(raw);
  if (!emails.length) return [];
  const mark = emails.join(',');
  const [done] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, DONE_KEY)).limit(1);
  if ((done?.value as { list?: string } | null)?.list === mark) return [];
  const changed = await withActor({ userId: 0, name: 'TWO_STEP_OFF', role: 'system', via: 'startup: TWO_STEP_OFF' }, async tx => {
    const rows = await tx.update(users).set({ ...TWO_STEP_OFF, updatedAt: new Date() }).where(inArray(users.email, emails)).returning({ email: users.email });
    const value = { list: mark, at: new Date().toISOString() };
    await tx.insert(platformSettings).values({ key: DONE_KEY, value }).onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: new Date() } });
    return rows.map(r => r.email);
  });
  const missing = emails.filter(e => !changed.includes(e));
  console.warn(`[startup] TWO_STEP_OFF: two-step sign-in turned off for ${changed.length ? changed.join(', ') : 'no account'}`
    + `${missing.length ? ` (no account for ${missing.join(', ')})` : ''}. Remove TWO_STEP_OFF once they're back in.`);
  return changed;
}
