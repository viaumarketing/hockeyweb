// First run: with no platform owner and no ADMIN_EMAIL/ADMIN_PASSWORD, boot.ts prints a one-time
// link (/setup?code=...) and keeps the code's hash in platform_settings. The link makes the first
// owner; using it deletes the code, and it never works once there is an owner.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { platformSettings, users } from '@/db/schema';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { hashToken, safeEqual } from '@/lib/auth/tokens';
import { normalizeEmail } from '@/lib/text';
import type { UserRow } from './users';

export async function hasOwner(): Promise<boolean> {
  const [o] = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, 'owner')).limit(1);
  return !!o;
}

async function storedHash(): Promise<string | null> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, 'setup_code')).limit(1);
  const h = (row?.value as { hash?: unknown } | undefined)?.hash;
  return typeof h === 'string' ? h : null;
}

/** Whether a setup code is the current one (and there is still no owner). */
export async function setupCodeValid(code: string | null | undefined): Promise<boolean> {
  const c = String(code || '');
  if (!c || c.length > 100) return false;
  const h = await storedHash();
  if (!h || !safeEqual(h, hashToken(c))) return false;
  return !(await hasOwner());
}

export type SetupResult = { ok: true; user: UserRow; promoted: boolean } | { ok: false; error: string; field?: 'email' | 'password' | 'code' };

/**
 * Make the owner: a new account, or an existing one (its own password proves it's theirs). The
 * code is used up in the same transaction, so two people with the link can't both become owner.
 */
export async function createOwner(input: { code: string; name: string | null; email: string; password: string }): Promise<SetupResult> {
  const email = normalizeEmail(input.email);
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing && !(await verifyPassword(input.password, existing.passwordHash))) {
    return { ok: false, field: 'password', error: 'This address already has an account. Type that account\'s password to make it the owner.' };
  }
  const passwordHash = existing ? null : await hashPassword(input.password);
  return db.transaction(async tx => {
    const used = await tx.delete(platformSettings).where(and(
      eq(platformSettings.key, 'setup_code'), sql`${platformSettings.value}->>'hash' = ${hashToken(input.code)}`,
    )).returning({ key: platformSettings.key });
    if (!used.length) return { ok: false, field: 'code', error: 'This setup link was used already, or the server made a new one. Use the newest link from the log.' } as const;
    const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.platformRole, 'owner')).limit(1);
    if (owner) return { ok: false, field: 'code', error: 'The platform already has an owner. Sign in instead.' } as const;
    if (existing) {
      const [u] = await tx.update(users).set({ platformRole: 'owner', emailVerifiedAt: existing.emailVerifiedAt ?? new Date(), disabledAt: null })
        .where(eq(users.id, existing.id)).returning();
      return { ok: true, user: u, promoted: true } as const;
    }
    const [u] = await tx.insert(users).values({
      email, name: input.name?.trim() || null, passwordHash, platformRole: 'owner', emailVerifiedAt: new Date(),
    }).returning();
    return { ok: true, user: u, promoted: false } as const;
  });
}
