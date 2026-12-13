'use server';
import { redirect } from 'next/navigation';
import { sendAlreadyRegistered, sendVerifyEmail } from '@/lib/accounts/emails';
import { followTeam } from '@/lib/accounts/follows';
import { within } from '@/lib/accounts/limits';
import { newPasswordProblem } from '@/lib/accounts/password-strength';
import { signIn } from '@/lib/accounts/sessions';
import { createAccount, userByEmail } from '@/lib/accounts/users';
import { safeNext } from '@/lib/auth/next-path';
import { clientIp } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';
import { isEmail, normalizeEmail } from '@/lib/text';

export async function signupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const name = String(fd.get('name') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const email = normalizeEmail(String(fd.get('email') || ''));
  const password = String(fd.get('password') || '');
  const next = safeNext(fd.get('next'), '/my');
  const team = Number(fd.get('team')) || null;
  const values = { name, email, team: team ? String(team) : '' };
  // a form filled in by a program (it fills the field people can't see): nothing happens
  if (String(fd.get('website') || '').trim()) return { ok: true, message: 'check-email', values: { email } };
  const fieldErrors: Record<string, string> = {};
  if (!isEmail(email)) fieldErrors.email = 'Enter a valid email address.';
  const bad = newPasswordProblem(password, { email, name });
  if (bad) fieldErrors.password = bad;
  if (Object.keys(fieldErrors).length) return { error: 'Check the highlighted fields.', fieldErrors, values };
  if (!(await within('signupIp', (await clientIp()) || 'unknown'))) {
    return { error: 'Too many new accounts from your connection. Try again in an hour.', values };
  }
  const user = await createAccount({ email, name, password });
  if (!user) {
    // the address already has an account: nothing changes, and its owner hears about it
    const existing = await userByEmail(email);
    if (existing && !existing.disabledAt && (await within('emailTo', `exists:${email}`))) await sendAlreadyRegistered(existing);
    return { ok: true, message: 'check-email', values: { email } };
  }
  // the team they picked, followed from the start (a team no longer playing is skipped)
  if (team) await followTeam(user.id, team).catch(() => false);
  await sendVerifyEmail(user);
  await signIn(user.id);
  const to = next === '/my' ? '/my?welcome=1' : next;
  redirect(withFlash(to, { ok: `Welcome! We sent a link to ${email}: open it to confirm your address.` }));
}
