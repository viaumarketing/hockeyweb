import 'server-only';
// The language a visitor sees on a league's site: the league's own (settings.languages.default),
// or, when the league lets visitors switch, the one they chose (the "lang" cookie, which the
// request proxy sets from ?lang=en or ?lang=fr).
import { cookies } from 'next/headers';
import type { LeagueSettings } from '@/db/schema/types';
import { isLocale, translator, type Locale, type Translator } from './index';

export const LANG_COOKIE = 'lang';

export function leagueLocale(settings: LeagueSettings | null | undefined): Locale {
  const d = settings?.languages?.default;
  return isLocale(d) ? d : 'en';
}

/** The league offers both languages to visitors. */
export const offersSwitch = (settings: LeagueSettings | null | undefined): boolean => !!settings?.languages?.switcher;

export async function siteLocale(league: { settings: LeagueSettings | null }): Promise<Locale> {
  const own = leagueLocale(league.settings);
  if (!offersSwitch(league.settings)) return own;
  const chosen = (await cookies()).get(LANG_COOKIE)?.value;
  return isLocale(chosen) ? chosen : own;
}

export async function siteT(league: { settings: LeagueSettings | null }): Promise<Translator> {
  return translator(await siteLocale(league));
}

/** The language of an email to this person about this league: theirs (users.locale), else the league's. */
export function mailLocale(userLocale: string | null | undefined, settings: LeagueSettings | null | undefined): Locale {
  return isLocale(userLocale) ? userLocale : leagueLocale(settings);
}
