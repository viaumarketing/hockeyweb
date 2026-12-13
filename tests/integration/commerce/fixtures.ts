// Rows the commerce tests build on: leagues, people, packages, prices and purchases.
import { db } from '@/db';
import { leagues, packageLeagues, packagePrices, packages, purchases, users } from '@/db/schema';
import type { PackageFeature } from '@/db/schema/types';
import type { Viewer } from '@/lib/auth/permissions';

export const DAY = 86_400_000;

export async function makeLeague(slug: string, extra: Partial<typeof leagues.$inferInsert> = {}) {
  const [row] = await db.insert(leagues).values({ slug, name: `${slug.toUpperCase()} Hockey League`, abbreviation: slug.toUpperCase(), ...extra }).returning();
  return row;
}

export async function makeUser(email: string, extra: Partial<typeof users.$inferInsert> = {}) {
  const [row] = await db.insert(users).values({ email, name: email.split('@')[0], ...extra }).returning();
  return row;
}

/** The signed-in person, as pages see them. */
export function viewerOf(u: { id: number; email: string; name?: string | null }, extra: Partial<Viewer> = {}): Viewer {
  return { id: u.id, email: u.email, name: u.name ?? null, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null, ...extra };
}

export async function makePackage(slug: string, opts: {
  leagueIds?: number[]; scope?: 'all' | 'selected'; ownerLeagueId?: number | null; features?: PackageFeature[]; status?: string;
} = {}) {
  const [row] = await db.insert(packages).values({
    slug, name: `${slug} pass`, status: opts.status ?? 'active', scope: opts.scope ?? 'selected', ownerLeagueId: opts.ownerLeagueId ?? null,
    features: opts.features ?? ['live', 'replays'],
  }).returning();
  if (opts.leagueIds?.length) await db.insert(packageLeagues).values(opts.leagueIds.map(leagueId => ({ packageId: row.id, leagueId })));
  return row;
}

/** A price: monthly at $14.99 unless told otherwise. */
export async function makePrice(packageId: number, v: Partial<typeof packagePrices.$inferInsert> = {}) {
  const [row] = await db.insert(packagePrices).values({ packageId, label: 'Monthly', kind: 'recurring', interval: 'month', amount: 1499, currency: 'cad', ...v }).returning();
  return row;
}

/** A purchase: an active Stripe subscription unless told otherwise. */
export async function makePurchase(v: Partial<typeof purchases.$inferInsert> & { userId: number; email: string }) {
  const [row] = await db.insert(purchases).values({ kind: 'subscription', status: 'active', source: 'stripe', label: 'Test purchase', ...v }).returning();
  return row;
}

/** The purchase id at the end of a checkout address ("/checkout/demo/12"). */
export function idFrom(r: { url: string } | { error: string }): number {
  if (!('url' in r)) throw new Error(`checkout refused: ${r.error}`);
  const m = /\/checkout\/demo\/(\d+)$/.exec(r.url);
  if (!m) throw new Error(`not a demo checkout: ${r.url}`);
  return Number(m[1]);
}
