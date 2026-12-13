'use server';
import { redirect } from 'next/navigation';
import { sendAccountDeleted } from '@/lib/accounts/emails';
import { checkCurrentPassword, deleteAccount, deletionBlocker, userById } from '@/lib/accounts/users';
import { clearSessionCookie } from '@/lib/auth/session';
import { requireViewer } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';
import { deleteObject } from '@/lib/storage';
import { normalizeEmail } from '@/lib/text';

export async function deleteAccountAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/delete');
  if (v.impersonatorId) return { error: 'You are viewing this account as someone else. Accounts are deleted by their owners.' };
  const user = await userById(v.id);
  if (!user) redirect('/');
  const blocked = await deletionBlocker(user);
  if (blocked) return { error: blocked };
  if (fd.get('understand') !== 'on') return { error: 'Tick the box to confirm.', fieldErrors: { understand: 'Tick the box to confirm.' } };
  if (user.passwordHash) {
    const pw = String(fd.get('password') || '');
    if (!pw) return { error: 'Type your password to confirm.', fieldErrors: { password: 'Type your password.' } };
    const bad = await checkCurrentPassword(user, pw);
    if (bad) return { error: bad, fieldErrors: { password: bad } };
  } else if (normalizeEmail(String(fd.get('confirmEmail') || '')) !== user.email) {
    return { error: 'Type your email address to confirm.', fieldErrors: { confirmEmail: 'Type your email address exactly.' } };
  }
  await deleteAccount(user.id);
  if (user.avatarKey) await deleteObject(user.avatarKey).catch(() => {});
  await sendAccountDeleted(user);
  await clearSessionCookie();
  redirect(withFlash('/', { ok: 'Your account was deleted. Thanks for being here.' }));
}
