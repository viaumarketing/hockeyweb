'use client';
// The sidebar of the league office and the platform console.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu as MenuIcon, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cx } from '@/lib/cx';

export interface NavItem {
  href: string;
  label: string;
  icon?: ReactNode;
  exact?: boolean;
  badge?: string | number;
}
export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export function SideNav({ groups, header, footer }: { groups: NavGroup[]; header?: ReactNode; footer?: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const isActive = (i: NavItem) => (i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`));
  const nav = (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {groups.map((g, gi) => (
        <div key={gi}>
          {g.label && <p className="mb-1.5 px-2.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-400">{g.label}</p>}
          <ul className="space-y-0.5">
            {g.items.map(i => (
              <li key={i.href}>
                <Link
                  href={i.href}
                  onClick={() => setOpen(false)}
                  aria-current={isActive(i) ? 'page' : undefined}
                  className={cx(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors [&_svg]:size-4 [&_svg]:shrink-0',
                    isActive(i) ? 'bg-brand text-brand-contrast [&_svg]:text-current' : 'text-slate-700 hover:bg-slate-100 [&_svg]:text-slate-400',
                  )}
                >
                  {i.icon}
                  <span className="flex-1 truncate">{i.label}</span>
                  {i.badge != null && <span className="rounded-full bg-accent px-1.5 text-[0.6875rem] font-bold text-accent-contrast">{i.badge}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
  return (
    <>
      <div className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:hidden">
        <button type="button" onClick={() => setOpen(true)} className="rounded-lg p-1.5 hover:bg-slate-100" aria-label="Open menu">
          <MenuIcon className="size-5" />
        </button>
        <div className="min-w-0 flex-1">{header}</div>
      </div>
      {open && <div className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={cx(
        'fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0',
        open ? 'translate-x-0' : '-translate-x-full',
      )}>
        <div className="flex h-16 items-center gap-2 border-b border-slate-100 px-4">
          <div className="min-w-0 flex-1">{header}</div>
          <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 hover:bg-slate-100 lg:hidden" aria-label="Close menu">
            <X className="size-5" />
          </button>
        </div>
        {nav}
        {footer && <div className="border-t border-slate-100 p-3">{footer}</div>}
      </aside>
    </>
  );
}
