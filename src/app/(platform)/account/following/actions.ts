'use server';
import { revalidatePath } from 'next/cache';
import { EMAIL_ALERTS, setEmailAlerts, type EmailAlertKind } from '@/lib/accounts/alerts';
import { requireViewer } from '@/lib/auth/viewer';
import type { FormState } from '@/lib/forms';

export async function saveAlertsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/following');
  const on = Object.fromEntries(EMAIL_ALERTS.map(a => [a.kind, fd.get(a.kind) === 'on'])) as Record<EmailAlertKind, boolean>;
  await setEmailAlerts(v.id, on);
  revalidatePath('/account/following');
  const n = Object.values(on).filter(Boolean).length;
  return { ok: true, message: n ? 'Saved. Your alert emails are on.' : 'Saved. Alert emails are off.' };
}
