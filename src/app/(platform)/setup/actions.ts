'use server';
import { redirect } from 'next/navigation';
import { within } from '@/lib/accounts/limits';
import { newPasswordProblem } from '@/lib/accounts/password-strength';
import { signIn } from '@/lib/accounts/sessions';
import { createOwner, setupCodeValid } from '@/lib/accounts/setup';
import { userByEmail } from '@/lib/accounts/users';
import { clientIp } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';
import { isEmail, normalizeEmail } from '@/lib/text';

/** The first-run form: makes the platform's first owner, then the link stops working. */
export async function setupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const code = String(fd.get('code') || '');
  const name = String(fd.get('name') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const email = normalizeEmail(String(fd.get('email') || ''));
  const password = String(fd.get('password') || '');
  const values = { name, email };
  if (!(await within('setupIp', (await clientIp()) || 'unknown'))) return { error: 'Too many tries from your connection. Wait an hour, then try again.', values };
  if (!(await setupCodeValid(code))) {
    return { error: 'This setup link no longer works. The platform may have an owner already, or the server made a new link when it restarted: use the newest one from its log.', values };
  }
  if (!isEmail(email)) return { error: 'Check the highlighted fields.', fieldErrors: { email: 'Enter a valid email address.' }, values };
  // a new account needs a strong password; an account that exists proves it's yours with its own
  const existing = await userByEmail(email);
  if (!existing) {
    const bad = newPasswordProblem(password, { email, name });
    if (bad) return { error: 'Check the highlighted fields.', fieldErrors: { password: bad }, values };
  }
  const r = await createOwner({ code, name, email, password });
  if (!r.ok) return { error: r.error, fieldErrors: r.field === 'password' ? { password: r.error } : undefined, values };
  await signIn(r.user.id);
  redirect(withFlash('/admin', {
    ok: r.promoted ? 'Your account is now the platform owner.' : 'Welcome! You are the platform owner. Start by adding your first league.',
  }));
}
