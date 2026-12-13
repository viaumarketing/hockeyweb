// Saving packages and their prices. The platform console edits every package; a league's office
// edits only its own (`owner`). Prices go to Stripe inline at checkout, so nothing here has to be
// copied to Stripe except a package's name (its product).
import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { leagues, packageLeagues, packagePrices, packages, promoCodes, purchases } from '@/db/schema';
import type { PackageFeature } from '@/db/schema/types';
import { invalidate } from '@/lib/cache';
import { stripe, stripeMode } from '@/lib/stripe';
import { FEATURES, STORE_SCOPE, type PackageRow, type PriceRow } from './catalog';
import { priceProblem, type PriceDraft } from './pricing';
import { retireAtStripe } from './promos';
import { keyProblem, productFor } from './stripe-sync';

/** Whose packages an editor may touch: one league's own, the platform's, or (the console) any. */
export type PackageOwner = number | null | 'any';

export type EditResult = { id: number } | { error: string; field?: string };

export const PACKAGE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

export async function packageSlugProblem(slug: string, exceptId?: number | null): Promise<string | null> {
  if (!PACKAGE_SLUG.test(slug)) return 'Use lowercase letters, digits and dashes (up to 60, not at the start or end).';
  const [row] = await db.select({ id: packages.id }).from(packages).where(eq(packages.slug, slug)).limit(1);
  return row && row.id !== exceptId ? 'Another package already has that address.' : null;
}

/** The package, when the editor may touch it. */
export async function editablePackage(id: number, owner: PackageOwner): Promise<PackageRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const mine = owner === 'any' ? undefined : owner === null ? isNull(packages.ownerLeagueId) : eq(packages.ownerLeagueId, owner);
  const [row] = await db.select().from(packages).where(mine ? and(eq(packages.id, id), mine) : eq(packages.id, id)).limit(1);
  return row ?? null;
}

export interface PackageInput {
  name: string;
  slug: string;
  tagline: string | null;
  description: string | null;
  status: 'draft' | 'active' | 'archived';
  visibility: 'public' | 'unlisted';
  scope: 'selected' | 'all';
  features: PackageFeature[];
  highlight: string | null;
  sortOrder: number;
  leagueIds: number[];
}

/**
 * Save a package. A new one belongs to the league `owner` names (or to the platform); a league's
 * package always covers just that league.
 */
export async function savePackage(id: number | null, input: PackageInput, opts: { owner: PackageOwner; actor: Actor }): Promise<EditResult> {
  const before = id ? await editablePackage(id, opts.owner) : null;
  if (id && !before) return { error: 'That package was not found.' };
  const slugWhy = await packageSlugProblem(input.slug, id);
  if (slugWhy) return { error: slugWhy, field: 'slug' };
  const ownerLeagueId = before ? before.ownerLeagueId : opts.owner === 'any' ? null : opts.owner;
  const leagueOwned = ownerLeagueId != null;
  const scope = leagueOwned ? 'selected' : input.scope;
  let leagueIds: number[] = [];
  if (!leagueOwned && scope === 'selected' && input.leagueIds.length) {
    const found = await db.select({ id: leagues.id }).from(leagues).where(inArray(leagues.id, [...new Set(input.leagueIds)]));
    leagueIds = found.map(l => l.id);
  }
  if (!leagueOwned && scope === 'selected' && !leagueIds.length && input.status === 'active') {
    return { error: 'Choose the leagues it covers, or every league.', field: 'leagueIds' };
  }
  const features = input.features.filter(f => FEATURES.some(x => x.key === f));
  if (!features.length) return { error: 'Choose at least one thing it includes.', field: 'features' };

  const values = {
    name: input.name, slug: input.slug, tagline: input.tagline, description: input.description, status: input.status,
    visibility: input.visibility, scope, features, highlight: input.highlight, sortOrder: input.sortOrder, updatedAt: new Date(),
  };
  const savedId = await withActor({ ...opts.actor, leagueId: ownerLeagueId ?? opts.actor.leagueId }, async tx => {
    let pid = id;
    if (pid) await tx.update(packages).set(values).where(eq(packages.id, pid));
    else [{ id: pid }] = await tx.insert(packages).values({ ...values, ownerLeagueId }).returning({ id: packages.id });
    if (!leagueOwned) {
      await tx.delete(packageLeagues).where(eq(packageLeagues.packageId, pid!));
      if (leagueIds.length) await tx.insert(packageLeagues).values(leagueIds.map(leagueId => ({ packageId: pid!, leagueId })));
    }
    return pid!;
  });
  invalidate(STORE_SCOPE);
  // its product at Stripe takes the new name now (it would at the next sale anyway)
  if (before?.stripeProductId && before.stripeMode === stripeMode() && stripe() && !keyProblem()) {
    await productFor(savedId).catch(err => console.error('[store] product update:', (err as Error).message));
  }
  return { id: savedId };
}

