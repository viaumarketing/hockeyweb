'use server';
import { readUnsubscribeToken, turnOffEmails } from '@/lib/accounts/alerts';
import type { FormState } from '@/lib/forms';

/** The button on the page an alert email links to. The link's signature is what counts. */
export async function unsubscribeAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const link = await readUnsubscribeToken(fd.get('token'));
  if (!link) return { error: "This link doesn't work. Choose which emails you get under Following & alerts in your account." };
  await turnOffEmails(link.userId, link.kind);
  return { ok: true, message: link.kind === 'all' ? 'You won’t get any more alert emails.' : `You won’t get any more ${link.name}.` };
}
