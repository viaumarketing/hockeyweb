// Finding leagues: by slug, id or domain, and building links into a league's site, which can be
// reached at /<slug> on the platform, at <slug>.<BASE_DOMAIN>, or at the league's own domain.
import { cache } from 'react';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { headers } from 'next/headers';
import { db } from '@/db';
import { leagueDomains, leagues, seasons } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { env } from '@/lib/env';
import { resolveSettings, type ResolvedSettings } from '@/lib/hockey/settings';

export type LeagueRow = typeof leagues.$inferSelect;
export type SeasonRow = typeof seasons.$inferSelect;
export interface League extends LeagueRow {
  rules: ResolvedSettings;
}

/** Slugs that are platform pages, so no league can take them. */
export const RESERVED_SLUGS = new Set([
  'admin', 'office', 'api', 'login', 'logout', 'signup', 'forgot', 'reset', 'verify', 'account', 'packages',
  'checkout', 'watch', 'scores', 'leagues', 'media', 'embed', 'brand', 'fonts', 'static', 'about', 'help',
  'pricing', 'terms', 'privacy', 'search', 'two-step', 'sitemap', 'robots', 'favicon', 'icon', 'www', 'app',
  'mail', 'support', 'status', 'blog', 'news', 'teams', 'players', 'games', 'schedule', 'standings', 'stats',
  'my', 'score', 'setup', 'magic', 'invite', 'unsubscribe', 'demo', 'health', 'join',
]);

