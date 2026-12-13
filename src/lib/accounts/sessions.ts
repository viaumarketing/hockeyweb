// Signing in from the account pages (sign-up, links, two-step), and the list of signed-in browsers
// on the security page. A change to how someone signs in (password, two-step) gives this browser a
// new session and signs every other one out.
import 'server-only';
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { db } from '@/db';
import { sessions } from '@/db/schema';
import { createSession, destroyOtherSessions, markLogin, setSessionCookie } from '@/lib/auth/session';
import { hashToken } from '@/lib/auth/tokens';
import { clientIp, getSession, userAgent } from '@/lib/auth/viewer';

/** Sign this browser in (in a server action). A two-step sign-in waits for its code. */
export async function signIn(userId: number, opts: { twoStepPending?: boolean } = {}): Promise<string> {
  const token = await createSession(userId, { ip: await clientIp(), userAgent: await userAgent(), twoStepPending: !!opts.twoStepPending });
  await setSessionCookie(token, !!opts.twoStepPending);
  if (!opts.twoStepPending) await markLogin(userId);
  return token;
}

/** A new session for this browser; every other session of the person ends. */
export async function rotateSession(userId: number): Promise<void> {
  const token = await signIn(userId);
  await destroyOtherSessions(userId, token);
}

export interface SessionInfo {
  id: string;
  current: boolean;
  device: string;
  ip: string | null;
  createdAt: Date;
  lastSeenAt: Date | null;
}

/** "Chrome on Mac", from a browser's User-Agent, so a person can tell their devices apart. */
export function deviceName(ua: string | null | undefined): string {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge' : /SamsungBrowser/.test(s) ? 'Samsung Internet' : /OPR\/|Opera/.test(s) ? 'Opera'
    : /Firefox\/|FxiOS/.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : s ? 'A browser' : 'Unknown browser';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

/** The person's signed-in browsers, this one first. */
export async function listSessions(userId: number): Promise<SessionInfo[]> {
  const cur = await getSession();
  const rows = await db.select().from(sessions)
    .where(and(eq(sessions.userId, userId), eq(sessions.twoStepPending, false), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastSeenAt));
  return rows.map(r => ({
    id: r.id,
    current: !!cur && cur.session.id === r.id,
    device: deviceName(r.userAgent),
    ip: r.ip,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
  })).sort((a, b) => Number(b.current) - Number(a.current));
}

/** Sign one browser out (not this one: that is the Sign out button). */
export async function revokeSession(userId: number, sessionId: string): Promise<boolean> {
  const cur = await getSession();
  if (cur && cur.session.id === sessionId) return false;
  const gone = await db.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId))).returning({ id: sessions.id });
  return gone.length > 0;
}

/** Sign out every browser but this one. Returns how many were signed out. */
export async function revokeOtherSessions(userId: number): Promise<number> {
  const cur = await getSession();
  const where = cur ? and(eq(sessions.userId, userId), ne(sessions.id, cur.session.id)) : eq(sessions.userId, userId);
  const gone = await db.delete(sessions).where(where).returning({ id: sessions.id });
  return gone.length;
}

/** The hash a session is stored under, for a cookie token. */
export const sessionIdOf = (token: string) => hashToken(token);
