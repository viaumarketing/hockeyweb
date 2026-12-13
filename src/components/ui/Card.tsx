import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

export function Card({ className, children, as: Tag = 'section' }: { className?: string; children: ReactNode; as?: 'section' | 'div' | 'article' }) {
  return <Tag className={cx('card', className)}>{children}</Tag>;
}

export function CardHeader({ title, subtitle, action, className }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <header className={cx('flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5', className)}>
      <div className="min-w-0">
        <h2 className="truncate font-display text-lg font-bold uppercase tracking-wide text-slate-900">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  );
}

export function CardBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx('p-5', className)}>{children}</div>;
}

export function CardFooter({ className, children }: { className?: string; children: ReactNode }) {
  return <footer className={cx('border-t border-slate-100 px-5 py-3 text-sm', className)}>{children}</footer>;
}
