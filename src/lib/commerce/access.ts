// Who may watch what. Every check of a person's packages and passes goes through here: the watch
// pages, the video player, the API and the account pages.
//
// A league's video setting (settings.video.access) decides who can watch its games:
//   free     everyone
//   account  anyone signed in
//   package  people with a package covering the league, a pass for the game, or a comp
// The league's staff and the platform's admins can always watch.
//
// A purchase gives access while its status allows it (ACCESS_STATUSES) and its time has not run
// out. Packages that were archived keep working for the people who bought them.
import 'server-only';
import { cache } from 'react';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { db } from '@/db';
import { packageLeagues, packagePrices, packages, purchases } from '@/db/schema';
import type { PackageFeature } from '@/db/schema/types';
import { isLeagueStaff, type Viewer } from '@/lib/auth/permissions';
import { resolveSettings } from '@/lib/hockey/settings';
import type { LeagueRow } from '@/lib/leagues';

export const ACCESS_STATUSES = ['active', 'trialing', 'past_due', 'canceled'] as const;
export const ALL_FEATURES: PackageFeature[] = ['live', 'replays', 'premium_stats', 'ad_free', 'downloads'];
/** What a single-game pass unlocks for its game. */
export const GAME_PASS_FEATURES: PackageFeature[] = ['live', 'replays'];

export type PurchaseRow = typeof purchases.$inferSelect;

/** One thing a person has bought or been given, reduced to what it unlocks. */
export interface Entitlement {
  purchaseId: number;
  kind: string; // subscription | one_time | game_pass | comp
  label: string;
  /** every league ('all'), or these leagues */
  leagues: 'all' | number[];
  features: PackageFeature[];
  /** a game pass: only this game */
  gameId: number | null;
  packageId: number | null;
  /** when it stops (empty: until cancelled) */
  endsAt: Date | null;
}

export type AccessReason = 'free' | 'account' | 'staff' | 'package' | 'game_pass' | 'comp';
export type Access =
  | { ok: true; reason: AccessReason; purchaseId: number | null }
  | { ok: false; reason: 'signin' | 'purchase' };

/** When a purchase's access ends, or null for no end. */
export function purchaseEnds(p: Pick<PurchaseRow, 'status' | 'accessUntil' | 'currentPeriodEnd'>): Date | null {
  if (p.accessUntil) return p.accessUntil;
  // a cancelled subscription plays until the end of the time paid for
  if (p.status === 'canceled') return p.currentPeriodEnd ?? new Date(0);
  return null;
}

/** Whether a purchase gives access right now. */
export function purchaseGivesAccess(
  p: Pick<PurchaseRow, 'status' | 'startsAt' | 'accessUntil' | 'currentPeriodEnd'>,
  now = Date.now(),
): boolean {
  if (!(ACCESS_STATUSES as readonly string[]).includes(p.status)) return false;
  if (p.startsAt && p.startsAt.getTime() > now) return false;
  const end = purchaseEnds(p);
  return !end || end.getTime() > now;
}

/** Everything a person can use right now. Read once per request. */
export const entitlementsFor = cache(async (userId: number): Promise<Entitlement[]> => {
  const rows = await db
    .select({
      p: purchases,
      scope: packages.scope,
      ownerLeagueId: packages.ownerLeagueId,
      features: packages.features,
    })
    .from(purchases)
    .leftJoin(packages, eq(packages.id, purchases.packageId))
    // a registration fee (src/lib/registration) unlocks nothing, though it has a league and no package
    .where(and(eq(purchases.userId, userId), inArray(purchases.status, [...ACCESS_STATUSES]), ne(purchases.kind, 'registration')));
  const live = rows.filter(r => purchaseGivesAccess(r.p));
  if (!live.length) return [];

  const pkgIds = [...new Set(live.map(r => r.p.packageId).filter((x): x is number => x != null))];
  const covered = new Map<number, number[]>();
  if (pkgIds.length) {
    const pl = await db.select().from(packageLeagues).where(inArray(packageLeagues.packageId, pkgIds));
    for (const r of pl) covered.set(r.packageId, [...(covered.get(r.packageId) || []), r.leagueId]);
  }

  return live.map(({ p, scope, ownerLeagueId, features }): Entitlement => {
    const base = { purchaseId: p.id, kind: p.kind, label: p.label, packageId: p.packageId, endsAt: purchaseEnds(p) };
    if (p.kind === 'game_pass') {
      return { ...base, leagues: p.leagueId ? [p.leagueId] : [], features: GAME_PASS_FEATURES, gameId: p.gameId };
    }
    if (p.packageId == null) {
      // a comp for a whole league, without a package: everything in that league
      return { ...base, leagues: p.leagueId ? [p.leagueId] : [], features: ALL_FEATURES, gameId: null };
    }
    let leagues: 'all' | number[];
    if (ownerLeagueId != null) leagues = [ownerLeagueId, ...(covered.get(p.packageId) || [])];
    else if (scope === 'all') leagues = 'all';
    else leagues = covered.get(p.packageId) || [];
    return { ...base, leagues, features: (features || []) as PackageFeature[], gameId: null };
  });
});

/** Whether an entitlement unlocks a feature in a league (and, for a game pass, that game). */
export function entitlementCovers(e: Entitlement, leagueId: number, feature: PackageFeature, gameId?: number | null): boolean {
  if (!e.features.includes(feature)) return false;
  if (e.leagues !== 'all' && !e.leagues.includes(leagueId)) return false;
  if (e.gameId != null) return gameId != null && e.gameId === gameId;
  return true;
}

