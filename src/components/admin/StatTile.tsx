// A number on the dashboard: label, value, and how it moved against the period before.
import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import { cx } from '@/lib/cx';

export function StatTile({ label, value, delta, hint, icon, trend, className }: {
  label: string;
  value: ReactNode;
  /** change against the period before, in percent; up is good */
  delta?: { pct: number; vs: string } | null;
  hint?: ReactNode;
  icon?: ReactNode;
  trend?: ReactNode;
  className?: string;
}) {
  const pct = Math.round(delta?.pct ?? 0);
  const up = pct > 0;
  return (
    <div className={cx('card flex flex-col p-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-500">{label}</p>
        {icon && <span className="text-slate-400 [&_svg]:size-4">{icon}</span>}
      </div>
      <div className="mt-2 flex items-end justify-between gap-3">
        <p className="text-3xl font-semibold tracking-tight text-slate-900">{value}</p>
        {trend}
      </div>
      {delta && Number.isFinite(delta.pct) && (
        <p className={cx('mt-1.5 flex items-center gap-1 text-xs font-medium', up ? 'text-emerald-700' : pct < 0 ? 'text-red-700' : 'text-slate-600')}>
          {up ? <ArrowUpRight className="size-3.5" aria-hidden /> : pct < 0 ? <ArrowDownRight className="size-3.5" aria-hidden /> : <ArrowRight className="size-3.5" aria-hidden />}
          <span>{pct === 0 ? 'Same' : `${up ? '+' : '−'}${Math.abs(pct)}%`}</span>
          <span className="font-normal text-slate-500">{pct === 0 ? 'as' : 'vs'} {delta.vs}</span>
        </p>
      )}
      {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Previous/next page links for long lists. */
export function Pager({ page, total, size, href }: { page: number; total: number; size: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-sm">
      <span className="text-slate-500">Page {page} of {pages} · {total.toLocaleString('en-CA')} in all</span>
      <span className="flex gap-2">
        {page > 1 ? <a href={href(page - 1)} className="rounded-lg px-3 py-1.5 font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">Previous</a> : null}
        {page < pages ? <a href={href(page + 1)} className="rounded-lg px-3 py-1.5 font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">Next</a> : null}
      </span>
    </nav>
  );
}
