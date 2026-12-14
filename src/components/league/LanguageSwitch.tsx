'use client';
// The link to the other language on a league's site or a team's site, shown when the league lets
// visitors switch (settings.languages.switcher). It goes through ?lang=, which the proxy keeps in the
// `lang` cookie (src/lib/i18n/server.ts reads it) before sending the visitor back to the same
// address with the page's other query parameters. A plain link, not next/link: the whole page comes
// back in the new language, with nothing kept from the client router's cache. The link itself is
// "?lang=xx" (it works without JavaScript); a click adds the page's filters to it, so a season or a
// team picked on the page stays picked.
import { Languages } from 'lucide-react';
import type { MouseEvent } from 'react';
import { cx } from '@/lib/cx';
import { LOCALE_NAME, type Locale } from '@/lib/i18n';

export function LanguageSwitch({ locale, tone = 'dark', className }: {
  /** the language the page is in now */
  locale: Locale;
  /** dark: on a dark band; light: on white; brand: on the league's colour (its own contrast text) */
  tone?: 'dark' | 'light' | 'brand';
  className?: string;
}) {
  const other: Locale = locale === 'fr' ? 'en' : 'fr';
  const keepFilters = (e: MouseEvent<HTMLAnchorElement>) => {
    // a new tab or window gets the plain link
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const url = new URL(window.location.href);
    if (!url.search) return;
    e.preventDefault();
    url.searchParams.set('lang', other);
    window.location.assign(url.toString());
  };
  return (
    <a
      href={`?lang=${other}`}
      onClick={keepFilters}
      lang={other}
      hrefLang={other}
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2',
        tone === 'dark' ? 'text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-white'
          : tone === 'brand' ? 'text-inherit hover:bg-white/10 focus-visible:outline-current'
          : 'text-slate-700 hover:bg-slate-100 focus-visible:outline-slate-900',
        className,
      )}
    >
      <Languages className="size-4" aria-hidden />
      {LOCALE_NAME[other]}
    </a>
  );
}
