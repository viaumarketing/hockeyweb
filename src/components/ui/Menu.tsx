import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

/** A dropdown that works without JavaScript (details/summary). */
export function Menu({ label, children, align = 'right', className, buttonClassName }: {
  label: ReactNode; children: ReactNode; align?: 'left' | 'right'; className?: string; buttonClassName?: string;
}) {
  return (
    <details className={cx('group relative', className)}>
      <summary className={cx('flex cursor-pointer list-none items-center gap-2 rounded-lg [&::-webkit-details-marker]:hidden', buttonClassName)}>{label}</summary>
      <div className={cx('absolute z-40 mt-2 min-w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1.5 text-sm text-slate-700 shadow-lift', align === 'right' ? 'right-0' : 'left-0')}>
        {children}
      </div>
    </details>
  );
}

export function MenuItem({ href, children, icon }: { href: string; children: ReactNode; icon?: ReactNode }) {
  return (
    <a href={href} className="flex items-center gap-2.5 px-3.5 py-2 hover:bg-slate-50 hover:text-slate-900 [&_svg]:size-4 [&_svg]:text-slate-400">
      {icon}
      {children}
    </a>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-3.5 pt-2 pb-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-400">{children}</div>;
}

export function MenuDivider() {
  return <div className="my-1.5 border-t border-slate-100" />;
}
