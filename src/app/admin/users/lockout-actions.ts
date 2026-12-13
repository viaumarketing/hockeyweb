'use server';
// Helping someone locked out of their account: their two-step sign-in off, a new password (signs
// them out everywhere), their email address verified. Each is in the change history.
import { redirect } from 'next/navigation';
import { markEmailVerifiedFor, setPasswordFor, turnOffTwoStepFor } from '@/lib/accounts/lockout';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { withFlash } from '@/lib/forms';

export async function lockoutAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const n = Number(fd.get('userId'));
  const userId = Number.isInteger(n) && n > 0 ? n : 0;
  const op = String(fd.get('op') ?? '');
  const r = op === 'two-step-off' ? await turnOffTwoStepFor(userId, viewer)
    : op === 'new-password' ? await setPasswordFor(userId, String(fd.get('password') ?? ''), viewer)
      : op === 'verify-email' ? await markEmailVerifiedFor(userId, viewer)
        : { error: 'Choose what to do.' };
  redirect(withFlash(`/admin/users/${userId}`, 'error' in r ? { err: r.error } : { ok: r.ok }));
}
