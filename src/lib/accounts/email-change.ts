// A move to a new email address waits for the link sent to that address (a 'verify' link that
// remembers where the account was moving from).
import 'server-only';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { userTokens } from '@/db/schema';

const isChange = sql`(${userTokens.data}->>'change')::boolean is true`;

/** The new address waiting to be confirmed, if any. */
export async function pendingEmailChange(userId: number): Promise<{ email: string; at: Date } | null> {
  const [t] = await db.select({ email: userTokens.email, at: userTokens.createdAt }).from(userTokens)
    .where(and(eq(userTokens.userId, userId), eq(userTokens.kind, 'verify'), isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()), isChange))
    .orderBy(desc(userTokens.createdAt)).limit(1);
  return t ?? null;
}

/** Links to move this account stop working (a new request replaces them, or it's cancelled). */
export async function cancelEmailChange(userId: number): Promise<void> {
  await db.update(userTokens).set({ usedAt: new Date() })
    .where(and(eq(userTokens.userId, userId), eq(userTokens.kind, 'verify'), isNull(userTokens.usedAt), isChange));
}
