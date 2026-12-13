// The packages the platform (and each league) sells, with their prices and the leagues they cover.
import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/db';
import { leagues, packageLeagues, packagePrices, packages } from '@/db/schema';
import type { PackageFeature } from '@/db/schema/types';
import { cached, scopes } from '@/lib/cache';
import { priceOnSale } from './pricing';

export type PackageRow = typeof packages.$inferSelect;
export type PriceRow = typeof packagePrices.$inferSelect;

export interface LeagueLite {
  id: number;
  slug: string;
  name: string;
  shortName: string | null;
  abbreviation: string;
  logoKey: string | null;
  primaryColor: string;
  secondaryColor: string;
  level: string | null;
  region: string | null;
  status: string;
}

export interface CatalogPackage extends PackageRow {
  features: PackageFeature[];
  /** every price, in order (the store shows the ones on sale) */
  prices: PriceRow[];
  /** the leagues it covers today (for scope 'all': every listed league) */
  leagues: LeagueLite[];
  /** covers every league, including ones that join later */
  allLeagues: boolean;
}

/** Cache scope for the store's packages: saved packages, prices and promo codes drop it. */
export const STORE_SCOPE = 'store';

export const PACKAGE_STATUSES = ['draft', 'active', 'archived'] as const;
export const FEATURES: { key: PackageFeature; label: string; detail: string }[] = [
  { key: 'live', label: 'Live games', detail: 'Every game covered, streamed live' },
  { key: 'replays', label: 'Replays', detail: 'Full games on demand after the final horn' },
  { key: 'premium_stats', label: 'Premium stats', detail: 'Deeper player and team splits' },
  { key: 'ad_free', label: 'No ads', detail: 'Watch without sponsor breaks' },
  { key: 'downloads', label: 'Downloads', detail: 'Save full games to keep' },
];
export const featureLabel = (k: string) => FEATURES.find(f => f.key === k)?.label ?? k;

const leagueCols = {
  id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, abbreviation: leagues.abbreviation,
  logoKey: leagues.logoKey, primaryColor: leagues.primaryColor, secondaryColor: leagues.secondaryColor,
  level: leagues.level, region: leagues.region, status: leagues.status, sortOrder: leagues.sortOrder, listed: leagues.listed,
};

/** Packages with their prices and leagues. */
async function load(rows: PackageRow[]): Promise<CatalogPackage[]> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const [prices, links, allLeagues] = await Promise.all([
    db.select().from(packagePrices).where(inArray(packagePrices.packageId, ids))
      .orderBy(asc(packagePrices.sortOrder), asc(packagePrices.amount), asc(packagePrices.id)),
    db.select().from(packageLeagues).where(inArray(packageLeagues.packageId, ids)),
    db.select(leagueCols).from(leagues).orderBy(asc(leagues.sortOrder), asc(leagues.name)),
  ]);
  const byId = new Map(allLeagues.map(l => [l.id, l]));
  const strip = ({ sortOrder: _s, listed: _l, ...l }: (typeof allLeagues)[number]): LeagueLite => l;
  return rows.map(p => {
    const all = p.ownerLeagueId == null && p.scope === 'all';
    const ids = new Set<number>(links.filter(l => l.packageId === p.id).map(l => l.leagueId));
    if (p.ownerLeagueId != null) ids.add(p.ownerLeagueId);
    const covered = all
      ? allLeagues.filter(l => l.status === 'active' && l.listed)
      : allLeagues.filter(l => ids.has(l.id));
    return {
      ...p,
      features: (p.features || []) as PackageFeature[],
      prices: prices.filter(x => x.packageId === p.id),
      leagues: covered.filter(l => byId.has(l.id)).map(strip),
      allLeagues: all,
    };
  });
}

/** The store: packages on sale to the public, in order, with at least one price on sale.
 *  A league's own packages show only while its plan includes the store and its site is up. */
export async function storePackages(tz: string): Promise<CatalogPackage[]> {
  const list = await onSaleNow(tz);
  const owners = [...new Set(list.flatMap(p => p.ownerLeagueId == null ? [] : [p.ownerLeagueId]))];
  if (!owners.length) return list;
  const { leagueSells } = await import('@/lib/billing/standing');
  const sells = new Set((await Promise.all(owners.map(async id => (await leagueSells(id)) ? id : 0))).filter(Boolean));
  return list.filter(p => p.ownerLeagueId == null || sells.has(p.ownerLeagueId));
}

function onSaleNow(tz: string): Promise<CatalogPackage[]> {
  return cached(`store:packages:${tz}`, [scopes.platform(), STORE_SCOPE], async () => {
    const rows = await db.select().from(packages)
      .where(and(eq(packages.status, 'active'), eq(packages.visibility, 'public')))
      .orderBy(asc(packages.sortOrder), asc(packages.id));
    const list = await load(rows);
    return list
      .map(p => ({ ...p, prices: p.prices.filter(x => priceOnSale(x, tz)) }))
      .filter(p => p.prices.length && (p.allLeagues || p.leagues.some(l => l.status === 'active')));
  }, 60_000);
}

/** A package by its address: on sale (active, public or unlisted) unless `any` (the console). */
export async function packageBySlug(slug: string, opts: { any?: boolean } = {}): Promise<CatalogPackage | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [row] = await db.select().from(packages).where(eq(packages.slug, slug)).limit(1);
  if (!row || (!opts.any && row.status !== 'active')) return null;
  return (await load([row]))[0] ?? null;
}

export async function packageById(id: number): Promise<CatalogPackage | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select().from(packages).where(eq(packages.id, id)).limit(1);
  return row ? (await load([row]))[0] ?? null : null;
}

/** Every package (the platform console), or one league's own (the league office). */
export async function allPackages(opts: { ownerLeagueId?: number | null } = {}): Promise<CatalogPackage[]> {
  const where = opts.ownerLeagueId === undefined
    ? undefined
    : opts.ownerLeagueId === null ? isNull(packages.ownerLeagueId) : eq(packages.ownerLeagueId, opts.ownerLeagueId);
  const rows = await db.select().from(packages).where(where).orderBy(asc(packages.sortOrder), asc(packages.id));
  return load(rows);
}

/** Platform packages (not a league's own) that cover a league: for the league office. */
export async function platformPackagesCovering(leagueId: number): Promise<CatalogPackage[]> {
  const linked = db.select({ id: packageLeagues.packageId }).from(packageLeagues).where(eq(packageLeagues.leagueId, leagueId));
  const rows = await db.select().from(packages)
    .where(and(isNull(packages.ownerLeagueId), or(eq(packages.scope, 'all'), inArray(packages.id, linked))))
    .orderBy(asc(packages.sortOrder), asc(packages.id));
  return load(rows);
}

export function coversLeague(p: Pick<CatalogPackage, 'allLeagues' | 'leagues'>, leagueId: number): boolean {
  return p.allLeagues || p.leagues.some(l => l.id === leagueId);
}

/** Leagues people can choose from (store filters, package editors). */
export async function leagueChoices(): Promise<LeagueLite[]> {
  const rows = await db.select(leagueCols).from(leagues).orderBy(asc(leagues.sortOrder), asc(leagues.name));
  return rows.map(({ sortOrder: _s, listed: _l, ...l }) => l);
}
