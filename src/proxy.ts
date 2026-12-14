// Runs before every request. It maps a league's own address onto the platform's pages:
//
//   hockeyweb.app/tjhl/standings      → /tjhl/standings       (path: always works)
//   tjhl.hockeyweb.app/standings      → /tjhl/standings       (subdomain, with BASE_DOMAIN set)
//   www.tjhl.ca/standings             → /~tjhl.ca/standings   (custom domain; the league layout
//                                                              finds the league by its domain)
//   hockeyweb.app/tjhl/sites/stallions/roster → /stallions--tjhl/roster  (a team's own site: also at
//   stallions--tjhl.hockeyweb.app/roster        and the team's domain; src/lib/leagues/team-hosts.ts)
//
// It never touches the database. Sign-in, accounts, checkout and the offices always live on the
// platform's own address, so a custom domain sends those there.
import { NextResponse, type NextRequest } from 'next/server';
import { askedLang, LANG_COOKIE, LANG_COOKIE_MAX_AGE, LANG_PARAM } from '@/lib/i18n/choice';

const PLATFORM_ONLY = /^\/(login|logout|signup|forgot|reset|verify|account|my|packages|checkout|office|admin|score|two-step|setup|magic|invite|unsubscribe|terms|privacy|pricing|join)(\/|$)/;
const TEAM_PATH = /^\/([a-z0-9][a-z0-9-]{0,39})\/sites\/([a-z0-9][a-z0-9-]{0,59})(\/.*)?$/;
const SHARED = /^\/(_next|api|media|embed|overlay|brand|fonts|favicon\.ico|icon|apple-icon|robots\.txt|sitemap\.xml|manifest\.webmanifest|sw\.js)(\/|$|\.)/;

function hostOf(req: NextRequest): string {
  const raw = req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host || '';
  return raw.split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}

function platformUrl(): URL | null {
  const u = process.env.APP_URL || process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
  try {
    return u ? new URL(u) : null;
  } catch {
    return null;
  }
}

function isPlatformHost(host: string, base: string | undefined): boolean {
  if (!host || host === 'localhost' || /^127\.|^\[?::1\]?$|^0\.0\.0\.0$/.test(host)) return true;
  if (host.endsWith('.up.railway.app') || host.endsWith('.railway.app')) return true;
  const app = platformUrl();
  if (app && (host === app.hostname.toLowerCase() || host === `www.${app.hostname.toLowerCase()}`)) return true;
  if (base && (host === base || host === `www.${base}`)) return true;
  for (const h of String(process.env.PLATFORM_HOSTS || '').split(',')) if (h.trim() && h.trim().toLowerCase() === host) return true;
  return false;
}

export function proxy(req: NextRequest) {
  const host = hostOf(req);
  const { pathname, search } = req.nextUrl;
  const base = process.env.BASE_DOMAIN?.toLowerCase().replace(/^\.+/, '');

  // what the app sees: never trust these from the visitor
  const headers = new Headers(req.headers);
  headers.delete('x-hw-site');
  headers.delete('x-hw-site-host');
  headers.set('x-hw-path', pathname + search);

  // the language switch on a league's or a team's site (?lang=en|fr): keep the choice in a cookie
  // and come back to the same address without it. The redirect keeps the host, so this works the
  // same on the platform's paths, league subdomains, custom domains and team sites.
  const lang = req.method === 'GET' || req.method === 'HEAD' ? askedLang(req.nextUrl.searchParams) : null;
  if (lang && !PLATFORM_ONLY.test(pathname) && !SHARED.test(pathname)) {
    const back = req.nextUrl.clone();
    back.searchParams.delete(LANG_PARAM);
    const res = NextResponse.redirect(back, 307);
    res.cookies.set(LANG_COOKIE, lang, { path: '/', maxAge: LANG_COOKIE_MAX_AGE, sameSite: 'lax' });
    res.headers.set('Cache-Control', 'private, no-store');
    return res;
  }

  if (isPlatformHost(host, base)) {
    const team = PLATFORM_ONLY.test(pathname) || SHARED.test(pathname) ? null : TEAM_PATH.exec(pathname);
    if (team) {
      headers.set('x-hw-site', 'team-path');
      headers.set('x-hw-site-host', host);
      const url = req.nextUrl.clone();
      url.pathname = `/${team[2]}--${team[1]}${team[3] && team[3] !== '/' ? team[3] : ''}`;
      return NextResponse.rewrite(url, { request: { headers } });
    }
    return NextResponse.next({ request: { headers } });
  }

  let key: string;
  let kind: 'sub' | 'domain' | 'team-sub';
  if (base && host.endsWith(`.${base}`)) {
    const sub = host.slice(0, -(base.length + 1));
    if (!sub || sub === 'www' || sub.includes('.')) return NextResponse.next({ request: { headers } });
    key = sub;
    kind = sub.includes('--') ? 'team-sub' : 'sub';
  } else {
    key = `~${host.replace(/^www\./, '')}`;
    kind = 'domain';
  }

  if (PLATFORM_ONLY.test(pathname)) {
    const app = platformUrl();
    if (app && app.hostname !== host) return NextResponse.redirect(new URL(pathname + search, app), 307);
    return NextResponse.next({ request: { headers } });
  }
  if (SHARED.test(pathname)) return NextResponse.next({ request: { headers } });

  headers.set('x-hw-site', kind);
  headers.set('x-hw-site-host', host);
  const url = req.nextUrl.clone();
  url.pathname = `/${encodeURIComponent(key)}${pathname === '/' ? '' : pathname}`;
  return NextResponse.rewrite(url, { request: { headers } });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