/** The person's purchase that unlocks a feature in a league, if any. */
export async function coveringEntitlement(
  userId: number, leagueId: number, feature: PackageFeature, gameId?: number | null,
): Promise<Entitlement | null> {
  const list = await entitlementsFor(userId);
  // a package or comp first, so watch time counts toward it rather than toward a game pass
  return list.find(e => e.gameId == null && entitlementCovers(e, leagueId, feature, gameId))
    ?? list.find(e => entitlementCovers(e, leagueId, feature, gameId))
    ?? null;
}

/**
 * A package feature other than video (premium stats, ad-free, downloads). Staff of the league
 * and platform admins always have it.
 */
export async function featureAccess(
  viewer: Viewer | null, leagueId: number, feature: PackageFeature, gameId?: number | null,
): Promise<Access> {
  if (!viewer) return { ok: false, reason: 'signin' };
  if (isLeagueStaff(viewer, leagueId)) return { ok: true, reason: 'staff', purchaseId: null };
  const e = await coveringEntitlement(viewer.id, leagueId, feature, gameId);
  if (!e) return { ok: false, reason: 'purchase' };
  return { ok: true, reason: e.kind === 'game_pass' ? 'game_pass' : e.kind === 'comp' ? 'comp' : 'package', purchaseId: e.purchaseId };
}

/** Whether a person may watch a league's game live, or its replay. */
export async function videoAccess(
  viewer: Viewer | null,
  league: Pick<LeagueRow, 'id' | 'settings'>,
  opts: { kind: 'live' | 'replay'; gameId?: number | null },
): Promise<Access> {
  if (viewer && isLeagueStaff(viewer, league.id)) return { ok: true, reason: 'staff', purchaseId: null };
  const { access } = resolveSettings(league.settings).video;
  if (access === 'free') return { ok: true, reason: 'free', purchaseId: null };
  if (!viewer) return { ok: false, reason: 'signin' };
  if (access === 'account') return { ok: true, reason: 'account', purchaseId: null };
  return featureAccess(viewer, league.id, opts.kind === 'live' ? 'live' : 'replays', opts.gameId);
}

/** A league's single-game pass, when it sells them. */
export function gamePassOffer(league: Pick<LeagueRow, 'settings'>): { amount: number; currency: string } | null {
  const v = resolveSettings(league.settings).video;
  if (v.access !== 'package' || !v.gamePass.enabled || v.gamePass.amount <= 0) return null;
  return { amount: v.gamePass.amount, currency: v.gamePass.currency };
}

/** The single-game pass on offer now: set up in the league's video settings, and the league's plan lets it sell. */
export async function gamePassOn(league: Pick<LeagueRow, 'id' | 'settings'>): Promise<{ amount: number; currency: string } | null> {
  const offer = gamePassOffer(league);
  if (!offer) return null;
  const { leagueSells } = await import('@/lib/billing/standing');
  return (await leagueSells(league.id)) ? offer : null;
}

export interface PackageOffer {
  id: number;
  slug: string;
  name: string;
  tagline: string | null;
  highlight: string | null;
  scope: string;
  ownerLeagueId: number | null;
  features: PackageFeature[];
  /** the cheapest active price, for "from $9.99/month" */
  from: { amount: number; currency: string; kind: string; interval: string | null; intervalCount: number; label: string } | null;
}

/** Packages on sale that cover a league (public ones), cheapest first: for "Get access" prompts. */
export async function packagesCovering(leagueId: number): Promise<PackageOffer[]> {
  const pkgs = await db.select().from(packages)
    .where(and(eq(packages.status, 'active'), eq(packages.visibility, 'public')))
    .orderBy(asc(packages.sortOrder), asc(packages.id));
  if (!pkgs.length) return [];
  const ids = pkgs.map(p => p.id);
  const [links, prices] = await Promise.all([
    db.select().from(packageLeagues).where(inArray(packageLeagues.packageId, ids)),
    db.select().from(packagePrices).where(and(inArray(packagePrices.packageId, ids), eq(packagePrices.active, true)))
      .orderBy(asc(packagePrices.sortOrder), asc(packagePrices.amount)),
  ]);
  const covers = (p: typeof pkgs[number]) => p.ownerLeagueId === leagueId
    || (p.ownerLeagueId == null && p.scope === 'all')
    || links.some(l => l.packageId === p.id && l.leagueId === leagueId);
  return pkgs.filter(covers).map(p => {
    const own = prices.filter(x => x.packageId === p.id);
    const cheapest = [...own].sort((a, b) => monthly(a) - monthly(b))[0];
    return {
      id: p.id, slug: p.slug, name: p.name, tagline: p.tagline, highlight: p.highlight, scope: p.scope,
      ownerLeagueId: p.ownerLeagueId, features: (p.features || []) as PackageFeature[],
      from: cheapest ? {
        amount: cheapest.amount, currency: cheapest.currency, kind: cheapest.kind, interval: cheapest.interval,
        intervalCount: cheapest.intervalCount, label: cheapest.label,
      } : null,
    };
  }).filter(p => p.from);
}

/** A rough monthly cost, only to order prices. */
function monthly(p: { kind: string; interval: string | null; intervalCount: number; amount: number; accessDays: number | null }): number {
  if (p.kind === 'recurring') return p.amount / Math.max(1, (p.interval === 'year' ? 12 : 1) * (p.intervalCount || 1));
  if (p.accessDays) return p.amount / Math.max(1, p.accessDays / 30);
  return p.amount / 6;
}

// Where to buy. These pages live on the platform's own address (proxy.ts sends them there from a
// league's domain), so the links work from any site.
export const packagesUrl = (leagueSlug?: string | null) => (leagueSlug ? `/packages?league=${encodeURIComponent(leagueSlug)}` : '/packages');
export const packageUrl = (slug: string) => `/packages/${encodeURIComponent(slug)}`;
export const gamePassUrl = (gameId: number) => `/checkout/game/${gameId}`;
