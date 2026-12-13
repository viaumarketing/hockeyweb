'use server';
import { redirect } from 'next/navigation';
import { sendTwoStepChanged } from '@/lib/accounts/emails';
import { rotateSession } from '@/lib/accounts/sessions';
import { beginSetup, cancelSetup, confirmSetup, regenerateBackupCodes, turnOff, twoStepOn } from '@/lib/accounts/twostep';
import { checkCurrentPassword, userById } from '@/lib/accounts/users';
import { requireViewer } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';

const PAGE = '/account/security/two-step';

async function me() {
  const v = await requireViewer(PAGE);
  const user = await userById(v.id);
  if (!user) redirect('/login');
  return user;
}

/** The password again before anything that changes how this account signs in. */
async function passwordProblem(user: Awaited<ReturnType<typeof me>>, fd: FormData): Promise<{ error: string; fieldErrors: Record<string, string> } | null> {
  if (!user.passwordHash) return null;
  const pw = String(fd.get('password') || '');
  if (!pw) return { error: 'Type your password to continue.', fieldErrors: { password: 'Type your password.' } };
  const bad = await checkCurrentPassword(user, pw);
  return bad ? { error: bad, fieldErrors: { password: bad } } : null;
}

/** Start (or move to a new phone): a new secret waits for its first code. */
export async function startSetupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await me();
  const bad = await passwordProblem(user, fd);
  if (bad) return bad;
  await beginSetup(user.id);
  redirect(PAGE);
}

export async function confirmSetupAction(_prev: FormState, fd: FormData): Promise<FormState<{ codes: string[] }>> {
  const user = await me();
  const wasOn = twoStepOn(user);
  const r = await confirmSetup(user.id, String(fd.get('code') || ''));
  if (!r.ok) return { error: r.error };
  // a new way to sign in: every other device signs in again
  await rotateSession(user.id);
  await sendTwoStepChanged(user, true);
  return { ok: true, message: wasOn ? 'Your new phone is set up. The old one no longer works.' : 'Two-step sign-in is on.', data: { codes: r.codes } };
}

export async function cancelSetupAction(): Promise<void> {
  const user = await me();
  await cancelSetup(user.id);
  redirect(withFlash(twoStepOn(user) ? PAGE : '/account/security', { ok: 'Setup cancelled. Nothing changed.' }));
}

export async function newBackupCodesAction(_prev: FormState, fd: FormData): Promise<FormState<{ codes: string[] }>> {
  const user = await me();
  const bad = await passwordProblem(user, fd);
  if (bad) return bad;
  const codes = await regenerateBackupCodes(user.id);
  if (!codes) return { error: 'Two-step sign-in is off, so there are no backup codes to make.' };
  return { ok: true, message: 'Your new backup codes are ready. The old ones no longer work.', data: { codes } };
}

export async function turnOffAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await me();
  const bad = await passwordProblem(user, fd);
  if (bad) return bad;
  await turnOff(user.id);
  await rotateSession(user.id);
  await sendTwoStepChanged(user, false);
  redirect(withFlash('/account/security', { ok: 'Two-step sign-in is off. Your other devices were signed out.' }));
}