/**
 * A package nobody bought is deleted; one that sold is archived instead (its buyers keep access and
 * the sales keep their package).
 */
export async function removePackage(id: number, opts: { owner: PackageOwner; actor: Actor }): Promise<'deleted' | 'archived' | null> {
  const p = await editablePackage(id, opts.owner);
  if (!p) return null;
  const actor = { ...opts.actor, leagueId: p.ownerLeagueId ?? opts.actor.leagueId };
  const sold = await db.$count(purchases, and(eq(purchases.packageId, id), sql`${purchases.status} <> 'pending'`));
  if (sold > 0) {
    await withActor(actor, tx => tx.update(packages).set({ status: 'archived', updatedAt: new Date() }).where(eq(packages.id, id)));
    invalidate(STORE_SCOPE);
    return 'archived';
  }
  // a code for this package alone would apply to every package once it's gone: it's switched off
  const codes = await db.select().from(promoCodes).where(sql`${id} = any(${promoCodes.packageIds})`);
  await withActor(actor, async tx => {
    await tx.delete(purchases).where(and(eq(purchases.packageId, id), eq(purchases.status, 'pending')));
    for (const c of codes) {
      const rest = c.packageIds.filter(x => x !== id);
      await tx.update(promoCodes).set({ packageIds: rest, ...(rest.length ? {} : { active: false }) }).where(eq(promoCodes.id, c.id));
    }
    await tx.delete(packages).where(eq(packages.id, id));
  });
  for (const c of codes) if (c.packageIds.length === 1) await retireAtStripe(c).catch(() => {});
  invalidate(STORE_SCOPE);
  return 'deleted';
}

export interface PriceInput extends PriceDraft {
  active: boolean;
  sortOrder: number;
}

/** How many purchases used each price (a bought price keeps what it is: kind and period). */
async function priceUse(priceIds: number[]): Promise<Map<number, number>> {
  if (!priceIds.length) return new Map();
  const rows = await db.select({ id: purchases.priceId, c: sql<number>`count(*)::int` }).from(purchases)
    .where(and(inArray(purchases.priceId, priceIds), sql`${purchases.status} <> 'pending'`)).groupBy(purchases.priceId);
  return new Map(rows.map(r => [r.id!, r.c]));
}

export async function savePrice(packageId: number, priceId: number | null, input: PriceInput, opts: { owner: PackageOwner; actor: Actor }): Promise<EditResult> {
  const pkg = await editablePackage(packageId, opts.owner);
  if (!pkg) return { error: 'That package was not found.' };
  const why = priceProblem(input);
  if (why) return why;
  const recurring = input.kind === 'recurring';
  const values = {
    label: input.label.trim(), kind: input.kind, interval: recurring ? input.interval : null, intervalCount: recurring ? input.intervalCount : 1,
    amount: input.amount, currency: input.currency.toLowerCase(), accessDays: recurring ? null : input.accessDays,
    accessUntil: recurring ? null : input.accessUntil, trialDays: recurring ? input.trialDays : null,
    active: input.active, sortOrder: input.sortOrder, updatedAt: new Date(),
  };
  let before: PriceRow | undefined;
  if (priceId) {
    [before] = await db.select().from(packagePrices).where(and(eq(packagePrices.id, priceId), eq(packagePrices.packageId, packageId))).limit(1);
    if (!before) return { error: 'That price was not found.' };
    const used = (await priceUse([priceId])).get(priceId) ?? 0;
    const sameKind = before.kind === values.kind && (!recurring || (before.interval === values.interval && before.intervalCount === values.intervalCount));
    if (used && !sameKind) {
      return { error: 'People bought this price, so it stays a ' + (before.kind === 'recurring' ? 'subscription with the same period' : 'one-time payment') + '. Switch it off and add a new price instead.', field: 'kind' };
    }
    if (used && before.currency !== values.currency) return { error: "People bought this price, so its currency can't change. Add a new price instead.", field: 'currency' };
  }
  const actor = { ...opts.actor, leagueId: pkg.ownerLeagueId ?? opts.actor.leagueId };
  const id = await withActor(actor, async tx => {
    if (priceId) {
      await tx.update(packagePrices).set(values).where(eq(packagePrices.id, priceId));
      return priceId;
    }
    const [row] = await tx.insert(packagePrices).values({ ...values, packageId }).returning({ id: packagePrices.id });
    return row.id;
  });
  invalidate(STORE_SCOPE);
  return { id };
}