export function slugProblem(slug: string): string | null {
  if (!/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) return 'Use 1 to 40 lowercase letters, digits and dashes (not at the start or end).';
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is a platform page. Choose another address.`;
  return null;
}

const withRules = (l: LeagueRow): League => ({ ...l, rules: resolveSettings(l.settings) });

export async function getLeagueById(id: number): Promise<League | null> {
  return cached(`league:id:${id}`, [scopes.league(id), scopes.platform()], async () => {
    const [row] = await db.select().from(leagues).where(eq(leagues.id, id)).limit(1);
    return row ? withRules(row) : null;
  });
}

export async function getLeagueBySlug(slug: string): Promise<League | null> {
  const s = slug.toLowerCase();
  if (!/^[a-z0-9-]{1,40}$/.test(s)) return null;
  const id = await cached(`league:slug:${s}`, [scopes.platform()], async () => {
    const [row] = await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.slug, s)).limit(1);
    return row?.id ?? null;
  }, 60_000);
  return id ? getLeagueById(id) : null;
}

export async function getDomain(host: string): Promise<{ leagueId: number; teamId: number | null } | null> {
  const h = host.toLowerCase().replace(/^www\./, '');
  return cached(`domain:${h}`, [scopes.platform()], async () => {
    const [row] = await db.select({ leagueId: leagueDomains.leagueId, teamId: leagueDomains.teamId })
      .from(leagueDomains).where(eq(leagueDomains.domain, h)).limit(1);
    return row ?? null;
  }, 60_000);
}

/** Leagues in the directory, in the platform's order. */
export async function listLeagues(opts: { includeHidden?: boolean } = {}): Promise<League[]> {
  const rows = await cached(`leagues:${opts.includeHidden ? 'all' : 'public'}`, [scopes.platform()], async () =>
    db.select().from(leagues)
      .where(opts.includeHidden ? undefined : and(eq(leagues.status, 'active'), eq(leagues.listed, true)))
      .orderBy(asc(leagues.sortOrder), asc(leagues.name)), 60_000);
  return rows.map(withRules);
}

export async function leaguesByIds(ids: number[]): Promise<League[]> {
  if (!ids.length) return [];
  const rows = await db.select().from(leagues).where(inArray(leagues.id, ids)).orderBy(asc(leagues.sortOrder), asc(leagues.name));
  return rows.map(withRules);
}

/** The season the league is playing now (or its latest). */
export async function getCurrentSeason(leagueId: number): Promise<SeasonRow | null> {
  return cached(`season:current:${leagueId}`, [scopes.league(leagueId)], async () => {
    const [cur] = await db.select().from(seasons)
      .where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
    if (cur) return cur;
    const [latest] = await db.select().from(seasons).where(eq(seasons.leagueId, leagueId))
      .orderBy(desc(seasons.startDate), desc(seasons.id)).limit(1);
    return latest ?? null;
  });
}

export async function listSeasons(leagueId: number): Promise<SeasonRow[]> {
  return cached(`seasons:${leagueId}`, [scopes.league(leagueId)], async () =>
    db.select().from(seasons).where(eq(seasons.leagueId, leagueId)).orderBy(desc(seasons.startDate), desc(seasons.id)));
}

/** A season of this league from a ?season= value, or the current one. */
export async function pickSeason(leagueId: number, requested?: string | string[] | null): Promise<SeasonRow | null> {
  const all = await listSeasons(leagueId);
  const want = Array.isArray(requested) ? requested[0] : requested;
  if (want) {
    const s = all.find(x => String(x.id) === String(want));
    if (s) return s;
  }
  return getCurrentSeason(leagueId);
}

export interface Site {
  league: League;
  /** path: /<slug> on the platform | sub: <slug>.<BASE_DOMAIN> | domain: the league's own */
  mode: 'path' | 'sub' | 'domain';
  /** prefix for links inside the league's site: '/tjhl' or '' */
  base: string;
  /** a team's own domain shows that team's page */
  teamId: number | null;
  host: string | null;
}

/**
 * The league a page of the [league] segment belongs to. The segment is the league's slug, or
 * "~<host>" when proxy.ts rewrote a custom domain. Hidden leagues are found only for staff
 * (the caller checks); unknown ones are null.
 */
export const resolveSite = cache(async (segment: string): Promise<Site | null> => {
  const key = decodeURIComponent(segment || '');
  const h = await headers();
  const kind = h.get('x-hw-site');
  const host = h.get('x-hw-site-host');
  if (key.startsWith('~')) {
    if (kind !== 'domain') return null; // only proxy.ts makes these
    const d = await getDomain(key.slice(1));
    if (!d) return null;
    const league = await getLeagueById(d.leagueId);
    return league ? { league, mode: 'domain', base: '', teamId: d.teamId, host } : null;
  }
  const league = await getLeagueBySlug(key);
  if (!league) return null;
  if (kind === 'sub') return { league, mode: 'sub', base: '', teamId: null, host };
  return { league, mode: 'path', base: `/${league.slug}`, teamId: null, host: null };
});

/** A link inside a league's site: href(site, '/standings') → '/tjhl/standings' or '/standings'. */
export function href(site: Pick<Site, 'base'> | string, path = '/'): string {
  const base = typeof site === 'string' ? site : site.base;
  const p = path.startsWith('/') ? path : `/${path}`;
  if (!base) return p;
  return p === '/' ? base : `${base}${p}`;
}

/** The league's public address, for emails and sharing: its own domain, subdomain, or platform path. */
export async function leagueAbsoluteUrl(league: Pick<LeagueRow, 'id' | 'slug'>, path = '/'): Promise<string> {
  const p = path.startsWith('/') ? path : `/${path}`;
  const [primary] = await db.select({ domain: leagueDomains.domain }).from(leagueDomains)
    .where(and(eq(leagueDomains.leagueId, league.id), eq(leagueDomains.isPrimary, true))).limit(1);
  if (primary) return `https://${primary.domain}${p === '/' ? '' : p}`;
  if (env.baseDomain) return `https://${league.slug}.${env.baseDomain}${p === '/' ? '' : p}`;
  return `${env.appUrl}/${league.slug}${p === '/' ? '' : p}`;
}

/** Other leagues using a slug (for the "address taken" check). */
export async function slugTaken(slug: string, exceptId?: number): Promise<boolean> {
  const rows = await db.select({ id: leagues.id }).from(leagues)
    .where(exceptId ? and(eq(leagues.slug, slug), ne(leagues.id, exceptId)) : eq(leagues.slug, slug)).limit(1);
  return rows.length > 0;
}
