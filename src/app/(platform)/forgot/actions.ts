'use server';
import { sendResetEmail } from '@/lib/accounts/emails';
import { within } from '@/lib/accounts/limits';
import { userByEmail } from '@/lib/accounts/users';
import { clientIp } from '@/lib/auth/viewer';
import type { FormState } from '@/lib/forms';
import { isEmail, normalizeEmail } from '@/lib/text';

export async function forgotAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = normalizeEmail(String(fd.get('email') || ''));
  if (!isEmail(email)) return { error: 'Enter the email address you use to sign in.', fieldErrors: { email: 'Enter a valid email address.' }, values: { email } };
  // the same answer whether or not the address has an account, so the page can't be used to find out
  if ((await within('emailIp', (await clientIp()) || 'unknown')) && (await within('emailTo', `reset:${email}`))) {
    const u = await userByEmail(email);
    if (u && !u.disabledAt) await sendResetEmail(u);
  }
  return { ok: true, values: { email } };
}
