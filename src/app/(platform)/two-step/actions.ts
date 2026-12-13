'use server';
import { redirect } from 'next/navigation';
import { sendTwoStepWarning } from '@/lib/accounts/emails';
import { within } from '@/lib/accounts/limits';
import { SIGN_IN_TRIES, twoStepOn, verifySecondStep } from '@/lib/accounts/twostep';
import { safeNext } from '@/lib/auth/next-path';
import { allow, attempts, resetLimit } from '@/lib/auth/rate-limit';
import { clearSessionCookie, completeTwoStep, destroySession, markLogin } from '@/lib/auth/session';
import { getSession } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';

const DAY = 86_400;
const triesKey = (sessionId: string) => `acct:2fa:${sessionId}`;

/** The code step of a sign-in: the app's code or a backup code turns the waiting session into a real one. */
export async function twoStepAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const next = safeNext(fd.get('next'));
  const s = await getSession();
  if (!s) redirect(withFlash(`/login?next=${encodeURIComponent(next)}`, { err: 'Your sign-in timed out. Sign in again.' }));
  if (!s.session.twoStepPending) redirect(next); // finished in another tab
  const user = s.user;
  if (!twoStepOn(user)) {
    // turned off since the password was checked: nothing more to ask
    await completeTwoStep(s.token);
    await markLogin(user.id);
    redirect(next);
  }
  const code = String(fd.get('code') || '').trim().slice(0, 40);
  const backupMode = fd.get('mode') === 'backup';
  if (!code) return { error: backupMode ? 'Type one of your backup codes.' : 'Type the 6-digit code from your app.', values: { mode: backupMode ? 'backup' : 'app' } };
  if (!(await within('twoStepUser', user.id))) {
    return { error: 'Too many codes were tried for this account. Wait 15 minutes, then try again.', values: { mode: backupMode ? 'backup' : 'app' } };
  }
  const r = await verifySecondStep(user, code);
  if (r.ok) {
    await completeTwoStep(s.token);
    await markLogin(user.id);
    await resetLimit(triesKey(s.session.id));
    if (r.backup) {
      if (r.left <= 2) {
        redirect(withFlash('/account/security/two-step', {
          ok: r.left === 0 ? 'You used your last backup code. Make new ones now.' : `Signed in with a backup code. Only ${r.left} left: make new ones now.`,
        }));
      }
      redirect(withFlash(next, { ok: `Signed in with a backup code. ${r.left} left.` }));
    }
    redirect(next);
  }
  // a wrong code: five in one sign-in end it, and the person hears about it
  await allow(triesKey(s.session.id), 1000, DAY);
  const wrong = await attempts(triesKey(s.session.id), DAY);
  if (wrong >= SIGN_IN_TRIES) {
    await destroySession(s.token);
    await clearSessionCookie();
    await sendTwoStepWarning(user, wrong);
    redirect(withFlash('/login', { err: 'Too many wrong codes. Sign in again to get a new try.' }));
  }
  const left = SIGN_IN_TRIES - wrong;
  return {
    error: backupMode
      ? `That backup code isn't right, or it was used already. ${left} ${left === 1 ? 'try' : 'tries'} left.`
      : `That code isn't right. Type the code the app shows now. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
    values: { mode: backupMode ? 'backup' : 'app' },
  };
}

/** Give up on this sign-in. */
export async function cancelTwoStepAction(): Promise<void> {
  const s = await getSession();
  if (s?.session.twoStepPending) await destroySession(s.token);
  if (s?.session.twoStepPending || !s) await clearSessionCookie();
  redirect('/login');
}
