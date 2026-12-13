'use server';
// The email log: send a message again, or send a test to see that email works.
import { redirect } from 'next/navigation';
import { allow } from '@/lib/auth/rate-limit';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { resendEmail } from '@/lib/commerce/console';
import { platformName } from '@/lib/commerce/settings';
import { mailConfigured, sendMail } from '@/lib/mail';
import { withFlash } from '@/lib/forms';
import { isEmail } from '@/lib/text';

export async function resendAction(fd: FormData): Promise<void> {
  await requirePlatformAdmin();
  const id = Number(fd.get('id'));
  const r = await resendEmail(Number.isInteger(id) ? id : 0);
  if ('error' in r) redirect(withFlash(`/admin/email/${id}`, { err: r.error }));
  redirect(withFlash(`/admin/email/${r.id}`, { ok: mailConfigured() ? 'Sent again as a new message.' : 'Copied to the outbox: email isn’t connected, so it waits there.' }));
}

export async function testEmailAction(fd: FormData): Promise<void> {
  const v = await requirePlatformAdmin();
  const to = String(fd.get('to') || '').trim().toLowerCase() || v.email;
  if (!isEmail(to)) redirect(withFlash('/admin/email', { err: 'Enter a valid email address for the test.' }));
  if (!(await allow(`test-email:${v.id}`, 10, 3600))) redirect(withFlash('/admin/email', { err: 'That’s a lot of tests. Wait a while, then try again.' }));
  const name = await platformName();
  const id = await sendMail({
    to, userId: v.id, kind: 'test', subject: `Test email from ${name}`, heading: 'Email works',
    lines: [`This is a test sent from the ${name} console. If you can read it, email is set up.`],
  });
  if (!id) redirect(withFlash('/admin/email', { err: 'That address can’t take mail.' }));
  redirect(withFlash(`/admin/email/${id}`, { ok: mailConfigured() ? `Test sent to ${to}.` : 'Email isn’t connected, so the test waits in the outbox.' }));
}
