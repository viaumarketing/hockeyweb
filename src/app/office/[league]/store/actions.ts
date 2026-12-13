'use server';
// A league's own store, from its office: its packages and prices, its single-game pass, and gifts.
// Every action checks that the person runs this league; packages are only ever the league's own.
import { sql } from 'drizzle-orm';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { withActor, type Actor } from '@/db/actor';
import { isPlatformAdmin, displayName } from '@/lib/auth/permissions';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { invalidate, invalidateLeague } from '@/lib/cache';
import { STORE_SCOPE } from '@/lib/commerce/catalog';
import { editablePackage, removePackage, removePrice, savePackage, savePrice, setPriceActive } from '@/lib/commerce/editor';
import { MIN_AMOUNT, shortDate } from '@/lib/commerce/pricing';
import { endNow, grantComp, purchaseById, sendPurchaseEmail } from '@/lib/commerce/purchases';
import { CompSchema, PackageSchema, PriceSchema, compTarget, endOfDay, packageInput, parseAmount, priceInput } from '@/lib/commerce/schemas';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { getLeagueBySlug } from '@/lib/leagues';
import { CURRENCIES, formatMoney } from '@/lib/money';
import { leaguePlanState, notInPlan } from '@/lib/billing/standing';
import { billingLock } from '@/lib/office/context';

async function office(slug: string) {
  const league = await getLeagueBySlug(String(slug));
  if (!league) notFound();
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const plan = await leaguePlanState(league.id);
  if (!plan.has('store')) redirect(withFlash(`/office/${league.slug}/store`, { err: notInPlan('The league store', plan.plan?.name) }));
  const actor: Actor = {
    userId: viewer.id, name: displayName(viewer), role: isPlatformAdmin(viewer) ? `platform-${viewer.platformRole}` : 'admin',
    leagueId: league.id, via: 'office: store',
  };
  return { league, viewer, actor, base: `/office/${league.slug}/store` };
}

const failed = (r: { error: string; field?: string }): FormState => ({ ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined });
const idOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export async function savePackageAction(slug: string, id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const { league, actor, base } = await office(slug);
  const parsed = parseForm(PackageSchema, fd);
  if (!parsed.ok) return parsed.state;
  const r = await savePackage(id, packageInput(parsed.data), { owner: league.id, actor });
  if ('error' in r) return failed(r);
  redirect(withFlash(`${base}/packages/${r.id}`, { ok: id ? 'Package saved.' : 'Package created. Now give it a price.' }));
}

export async function removePackageAction(fd: FormData): Promise<void> {
  const { league, actor, base } = await office(String(fd.get('league')));
  const id = idOf(fd.get('id'));
  const r = await removePackage(id, { owner: league.id, actor });
  if (r === 'archived') redirect(withFlash(`${base}/packages/${id}`, { ok: 'People bought this package, so it was archived: they keep their access.' }));
  redirect(withFlash(base, r ? { ok: 'Package deleted.' } : { err: 'That package was not found.' }));
}

export async function savePriceAction(slug: string, packageId: number, priceId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const { league, actor, base } = await office(slug);
  const parsed = parseForm(PriceSchema, fd);
  if (!parsed.ok) return parsed.state;
  const r = await savePrice(packageId, priceId, priceInput(parsed.data), { owner: league.id, actor });
  if ('error' in r) return failed(r);
  redirect(withFlash(`${base}/packages/${packageId}`, { ok: priceId ? 'Price saved.' : 'Price added.' }));
}

export async function togglePriceAction(fd: FormData): Promise<void> {
  const { league, actor, base } = await office(String(fd.get('league')));
  const packageId = idOf(fd.get('packageId'));
  const on = fd.get('active') === '1';
  await setPriceActive(packageId, idOf(fd.get('priceId')), on, { owner: league.id, actor });
  redirect(withFlash(`${base}/packages/${packageId}`, { ok: on ? 'The price is on sale.' : 'The price is off sale. Buyers keep what they bought.' }));
}

