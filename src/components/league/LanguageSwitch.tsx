// The link to the other language on a league's site or a team's site, shown when the league lets
// visitors switch (settings.languages.switcher). It goes through ?lang=, which the proxy keeps in the
// `lang` cookie (src/lib/i18n/server.ts reads it). A plain link, not next/link: the whole page comes
// back in the new language, with nothing kept from the client router's cache.
import { Languages } from 'lucide-react';
import { cx } from '@/lib/cx';
import { LOCALE_NAME, type Locale } from '@/lib/i18n';

export function LanguageSwitch({ locale, tone = 'dark', className }: {
  /** the language the page is in now */
  locale: Locale;
  tone?: 'dark' | 'light';
  className?: string;
}) {
  const other: Locale = locale === 'fr' ? 'en' : 'fr';
  return (
    <a
      href={`?lang=${other}`}
      lang={other}
      hrefLang={other}
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2',
        tone === 'dark' ? 'text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-white' : 'text-slate-700 hover:bg-slate-100 focus-visible:outline-slate-900',
        className,
      )}
    >
      <Languages className="size-4" aria-hidden />
      {LOCALE_NAME[other]}
    </a>
  );
}
