'use client';
// The league site's menu: a row of sections under the header on wider screens, and a menu button
// that opens the same sections as a panel on phones.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Menu, Search, X } from 'lucide-react';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';

export interface NavItem { href: string; label: string; exact?: boolean }

const isActive = (path: string, n: NavItem) => (n.exact ? path === n.href : path === n.href || path.startsWith(`${n.href}/`));

export function LeagueNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const t = useT();
  return (
    <nav aria-label={t('League')} className="hidden bg-brand-deep md:block">
      <ul className="no-scrollbar mx-auto flex max-w-7xl overflow-x-auto px-2 sm:px-4">
        {items.map(n => {
          const active = isActive(path, n);
          return (
            <li key={n.href} className="shrink-0">
              <Link
                href={n.href}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'relative block px-3.5 py-3 font-display text-[0.9375rem] font-bold uppercase tracking-[0.03em] transition-colors lg:px-4',
                  active ? 'text-brand-contrast after:absolute after:inset-x-3 after:bottom-0 after:h-1 after:bg-accent' : 'text-brand-contrast/75 hover:bg-white/[0.07] hover:text-brand-contrast',
                )}
              >
                {n.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The phone menu: a button in the header that opens the sections below it (and `extra`, like the language switch, at its foot). */
export function MobileMenu({ items, searchAction, extra }: { items: NavItem[]; searchAction?: string; extra?: React.ReactNode }) {
  const path = usePathname();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(path);
  if (at !== path) {
    // a link was followed: close the panel
    setAt(path);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="md:hidden">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-controls="league-menu"
        className="flex size-10 items-center justify-center rounded hover:bg-white/10"
      >
        {open ? <X className="size-6" aria-hidden /> : <Menu className="size-6" aria-hidden />}
        <span className="sr-only">{open ? t('Close menu') : t('Menu')}</span>
      </button>
      <nav
        id="league-menu"
        aria-label={t('League')}
        hidden={!open}
        className="absolute inset-x-0 top-full z-40 max-h-[calc(100dvh-4.5rem)] overflow-y-auto bg-brand-deep pb-4 text-brand-contrast shadow-2xl"
      >
        {searchAction && <form action={searchAction} method="get" role="search" className="relative border-b border-white/10 px-5 py-4">
          <label htmlFor="league-search-m" className="sr-only">{t('Search players, teams and news')}</label>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-8 size-4 -translate-y-1/2 opacity-70" />
          <input id="league-search-m" name="q" type="search" placeholder={t('Players, teams, news')} maxLength={80}
            className="h-11 w-full rounded border border-white/20 bg-white/10 pr-3 pl-9 text-base text-inherit placeholder:text-current placeholder:opacity-60 focus:bg-white focus:text-slate-900 focus:outline-none" />
        </form>}
        <ul>
          {items.map(n => {
            const active = isActive(path, n);
            return (
              <li key={n.href} className="border-b border-white/10">
                <Link
                  href={n.href}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex items-center gap-3 px-5 py-3.5 font-display text-2xl font-extrabold uppercase',
                    active ? 'text-brand-contrast' : 'text-brand-contrast/80',
                  )}
                >
                  {active && <span aria-hidden className="h-6 w-1 bg-accent" />}
                  {n.label}
                </Link>
              </li>
            );
          })}
        </ul>
        {extra && <div className="px-3 pt-3">{extra}</div>}
      </nav>
    </div>
  );
}