export async function removePriceAction(fd: FormData): Promise<void> {
  const { league, actor, base } = await office(String(fd.get('league')));
  const packageId = idOf(fd.get('packageId'));
  const r = await removePrice(packageId, idOf(fd.get('priceId')), { owner: league.id, actor });
  redirect(withFlash(`${base}/packages/${packageId}`, r === 'deactivated'
    ? { ok: 'People bought this price, so it was taken off sale instead.' }
    : r ? { ok: 'Price deleted.' } : { err: 'That price was not found.' }));
}

const GamePassSchema = z.object({
  enabled: f.bool(),
  amount: z.string().trim().optional(),
  currency: z.enum(CURRENCIES),
});

export async function saveGamePassAction(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const { league, actor, base } = await office(slug);
  const parsed = parseForm(GamePassSchema, fd);
  if (!parsed.ok) return parsed.state;
  const { enabled, currency } = parsed.data;
  const amount = parsed.data.amount ? parseAmount(parsed.data.amount) : null;
  if (parsed.data.amount && amount == null) return { ok: false, error: 'Enter a price like 7.99', fieldErrors: { amount: 'Enter a price like 7.99' } };
  if (enabled && (amount == null || amount < MIN_AMOUNT)) {
    const msg = `A pass costs at least ${formatMoney(MIN_AMOUNT, currency)}`;
    return { ok: false, error: msg, fieldErrors: { amount: msg } };
  }
  const pass = { enabled, amount: amount ?? league.rules.video.gamePass.amount, currency };
  await withActor(actor, tx => tx.execute(sql`
    update leagues set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{video}',
        coalesce(settings->'video', '{}'::jsonb) || jsonb_build_object('gamePass', jsonb_build_object(
          'enabled', ${pass.enabled}::boolean, 'amount', ${pass.amount}::int, 'currency', ${pass.currency}::text)), true),
      updated_at = now()
    where id = ${league.id}`));
  invalidateLeague(league.id);
  invalidate(STORE_SCOPE);
  redirect(withFlash(base, { ok: enabled ? `Single-game passes are on, at ${formatMoney(pass.amount, currency)}.` : 'Single-game passes are off.' }));
}

export async function compAction(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const { league, viewer, actor, base } = await office(slug);
  const parsed = parseForm(CompSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  const target = compTarget(d.target);
  // only this league's games, or one of its own packages
  const ok = target.packageId ? !!(await editablePackage(target.packageId, league.id)) : target.leagueId === league.id;
  if (!ok) return { ok: false, error: 'Choose what they get.', fieldErrors: { target: 'Choose what they get' } };
  const { timezone } = await getGeneralSettings();
  const until = d.until ? endOfDay(d.until, timezone) : null;
  if (until && until.getTime() <= Date.now()) return { ok: false, error: 'That day has passed.', fieldErrors: { until: 'Choose a day that has not passed' } };
  const row = await withActor(actor, tx => grantComp({ email: d.email, ...target, until, note: d.note, createdBy: viewer.id }, tx));
  if (d.notify) await sendPurchaseEmail(row.id, 'comp').catch(err => console.error('[office] comp email:', (err as Error).message));
  redirect(withFlash(base, { ok: `${d.email} can watch now.${d.notify ? ' They were emailed.' : ''}` }));
}

export async function endCompAction(fd: FormData): Promise<void> {
  const { league, viewer, actor, base } = await office(String(fd.get('league')));
  const p = await purchaseById(idOf(fd.get('id')));
  const ours = !!p && p.kind === 'comp' && (p.leagueId === league.id || (!!p.packageId && !!(await editablePackage(p.packageId, league.id))));
  if (!p || !ours) redirect(withFlash(base, { err: 'That gift was not found.' }));
  const { timezone } = await getGeneralSettings();
  await withActor(actor, async tx => {
    await endNow(p.id, tx);
    await tx.execute(sql`update purchases set note = left(concat_ws(E'\n', nullif(note, ''), ${`Ended by ${displayName(viewer)}, ${shortDate(new Date(), timezone)}`}::text), 2000) where id = ${p.id}`);
  });
  redirect(withFlash(base, { ok: `${p.email}'s access ended.` }));
}
