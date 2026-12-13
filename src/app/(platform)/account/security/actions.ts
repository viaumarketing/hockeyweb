'use server';
import { redirect } from 'next/navigation';
import { sendPasswordChanged } from '@/lib/accounts/emails';
import { newPasswordProblem } from '@/lib/accounts/password-strength';
import { revokeOtherSessions, revokeSession, rotateSession } from '@/lib/accounts/sessions';
import { checkCurrentPassword, setPassword, userById } from '@/lib/accounts/users';
import { verifyPassword } from '@/lib/auth/password';
import { requireViewer } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';

/** A new password: this browser gets a new session, every other one is signed out. */
export async function changePasswordAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/security');
  const user = await userById(v.id);
  if (!user) redirect('/login');
  const current = String(fd.get('current') || '');
  const next = String(fd.get('password') || '');
  if (user.passwordHash && !current) return { error: 'Check the highlighted fields.', fieldErrors: { current: 'Type your current password.' } };
  const bad = await checkCurrentPassword(user, current);
  if (bad) return { error: bad, fieldErrors: { current: bad } };
  const weak = newPasswordProblem(next, { email: user.email, name: user.name });
  if (weak) return { error: 'Check the highlighted fields.', fieldErrors: { password: weak } };
  if (user.passwordHash && (await verifyPassword(next, user.passwordHash))) {
    return { error: 'Check the highlighted fields.', fieldErrors: { password: 'That is your current password. Choose a new one.' } };
  }
  await setPassword(user.id, next);
  await rotateSession(user.id);
  await sendPasswordChanged(user);
  redirect(withFlash('/account/security', { ok: user.passwordHash ? 'Your password is changed. Your other devices were signed out.' : 'Your password is set.' }));
}

export async function revokeSessionAction(sessionId: string): Promise<void> {
  const v = await requireViewer('/account/security');
  const done = await revokeSession(v.id, String(sessionId));
  redirect(withFlash('/account/security', done ? { ok: 'That device was signed out.' } : { err: 'That device was already signed out.' }));
}

export async function revokeOthersAction(): Promise<void> {
  const v = await requireViewer('/account/security');
  const n = await revokeOtherSessions(v.id);
  redirect(withFlash('/account/security', { ok: n ? `Signed out of ${n} other ${n === 1 ? 'device' : 'devices'}.` : 'You were not signed in anywhere else.' }));
}
