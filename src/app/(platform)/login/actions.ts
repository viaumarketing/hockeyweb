'use server';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { users } from '@/db/schema';
import { afterSignIn } from '@/lib/accounts/twostep-rule';
import { verifyPassword } from '@/lib/auth/password';
import { safeNext } from '@/lib/auth/next-path';
import { allow, resetLimit } from '@/lib/auth/rate-limit';
import { createSession, markLogin, setSessionCookie } from '@/lib/auth/session';
import { clientIp, userAgent } from '@/lib/auth/viewer';
import type { FormState } from '@/lib/forms';
import { normalizeEmail } from '@/lib/text';

export async function loginAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = normalizeEmail(String(fd.get('email') || ''));
  const password = String(fd.get('password') || '');
  const next = safeNext(fd.get('next'));
  const values = { email };
  if (!email || !password) return { error: 'Enter your email address and password.', values };
  const ip = (await clientIp()) || 'unknown';
  if (!(await allow(`login:ip:${ip}`, 30, 900)) || !(await allow(`login:email:${email}`, 10, 900))) {
    return { error: 'Too many attempts. Wait a few minutes and try again.', values };
  }
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const ok = await verifyPassword(password, user?.passwordHash);
  if (!user || !ok) return { error: 'That email address and password don\'t match an account.', values };
  if (user.disabledAt) return { error: 'This account has been turned off. Contact the platform\'s support.', values };
  // only failed attempts count toward the address's limit: someone signing in on several devices is never locked out
  await resetLimit(`login:email:${email}`);
  const ua = await userAgent();
  if (user.totpEnabledAt) {
    const token = await createSession(user.id, { ip, userAgent: ua, twoStepPending: true });
    await setSessionCookie(token, true);
    redirect(`/two-step?next=${encodeURIComponent(next)}`);
  }
  const token = await createSession(user.id, { ip, userAgent: ua });
  await setSessionCookie(token);
  await markLogin(user.id);
  // a league or the platform may require two-step sign-in of them: set it up first
  redirect(await afterSignIn(user.id, next));
}
