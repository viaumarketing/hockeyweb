// Sessions: a random token in an httpOnly cookie; the database keeps its hash. Sessions last
// 30 days and are extended while used. With BASE_DOMAIN set, the cookie covers every league
// subdomain, so one sign-in works across the platform.
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { db } from '@/db';
import { sessions, users } from '@/db/schema';
import { env } from '@/lib/env';
import { hashToken, newToken } from './tokens';

export const SESSION_COOKIE = 'hw_session';
export const SESSION_DAYS = 30;
const DAY = 86_400_000;

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export function cookieOptions(maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: env.isProd,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSec,
    ...(env.baseDomain ? { domain: `.${env.baseDomain}` } : {}),
  };
}

export async function createSession(userId: number, opts: { ip?: string | null; userAgent?: string | null; twoStepPending?: boolean; impersonatorId?: number } = {}) {
  const token = newToken();
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + (opts.twoStepPending ? 10 * 60_000 : SESSION_DAYS * DAY)),
    lastSeenAt: new Date(),
    ip: opts.ip ?? null,
    userAgent: opts.userAgent?.slice(0, 300) ?? null,
    twoStepPending: !!opts.twoStepPending,
    impersonatorId: opts.impersonatorId ?? null,
  });
  return token;
}

/** Set the session cookie (in a Server Action or Route Handler). */
export async function setSessionCookie(token: string, twoStepPending = false) {
  (await cookies()).set(SESSION_COOKIE, token, cookieOptions(twoStepPending ? 600 : SESSION_DAYS * 86_400));
}

export async function clearSessionCookie() {
  (await cookies()).set(SESSION_COOKIE, '', cookieOptions(0));
}

/** The session and its person for a cookie token, if it's valid. Extends a session in use. */
export async function readSession(token: string | undefined | null): Promise<{ session: SessionRow; user: UserRow } | null> {
  if (!token || token.length > 200) return null;
  const id = hashToken(token);
  const rows = await db.select({ session: sessions, user: users }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  if (!row || row.user.disabledAt) return null;
  // slide the expiry at most once an hour
  const seen = row.session.lastSeenAt?.getTime() ?? 0;
  if (!row.session.twoStepPending && Date.now() - seen > 3_600_000) {
    db.update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * DAY) })
      .where(eq(sessions.id, id))
      .catch(() => {});
  }
  return row;
}

export async function destroySession(token: string | undefined | null) {
  if (token) await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Sign out everywhere else: after a password change or a new two-step setup. */
export async function destroyOtherSessions(userId: number, keepToken?: string | null) {
  if (keepToken) await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, hashToken(keepToken))));
  else await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function pruneSessions() {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

/** Turn a two-step-pending session into a full one, once the code is right. */
export async function completeTwoStep(token: string) {
  await db.update(sessions)
    .set({ twoStepPending: false, expiresAt: new Date(Date.now() + SESSION_DAYS * DAY), lastSeenAt: new Date() })
    .where(eq(sessions.id, hashToken(token)));
  await setSessionCookie(token);
}

export async function markLogin(userId: number) {
  await db.update(users).set({ lastLoginAt: sql`now()` }).where(eq(users.id, userId));
}
