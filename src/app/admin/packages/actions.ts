'use server';
// The console's package editor: every package, the platform's and the leagues' own.
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { consoleActor } from '@/lib/commerce/console';
import { removePackage, removePrice, savePackage, savePrice, setPriceActive } from '@/lib/commerce/editor';
import { PackageSchema, PriceSchema, packageInput, priceInput } from '@/lib/commerce/schemas';
import { parseForm, withFlash, type FormState } from '@/lib/forms';

const failed = (r: { error: string; field?: string }): FormState => ({ ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined });
const num = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export async function savePackageAction(id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(PackageSchema, fd);
  if (!parsed.ok) return parsed.state;
  const r = await savePackage(id, packageInput(parsed.data), { owner: 'any', actor: consoleActor(viewer, `console: packages/${id ?? 'new'}`) });
  if ('error' in r) return failed(r);
  redirect(withFlash(`/admin/packages/${r.id}`, { ok: id ? 'Package saved.' : 'Package created. Now give it a price.' }));
}

export async function removePackageAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const id = num(fd.get('id'));
  const r = await removePackage(id, { owner: 'any', actor: consoleActor(viewer, `console: packages/${id}`) });
  if (r === 'archived') redirect(withFlash(`/admin/packages/${id}`, { ok: 'People bought this package, so it was archived: they keep their access.' }));
  redirect(withFlash('/admin/packages', r ? { ok: 'Package deleted.' } : { err: 'That package was not found.' }));
}

export async function savePriceAction(packageId: number, priceId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(PriceSchema, fd);
  if (!parsed.ok) return parsed.state;
  const r = await savePrice(packageId, priceId, priceInput(parsed.data), { owner: 'any', actor: consoleActor(viewer, `console: packages/${packageId}`) });
  if ('error' in r) return failed(r);
  redirect(withFlash(`/admin/packages/${packageId}`, { ok: priceId ? 'Price saved.' : 'Price added.' }));
}

export async function togglePriceAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const packageId = num(fd.get('packageId'));
  const on = fd.get('active') === '1';
  await setPriceActive(packageId, num(fd.get('priceId')), on, { owner: 'any', actor: consoleActor(viewer, `console: packages/${packageId}`) });
  redirect(withFlash(`/admin/packages/${packageId}`, { ok: on ? 'The price is on sale.' : 'The price is off sale. Buyers keep what they bought.' }));
}

export async function removePriceAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const packageId = num(fd.get('packageId'));
  const r = await removePrice(packageId, num(fd.get('priceId')), { owner: 'any', actor: consoleActor(viewer, `console: packages/${packageId}`) });
  redirect(withFlash(`/admin/packages/${packageId}`, r === 'deactivated'
    ? { ok: 'People bought this price, so it was taken off sale instead.' }
    : r ? { ok: 'Price deleted.' } : { err: 'That price was not found.' }));
}
