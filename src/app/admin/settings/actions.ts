'use server';
// The platform's settings: its name and policies, and the store's terms.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { consoleActor } from '@/lib/commerce/console';
import { getStoreSettings, saveGeneralSettings, saveStoreSettings } from '@/lib/commerce/settings';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';
import { STORE_SCOPE } from '@/lib/commerce/catalog';
import { invalidate } from '@/lib/cache';

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const GeneralSchema = z.object({
  name: f.optional(60),
  supportEmail: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  timezone: z.string().refine(validZone, 'Choose a time zone'),
  termsText: f.optional(60_000),
  privacyText: f.optional(60_000),
});

export async function saveGeneralAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(GeneralSchema, fd);
  if (!parsed.ok) return parsed.state;
  await saveGeneralSettings(parsed.data, consoleActor(viewer, 'console: settings'));
  redirect(withFlash('/admin/settings', { ok: 'Settings saved.' }));
}

const pct = (label: string) => z.coerce.number({ message: `Give ${label} as a percentage` }).min(0, '0 to 100').max(100, '0 to 100');

const StoreSchema = z.object({
  currency: z.enum(CURRENCIES),
  leagueSharePct: pct('the share'),
  platformFeePct: pct('the fee'),
  storeNotice: f.optional(200),
  planGraceDays: z.coerce.number({ message: 'Give the grace period in days' }).int('Whole days').min(0, '0 to 90 days').max(90, '0 to 90 days'),
});

export async function saveStoreAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(StoreSchema, fd);
  if (!parsed.ok) return parsed.state;
  const before = await getStoreSettings();
  await saveStoreSettings(parsed.data, consoleActor(viewer, 'console: settings'));
  invalidate(STORE_SCOPE);
  const changedShare = before.leagueSharePct !== parsed.data.leagueSharePct || before.platformFeePct !== parsed.data.platformFeePct;
  redirect(withFlash('/admin/settings', { ok: changedShare ? 'Store settings saved. The revenue share uses the new rates for every month shown.' : 'Store settings saved.' }));
}
