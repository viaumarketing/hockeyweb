import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

export function Empty({ icon, title, children, action, className }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-center justify-center rounded-card border border-dashed border-slate-300 bg-white/60 px-6 py-12 text-center', className)}>
      {icon && <div className="mb-3 text-slate-400 [&_svg]:size-8">{icon}</div>}
      <p className="font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-1 max-w-md text-sm text-slate-500">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
