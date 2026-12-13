// What a team's own website needs: the addresses of each team's site, the way back to the league's
// site, and the team's sponsors.
import 'server-only';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { leagueDomains, sponsors, staff, venues } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { env } from '@/lib/env';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl, type League, type Site } from '@/lib/leagues';
import { teamSiteAddresses, type TeamSiteAddresses } from '@/lib/leagues/team-hosts';

/** The league's public address (its main domain, subdomain or path), kept until its domains change. */
export function leagueUrl(league: Pick<League, 'id' | 'slug'>): Promise<string> {
  return cached(`site:league-url:${league.id}`, [scopes.league(league.id), scopes.platform()], () => leagueAbsoluteUrl(league), 10 * 60_000);
}

/**
 * Where links to the league's own site go from a page of this site: the site's own base on the
 * league's site; from a team's site, the league's path on the platform (same address) or its
 * public address.
 */
export async function leagueBase(site: Site): Promise<string> {
  if (!site.teamId) return site.base;
  if (site.mode === 'path') return `/${site.league.slug}`;
  return leagueUrl(site.league);
}

/** Every team's site addresses (the team's own domain first), by team id. */
export function teamSiteUrls(league: Pick<League, 'id' | 'slug'>): Promise<Map<number, TeamSiteAddresses>> {
  return cached(`site:team-urls:${league.id}`, [scopes.league(league.id), scopes.platform()], async () => {
    const [tm, domains] = await Promise.all([
      leagueTeams(league.id),
      db.select({ domain: leagueDomains.domain, teamId: leagueDomains.teamId }).from(leagueDomains)
        .where(and(eq(leagueDomains.leagueId, league.id), isNotNull(leagueDomains.teamId))).orderBy(asc(leagueDomains.createdAt)),
    ]);
    const own = new Map<number, string>();
    for (const d of domains) if (d.teamId && !own.has(d.teamId)) own.set(d.teamId, d.domain);
    const out = new Map<number, TeamSiteAddresses>();
    for (const t of tm.values()) {
      out.set(t.id, teamSiteAddresses({ leagueSlug: league.slug, teamSlug: t.slug, domain: own.get(t.id), baseDomain: env.baseDomain, appUrl: env.appUrl }));
    }
    return out;
  }, 10 * 60_000);
}

export type SponsorRow = typeof sponsors.$inferSelect;

/** A team's sponsors shown on its site and page, in their order. */
export function teamSponsors(leagueId: number, teamId: number): Promise<SponsorRow[]> {
  return cached(`site:team-sponsors:${teamId}`, [scopes.league(leagueId)], () =>
    db.select().from(sponsors)
      .where(and(eq(sponsors.leagueId, leagueId), eq(sponsors.teamId, teamId), eq(sponsors.active, true)))
      .orderBy(asc(sponsors.sortOrder), asc(sponsors.id)).limit(40));
}

/** The team a team's site is for. */
export async function siteTeam(site: Site): Promise<TeamRow | null> {
  if (!site.teamId) return null;
  return (await leagueTeams(site.league.id)).get(site.teamId) ?? null;
}

export type VenueRow = typeof venues.$inferSelect;

/** A team's home arena, for its site's footer and game-day card. */
export function teamVenue(leagueId: number, venueId: number | null): Promise<VenueRow | null> {
  if (!venueId) return Promise.resolve(null);
  return cached(`site:venue:${venueId}`, [scopes.league(leagueId)], async () => {
    const [v] = await db.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.leagueId, leagueId))).limit(1);
    return v ?? null;
  });
}

/** A team's staff, names and roles only (their contact details stay in the office). */
export function teamStaff(leagueId: number, teamId: number): Promise<{ id: number; name: string; role: string }[]> {
  return cached(`site:staff:${teamId}`, [scopes.league(leagueId)], () =>
    db.select({ id: staff.id, name: staff.name, role: staff.role }).from(staff)
      .where(and(eq(staff.leagueId, leagueId), eq(staff.teamId, teamId))).orderBy(asc(staff.sortOrder), asc(staff.id)));
}
