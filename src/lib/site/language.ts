import 'server-only';
// The language of a public site component that gets neither the site nor the league (a score card,
// a stats table, a date strip): the visitor's language on a league's or a team's site
// (src/lib/i18n/server.ts), English anywhere else: the league office and the platform's own pages.
// Embeds, pictures and tests pass their own translator, which wins.
import { cache } from 'react';
import { headers } from 'next/headers';
import type { LeagueSettings } from '@/db/schema/types';
import { translator, type Translator } from '@/lib/i18n';
import { askedLang } from '@/lib/i18n/choice';
import { leagueLocale, siteT } from '@/lib/i18n/server';
import { RESERVED_SLUGS, resolveSite } from '@/lib/leagues';

// the same shapes src/proxy.ts rewrites: /<league>/sites/<team>, league slugs, team keys
const TEAM_PATH = /^\/([a-z0-9][a-z0-9-]{0,39})\/sites\/([a-z0-9][a-z0-9-]{0,59})(?:\/|$)/;
const KEY = /^[a-z0-9][a-z0-9-]{0,120}$/;

/** The [league] segment src/proxy.ts made of this request, or null outside a league's or a team's site. */
async function segment(): Promise<string | null> {
  const h = await headers();
  const kind = h.get('x-hw-site');
  const host = (h.get('x-hw-site-host') || '').toLowerCase();
  const path = (h.get('x-hw-path') || '/').split('?')[0];
  if (kind === 'domain') return host ? `~${host.replace(/^www\./, '')}` : null;
  if (kind === 'sub' || kind === 'team-sub') {
    const sub = host.split('.')[0];
    return KEY.test(sub) ? sub : null;
  }
  if (kind === 'team-path') {
    const m = TEAM_PATH.exec(path);
    return m ? `${m[2]}--${m[1]}` : null;
  }
  const first = path.split('/')[1] || '';
  return KEY.test(first) && !RESERVED_SLUGS.has(first) ? first : null;
}

const requestT = cache(async (): Promise<Translator> => {
  const seg = await segment();
  const site = seg ? await resolveSite(seg) : null;
  return site ? siteT(site.league) : translator('en');
});

/** The translator of this page: `t` when the caller has one, else the visitor's language on a league's site (English elsewhere). */
export async function siteText(t?: Translator | null): Promise<Translator> {
  return t ?? requestT();
}

/**
 * An embed's language: ?lang=en or ?lang=fr when the page that frames it asks for one, else the
 * league's own. Embeds sit on other websites, so the visitor's choice on the league's site (a
 * cookie) doesn't apply.
 */
export function embedT(league: { settings: LeagueSettings | null }, sp: Record<string, string | string[] | undefined>): Translator {
  const v = Array.isArray(sp.lang) ? sp.lang[0] : sp.lang;
  return translator(askedLang(new URLSearchParams(v ? { lang: v } : {})) ?? leagueLocale(league.settings));
}
