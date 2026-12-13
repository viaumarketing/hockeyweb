'use server';
// People in the console: platform roles (owners only) and turning accounts off and on.
import { redirect } from 'next/navigation';
import { isPlatformOwner } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { setDisabled, setPlatformRole } from '@/lib/commerce/console';
import { withFlash } from '@/lib/forms';

const idOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export async function setRoleAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const userId = idOf(fd.get('userId'));
  const back = `/admin/users/${userId}`;
  if (!isPlatformOwner(viewer)) redirect(withFlash(back, { err: 'Only an owner can change platform roles.' }));
  const raw = String(fd.get('role') ?? '');
  const role = raw === 'owner' || raw === 'admin' ? raw : raw === '' ? null : undefined;
  if (role === undefined) redirect(withFlash(back, { err: 'Choose a role.' }));
  const r = await setPlatformRole(userId, role, viewer);
  if ('error' in r) redirect(withFlash(back, { err: r.error }));
  redirect(withFlash(back, { ok: role ? `They are a platform ${role} now.` : 'Their platform role was taken away.' }));
}

export async function setDisabledAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const userId = idOf(fd.get('userId'));
  const off = fd.get('disabled') === '1';
  const r = await setDisabled(userId, off, viewer);
  const back = `/admin/users/${userId}`;
  if ('error' in r) redirect(withFlash(back, { err: r.error }));
  redirect(withFlash(back, { ok: off ? 'Account turned off: they were signed out everywhere.' : 'Account turned back on.' }));
}
