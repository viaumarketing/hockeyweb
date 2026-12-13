// Which site a request's address shows, for the files every host answers itself (sitemap.xml,
// robots.txt): a league's subdomain or own domain, or else the platform.
import 'server-only';
import { headers } from 'next/headers';
import { env } from '@/lib/env';
import { getDomain, getLeagueById, getLeagueBySlug, type League } from '@/lib/leagues';
import { TEAM_SEPARATOR, teamKeySplits } from '@/lib/leagues/team-hosts';
import { findTeam } from './teams';

/** The request's host, lowercase, without the port. */
export async function requestHost(): Promise<string> {
  const h = await headers();
  return (h.get('x-forwarded-host') || h.get('host') || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}

/** The league a host shows (null for the platform's own addresses), and the origin to write links with. */
export async function leagueForHost(host: string): Promise<{ league: League; teamId: number | null; origin: string } | null> {
  if (!host || !/^[a-z0-9.-]+$/.test(host)) return null;
  const base = env.baseDomain;
  let league: League | null = null;
  let teamId: number | null = null;
  if (base && host.endsWith(`.${base}`)) {
    const sub = host.slice(0, -(base.length + 1));
    if (sub && sub !== 'www' && !sub.includes('.')) league = await getLeagueBySlug(sub);
    // <team>--<league>: a team's own website
    if (!league && sub.includes(TEAM_SEPARATOR)) {
      for (const k of teamKeySplits(sub)) {
        const l = await getLeagueBySlug(k.league);
        const t = l ? await findTeam(l.id, k.team) : null;
        if (l && t && t.slug === k.team) {
          league = l;
          teamId = t.id;
          break;
        }
      }
    }
  } else if (!base || (host !== base && host !== `www.${base}`)) {
    const d = await getDomain(host);
    if (d) {
      league = await getLeagueById(d.leagueId);
      teamId = d.teamId;
    }
  }
  if (!league || league.status !== 'active') return null;
  return { league, teamId, origin: `https://${host}` };
}
