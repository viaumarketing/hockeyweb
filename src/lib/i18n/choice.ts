// A visitor's language choice on a league's site: ?lang=en or ?lang=fr on any page. The request
// proxy (src/proxy.ts) keeps it in the `lang` cookie and sends the visitor back to the same address
// without the parameter; src/lib/i18n/server.ts reads the cookie when the league lets visitors
// switch. No imports: the proxy runs on every request.

/** The query parameter the language switch links to. */
export const LANG_PARAM = 'lang';
/** The cookie that keeps the choice (the same name as LANG_COOKIE in ./server.ts). */
export const LANG_COOKIE = 'lang';
/** A year, in seconds. */
export const LANG_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** The language asked for in the address ("en" or "fr"), or null when there is none or it isn't one we have. */
export function askedLang(params: URLSearchParams): 'en' | 'fr' | null {
  const v = params.get(LANG_PARAM)?.trim().toLowerCase();
  return v === 'en' || v === 'fr' ? v : null;
}
