'use server';
// The platform's sign-in rule: whether platform admins must use two-step sign-in (owners decide).
import { redirect } from 'next/navigation';
import { saveSecuritySettings } from '@/lib/accounts/twostep-rule';
import { isPlatformOwner } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { consoleActor } from '@/lib/commerce/console';
import { withFlash } from '@/lib/forms';

export async function saveSecurityAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  if (!isPlatformOwner(viewer)) redirect(withFlash('/admin/settings', { err: 'Only an owner can change the sign-in rule.' }));
  const on = fd.get('twoStepAdmins') === 'on';
  await saveSecuritySettings({ twoStepAdmins: on }, consoleActor(viewer, 'console: settings/sign-in'));
  redirect(withFlash('/admin/settings', {
    ok: on ? 'Platform admins must use two-step sign-in now. Anyone without it is asked to set it up when they next open the console or an office.'
      : 'Two-step sign-in is up to each platform admin.',
  }));
}
