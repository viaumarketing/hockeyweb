'use server';
// The email log: send a message again.
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { resendEmail } from '@/lib/commerce/console';
import { mailConfigured } from '@/lib/mail';
import { withFlash } from '@/lib/forms';

export async function resendAction(fd: FormData): Promise<void> {
  await requirePlatformAdmin();
  const id = Number(fd.get('id'));
  const r = await resendEmail(Number.isInteger(id) ? id : 0);
  if ('error' in r) redirect(withFlash(`/admin/email/${id}`, { err: r.error }));
  redirect(withFlash(`/admin/email/${r.id}`, { ok: mailConfigured() ? 'Sent again as a new message.' : 'Copied to the outbox: email isn’t connected, so it waits there.' }));
}
