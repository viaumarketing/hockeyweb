// The addresses of a team's own website. Pure, so proxy-like code and tests can use it.
//
//   sportnex.app/tjhl/sites/stallions        the team's path on the platform: always works
//   stallions--tjhl.sportnex.app             its subdomain, with BASE_DOMAIN set (no domain rows needed)
//   www.stallionshockey.ca                   a domain of its own (a league_domains row with its team)
//
// A team's subdomain joins the team and the league with a double dash. League slugs never have one
// (slugProblem), so a team's subdomain can never be a league's (<league>.<BASE_DOMAIN>), and the
// one wildcard DNS record and certificate for *.<BASE_DOMAIN> cover both.
// proxy.ts rewrites a team's subdomain and path to the [league] segment "<team>--<league>".

export const TEAM_SEPARATOR = '--';

/** A DNS label: letters, digits and dashes, 63 characters at most, no dash at either end. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The [league] segment of a team's site: "<team>--<league>". */
export function teamSiteKey(leagueSlug: string, teamSlug: string): string {
  return `${teamSlug}${TEAM_SEPARATOR}${leagueSlug}`;
}

/**
 * The ways to read "<team>--<league>" back, most likely first: the league is after the last double
 * dash (a team's slug may have one), then after each earlier one (an older league slug may too).
 */
export function teamKeySplits(key: string): { league: string; team: string }[] {
  const k = String(key || '').toLowerCase();
  if (!/^[a-z0-9-]{4,110}$/.test(k)) return [];
  const out: { league: string; team: string }[] = [];
  let at = k.lastIndexOf(TEAM_SEPARATOR);
  while (at > 0) {
    const team = k.slice(0, at);
    const league = k.slice(at + TEAM_SEPARATOR.length);
    if (team && league && !team.endsWith('-') && !league.startsWith('-')) out.push({ league, team });
    at = k.lastIndexOf(TEAM_SEPARATOR, at - 1);
  }
  return out;
}

/** The team's subdomain label, or null when it doesn't fit in one DNS label (63 characters). */
export function teamSubdomainLabel(leagueSlug: string, teamSlug: string): string | null {
  const label = teamSiteKey(leagueSlug, teamSlug);
  return LABEL.test(label) ? label : null;
}

/** <team>--<league>.<base>, or null without a base domain or when the label is too long. */
export function teamSubdomain(leagueSlug: string, teamSlug: string, baseDomain: string | null | undefined): string | null {
  const base = String(baseDomain || '').toLowerCase().replace(/^\.+/, '');
  if (!base) return null;
  const label = teamSubdomainLabel(leagueSlug, teamSlug);
  return label ? `${label}.${base}` : null;
}

/** /<league>/sites/<team> */
export function teamSitePath(leagueSlug: string, teamSlug: string): string {
  return `/${leagueSlug}/sites/${teamSlug}`;
}

export interface TeamSiteAddresses {
  /** the address to share: the team's domain, else its subdomain, else its path on the platform */
  url: string;
  /** on the platform, always */
  path: string;
  subdomain: string | null;
  domain: string | null;
}

/** Every address a team's site answers at, and the one to link to. */
export function teamSiteAddresses(o: {
  leagueSlug: string;
  teamSlug: string;
  /** the team's own domain (stored without www.) */
  domain?: string | null;
  baseDomain?: string | null;
  /** the platform's own address: https://sportnex.app */
  appUrl: string;
}): TeamSiteAddresses {
  const path = `${o.appUrl.replace(/\/+$/, '')}${teamSitePath(o.leagueSlug, o.teamSlug)}`;
  const sub = teamSubdomain(o.leagueSlug, o.teamSlug, o.baseDomain);
  const subdomain = sub ? `https://${sub}` : null;
  const domain = o.domain ? `https://${o.domain}` : null;
  return { url: domain ?? subdomain ?? path, path, subdomain, domain };
}
