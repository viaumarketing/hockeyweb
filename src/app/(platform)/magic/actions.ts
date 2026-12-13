'use server';
import { redirect } from 'next/navigation';
import { sendMagicLink } from '@/lib/accounts/emails';
import { within } from '@/lib/accounts/limits';
import { signIn } from '@/lib/accounts/sessions';
import { twoStepOn } from '@/lib/accounts/twostep';
import { afterSignIn } from '@/lib/accounts/twostep-rule';
import { markVerified, userById, userByEmail } from '@/lib/accounts/users';
import { safeNext } from '@/lib/auth/next-path';
import { consumeUserToken } from '@/lib/auth/user-tokens';
import { clientIp } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';
import { isEmail, normalizeEmail } from '@/lib/text';

/** Ask for a sign-in link. The same answer whether or not the address has an account. */
export async function requestMagicAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = normalizeEmail(String(fd.get('email') || ''));
  const next = safeNext(fd.get('next'), '/my');
  if (!isEmail(email)) return { error: 'Enter the email address you use to sign in.', fieldErrors: { email: 'Enter a valid email address.' }, values: { email } };
  if ((await within('emailIp', (await clientIp()) || 'unknown')) && (await within('emailTo', `magic:${email}`))) {
    const u = await userByEmail(email);
    if (u && !u.disabledAt) await sendMagicLink(u, next === '/my' ? null : next);
  }
  return { ok: true, values: { email } };
}

/** The button on the link's page: opening the link doesn't sign in (mail scanners open links). */
export async function signInWithLinkAction(token: string): Promise<void> {
  const t = await consumeUserToken('magic', token);
  const user = t?.userId ? await userById(t.userId) : null;
  if (!t || !user || user.disabledAt || user.email !== t.email) redirect(withFlash('/magic', { err: 'That sign-in link has expired. Ask for a new one below.' }));
  const next = safeNext((t.data as { next?: string } | null)?.next, '/my');
  // the link came to their inbox, so the address is theirs
  if (!user.emailVerifiedAt) await markVerified(user.id);
  if (twoStepOn(user)) {
    await signIn(user.id, { twoStepPending: true });
    redirect(`/two-step?next=${encodeURIComponent(next)}`);
  }
  await signIn(user.id);
  redirect(await afterSignIn(user.id, next));
}