/** Put a price on sale or take it off (buyers keep what they bought). */
export async function setPriceActive(packageId: number, priceId: number, active: boolean, opts: { owner: PackageOwner; actor: Actor }): Promise<boolean> {
  const pkg = await editablePackage(packageId, opts.owner);
  if (!pkg) return false;
  await withActor({ ...opts.actor, leagueId: pkg.ownerLeagueId ?? opts.actor.leagueId }, tx =>
    tx.update(packagePrices).set({ active, updatedAt: new Date() }).where(and(eq(packagePrices.id, priceId), eq(packagePrices.packageId, packageId))));
  invalidate(STORE_SCOPE);
  return true;
}

/** A price nobody bought is deleted; one that sold is switched off. */
export async function removePrice(packageId: number, priceId: number, opts: { owner: PackageOwner; actor: Actor }): Promise<'deleted' | 'deactivated' | null> {
  const pkg = await editablePackage(packageId, opts.owner);
  if (!pkg) return null;
  const used = (await priceUse([priceId])).get(priceId) ?? 0;
  const actor = { ...opts.actor, leagueId: pkg.ownerLeagueId ?? opts.actor.leagueId };
  const where = and(eq(packagePrices.id, priceId), eq(packagePrices.packageId, packageId));
  await withActor(actor, async tx => {
    if (used) await tx.update(packagePrices).set({ active: false, updatedAt: new Date() }).where(where);
    else {
      await tx.delete(purchases).where(and(eq(purchases.priceId, priceId), eq(purchases.status, 'pending')));
      await tx.delete(packagePrices).where(where);
    }
  });
  invalidate(STORE_SCOPE);
  return used ? 'deactivated' : 'deleted';
}

export interface PackageStats {
  /** people it gives access to now */
  active: number;
  /** purchases ever (not counting checkouts left unfinished) */
  sold: number;
  /** purchases per price */
  byPrice: Map<number, number>;
}

/** Buyers per package (and per price), for the editors' lists. */
export async function packageStats(packageIds: number[]): Promise<Map<number, PackageStats>> {
  const out = new Map<number, PackageStats>();
  if (!packageIds.length) return out;
  const rows = await db.select({
    packageId: purchases.packageId, priceId: purchases.priceId,
    sold: sql<number>`count(*)::int`,
    active: sql<number>`count(*) filter (where ${purchases.status} in ('active', 'trialing', 'past_due', 'canceled') and (${purchases.accessUntil} is null or ${purchases.accessUntil} > now()))::int`,
  }).from(purchases)
    .where(and(inArray(purchases.packageId, packageIds), sql`${purchases.status} <> 'pending'`))
    .groupBy(purchases.packageId, purchases.priceId);
  for (const r of rows) {
    const s = out.get(r.packageId!) ?? { active: 0, sold: 0, byPrice: new Map<number, number>() };
    s.active += r.active;
    s.sold += r.sold;
    if (r.priceId) s.byPrice.set(r.priceId, (s.byPrice.get(r.priceId) ?? 0) + r.sold);
    out.set(r.packageId!, s);
  }
  return out;
}
