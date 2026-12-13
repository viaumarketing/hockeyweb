// Links sent by email: confirm an address, reset a password, sign in, accept an invitation.
// Only a hash of each token is stored, and each works once.
import 'server-only';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { userTokens } from '@/db/schema';
import { hashToken, newToken } from './tokens';

export type UserTokenKind = 'verify' | 'reset' | 'magic' | 'invite';
export type UserTokenRow = typeof userTokens.$inferSelect;

/** How long each kind of link works, in minutes. */
export const TOKEN_TTL_MIN: Record<UserTokenKind, number> = {
  verify: 3 * 24 * 60,
  reset: 60,
  magic: 20,
  invite: 14 * 24 * 60,
};

/** Make a link token; returns the token to put in the link (it is not stored). */
export async function issueUserToken(
  opts: { kind: UserTokenKind; email: string; userId?: number | null; data?: Record<string, unknown>; ttlMin?: number },
  ex: Executor = db,
): Promise<string> {
  const token = newToken();
  await ex.insert(userTokens).values({
    tokenHash: hashToken(token),
    kind: opts.kind,
    email: opts.email.trim().toLowerCase(),
    userId: opts.userId ?? null,
    data: opts.data ?? null,
    expiresAt: new Date(Date.now() + (opts.ttlMin ?? TOKEN_TTL_MIN[opts.kind]) * 60_000),
  });
  return token;
}

/** A link that still works, without using it up (to show a form first). */
export async function peekUserToken(kind: UserTokenKind, token: string | null | undefined): Promise<UserTokenRow | null> {
  if (!token || token.length > 200) return null;
  const [row] = await db.select().from(userTokens).where(and(
    eq(userTokens.tokenHash, hashToken(token)), eq(userTokens.kind, kind),
    isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()),
  )).limit(1);
  return row ?? null;
}

/** Use a link up. Null when it is unknown, used or expired; two clicks at once get it once. */
export async function consumeUserToken(
  kind: UserTokenKind, token: string | null | undefined, ex: Executor = db,
): Promise<UserTokenRow | null> {
  if (!token || token.length > 200) return null;
  const [row] = await ex.update(userTokens).set({ usedAt: new Date() }).where(and(
    eq(userTokens.tokenHash, hashToken(token)), eq(userTokens.kind, kind),
    isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()),
  )).returning();
  return row ?? null;
}

/** Older links of a kind stop working (a new reset link replaces the last one). */
export async function revokeUserTokens(kind: UserTokenKind, email: string, ex: Executor = db): Promise<void> {
  await ex.update(userTokens).set({ usedAt: new Date() }).where(and(
    eq(userTokens.kind, kind), eq(userTokens.email, email.trim().toLowerCase()), isNull(userTokens.usedAt),
  ));
}
