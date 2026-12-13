import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

export function Stat({ label, value, hint, icon, className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cx('card p-4', className)}>
      <div className="flex items-center justify-between">
        <p className="eyebrow">{label}</p>
        {icon && <span className="text-slate-400 [&_svg]:size-4">{icon}</span>}
      </div>
      <p className="mt-2 font-display text-3xl font-extrabold tabular-nums text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
