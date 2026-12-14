// The frame around an embed: the league's name in its colours, the widget, and a link to the
// league's site. Links open in a new tab, away from the page the embed sits on. The page passes the
// words already in the embed's language (src/lib/site/language.ts embedT), and the language itself.
import type { ReactNode } from 'react';
import { LeagueMark } from '@/components/league/LeagueMark';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import type { League } from '@/lib/leagues';

export async function EmbedFrame({ league, site, title, more, children, nav, header = true, lang }: {
  league: League;
  /** the league's public address */
  site: string;
  title: string;
  /** the full page on the league's site */
  more: { href: string; label: string };
  nav?: ReactNode;
  /** false: no league name above, for a light widget (src/lib/site/embed.ts showHeader) */
  header?: boolean;
  /** the embed's language, for screen readers and browsers */
  lang?: string;
  children: ReactNode;
}) {
  return (
    <div lang={lang} className="flex min-h-dvh flex-col text-sm">
      {header && <header className="flex items-center gap-2.5 bg-brand px-3 py-2 text-brand-contrast">
        <LeagueMark league={league} size={28} />
        <a href={site} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate font-display text-base font-bold uppercase tracking-wide hover:underline">
          {league.shortName || league.name}
        </a>
        <span className="shrink-0 text-xs font-semibold uppercase tracking-wider opacity-75">{title}</span>
      </header>}
      {nav}
      <div className="flex-1">{children}</div>
      <footer className="flex items-center justify-between gap-3 border-t border-slate-200 px-3 py-2 text-xs text-slate-500">
        <a href={more.href} target="_blank" rel="noopener" className="font-semibold text-brand hover:underline">{more.label} ↗</a>
        <a href={env.appUrl} target="_blank" rel="noopener" className="hover:text-slate-700">{await platformName()}</a>
      </footer>
    </div>
  );
}
