'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from '@/lib/cx';

export function LeagueNav({ items }: { items: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  return (
    <nav className="border-t border-white/10 bg-black/10">
      <div className="no-scrollbar mx-auto flex max-w-7xl gap-1 overflow-x-auto px-2 sm:px-4">
        {items.map(n => {
          const active = n.exact ? path === n.href : path === n.href || path.startsWith(`${n.href}/`);
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'relative shrink-0 px-3 py-2.5 text-sm font-semibold uppercase tracking-wide transition-opacity',
                active ? 'opacity-100 after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-t after:bg-accent' : 'opacity-75 hover:opacity-100',
              )}
            >
              {n.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
