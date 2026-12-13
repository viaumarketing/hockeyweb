import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cx } from '@/lib/cx';

export function PageHeader({ title, subtitle, actions, crumbs, eyebrow, className }: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  crumbs?: { href?: string; label: string }[];
  eyebrow?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('mb-6', className)}>
      {crumbs && crumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-2 flex flex-wrap items-center gap-1 text-sm text-slate-500">
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3.5 text-slate-400" aria-hidden />}
              {c.href ? <Link href={c.href} className="hover:text-slate-800 hover:underline">{c.label}</Link> : <span>{c.label}</span>}
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
          <h1 className="font-display text-3xl font-extrabold uppercase tracking-tight text-slate-900 sm:text-4xl">{title}</h1>
          {subtitle && <p className="mt-1.5 max-w-3xl text-slate-600">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
