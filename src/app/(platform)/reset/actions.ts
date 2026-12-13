'use server';
import { redirect } from 'next/navigation';
import { sendPasswordChanged } from '@/lib/accounts/emails';
import { newPasswordProblem } from '@/lib/accounts/password-strength';
import { signIn } from '@/lib/accounts/sessions';
import { twoStepOn } from '@/lib/accounts/twostep';
import { markVerified, setPassword, userById } from '@/lib/accounts/users';
import { destroyOtherSessions } from '@/lib/auth/session';
import { consumeUserToken, peekUserToken } from '@/lib/auth/user-tokens';
import { type FormState, withFlash } from '@/lib/forms';

export async function resetAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const token = String(fd.get('token') || '');
  const password = String(fd.get('password') || '');
  const peek = await peekUserToken('reset', token);
  const user = peek?.userId ? await userById(peek.userId) : null;
  if (!peek || !user || user.disabledAt || user.email !== peek.email) return { error: 'expired' };
  const bad = newPasswordProblem(password, { email: user.email, name: user.name });
  if (bad) return { fieldErrors: { password: bad } };
  // used up now: a second click of the button, or the link opened twice, gets "expired"
  if (!(await consumeUserToken('reset', token))) return { error: 'expired' };
  await setPassword(user.id, password);
  // the link came to their inbox, so the address is theirs
  if (!user.emailVerifiedAt) await markVerified(user.id);
  // everywhere signed in with the old password is signed out
  await destroyOtherSessions(user.id);
  await sendPasswordChanged(user);
  // with two-step sign-in, the emailed link is only one step: they sign in with the new password and a code
  if (twoStepOn(user)) redirect(withFlash('/login', { ok: 'Your new password is set. Sign in with it and a code from your app.' }));
  await signIn(user.id);
  redirect(withFlash('/my', { ok: 'Your new password is set, and you are signed in.' }));
}
