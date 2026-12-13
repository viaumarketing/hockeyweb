import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

/** The page area every public page sits in. */
export function Page({ children, className, narrow }: { children: ReactNode; className?: string; narrow?: boolean }) {
  return <div className={cx('mx-auto px-4 py-6 sm:px-6 sm:py-8', narrow ? 'max-w-4xl' : 'max-w-7xl', className)}>{children}</div>;
}

/** A section's heading, with a link or control on the right. */
export function SectionTitle({ title, action, id, className }: { title: ReactNode; action?: ReactNode; id?: string; className?: string }) {
  return (
    <div className={cx('mb-3 flex items-end justify-between gap-3', className)}>
      <h2 id={id} className="font-display text-xl font-extrabold uppercase tracking-wide text-slate-900 sm:text-2xl">{title}</h2>
      {action && <div className="shrink-0 text-sm">{action}</div>}
    </div>
  );
}
