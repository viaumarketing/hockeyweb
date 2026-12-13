// Accounts: creating one, confirming its address, a new password, a new address, deleting it.
// Sign-in sessions are in sessions.ts, two-step sign-in in twostep.ts.
import 'server-only';
import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '@/db';
import { leagueMembers, purchases, users } from '@/db/schema';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { consumeUserToken, revokeUserTokens, type UserTokenRow } from '@/lib/auth/user-tokens';
import { normalizeEmail } from '@/lib/text';
import { sendEmailChanged } from './emails';
import { within } from './limits';

export type UserRow = typeof users.$inferSelect;

export async function userById(id: number): Promise<UserRow | null> {
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return u ?? null;
}

export async function userByEmail(email: string): Promise<UserRow | null> {
  const e = normalizeEmail(email);
  if (!e) return null;
  const [u] = await db.select().from(users).where(eq(users.email, e)).limit(1);
  return u ?? null;
}

/** A new account, or null when the address already has one (also when taken a moment ago). */
export async function createAccount(input: { email: string; name?: string | null; password: string; verified?: boolean; platformRole?: 'owner' | null }): Promise<UserRow | null> {
  const passwordHash = await hashPassword(input.password);
  const [u] = await db.insert(users).values({
    email: normalizeEmail(input.email),
    name: input.name?.trim() || null,
    passwordHash,
    emailVerifiedAt: input.verified ? new Date() : null,
    platformRole: input.platformRole ?? null,
  }).onConflictDoNothing().returning();
  return u ?? null;
}

/** A new password: older reset links stop working. */
export async function setPassword(userId: number, password: string): Promise<void> {
  const passwordHash = await hashPassword(password);
  const [u] = await db.update(users).set({ passwordHash }).where(eq(users.id, userId)).returning({ email: users.email });
  if (u) await revokeUserTokens('reset', u.email);
}

export async function markVerified(userId: number): Promise<void> {
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, userId)));
}

/**
 * The person's current password, for changes that could lock them out (address, password, two-step,
 * deleting). Tries are limited, so a borrowed signed-in browser can't be used to guess it.
 * Returns the problem, or null when it's right.
 */
export async function checkCurrentPassword(user: Pick<UserRow, 'id' | 'passwordHash'>, password: string): Promise<string | null> {
  if (!user.passwordHash) return null; // an account that signs in by email links only
  if (!(await within('confirm', user.id))) return 'Too many tries. Wait 15 minutes, then try again.';
  return (await verifyPassword(password, user.passwordHash)) ? null : 'Your current password is not right.';
}

/**
 * What an email link to confirm an address does: confirms a new account's address, or moves the
 * account to a new one. The link must have gone to the address the account has now (or, for a
 * move, been asked for from the address it has now), so an old link can't undo a later change.
 */
export type ConfirmResult =
  | { ok: true; kind: 'verified' | 'changed'; user: UserRow }
  | { ok: false; reason: 'invalid' | 'taken' };

export async function confirmEmailToken(token: string | null | undefined): Promise<ConfirmResult> {
  const t: UserTokenRow | null = await consumeUserToken('verify', token);
  if (!t || !t.userId) return { ok: false, reason: 'invalid' };
  const user = await userById(t.userId);
  if (!user || user.disabledAt) return { ok: false, reason: 'invalid' };
  const data = (t.data || {}) as { change?: boolean; from?: string };
  if (!data.change) {
    if (normalizeEmail(user.email) !== normalizeEmail(t.email)) return { ok: false, reason: 'invalid' };
    if (!user.emailVerifiedAt) await markVerified(user.id);
    return { ok: true, kind: 'verified', user: { ...user, emailVerifiedAt: user.emailVerifiedAt ?? new Date() } };
  }
  // a move to a new address
  if (!data.from || normalizeEmail(user.email) !== normalizeEmail(data.from)) return { ok: false, reason: 'invalid' };
  const newEmail = normalizeEmail(t.email);
  const [other] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, newEmail), ne(users.id, user.id))).limit(1);
  if (other) return { ok: false, reason: 'taken' };
  let moved: UserRow | undefined;
  try {
    [moved] = await db.update(users).set({ email: newEmail, emailVerifiedAt: new Date() })
      .where(and(eq(users.id, user.id), eq(users.email, user.email))).returning();
  } catch {
    return { ok: false, reason: 'taken' }; // taken a moment ago (the unique index)
  }
  if (!moved) return { ok: false, reason: 'invalid' };
  // links sent to the old address stop working
  for (const kind of ['reset', 'magic', 'verify'] as const) await revokeUserTokens(kind, user.email);
  await sendEmailChanged(user.email, moved);
  return { ok: true, kind: 'changed', user: moved };
}

export async function updateProfile(userId: number, p: { name: string | null; timezone: string | null }): Promise<void> {
  await db.update(users).set({ name: p.name?.trim() || null, timezone: p.timezone || null }).where(eq(users.id, userId));
}

export async function setAvatar(userId: number, key: string | null): Promise<void> {
  await db.update(users).set({ avatarKey: key }).where(eq(users.id, userId));
}

/** Why an account can't be deleted by its owner right now, or null. */
export async function deletionBlocker(user: Pick<UserRow, 'id' | 'platformRole'>): Promise<string | null> {
  if (user.platformRole) return "The platform's owners and admins can't delete their own account. Another owner can remove it.";
  const [staff] = await db.select({ leagueId: leagueMembers.leagueId }).from(leagueMembers).where(eq(leagueMembers.userId, user.id)).limit(1);
  if (staff) return 'You are on the staff of a league. Ask its office to remove you first.';
  // a subscription that would renew: it is stopped first, so nobody is charged for an account that's gone
  const [renewing] = await db.select({ id: purchases.id }).from(purchases).where(and(
    eq(purchases.userId, user.id), eq(purchases.kind, 'subscription'), inArray(purchases.status, ['active', 'trialing', 'past_due']),
    eq(purchases.cancelAtPeriodEnd, false), isNotNull(purchases.stripeSubscriptionId),
  )).limit(1);
  if (renewing) return 'You have a subscription that renews. Cancel it under Packages & passes first, then delete your account.';
  return null;
}

/**
 * Delete an account. Purchases and payments stay for the sales records (they keep the buyer's
 * email, and lose the link to the account); follows, sessions and links go with it.
 */
export async function deleteAccount(userId: number): Promise<void> {
  await db.delete(users).where(eq(users.id, userId));
}
