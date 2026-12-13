'use client';
// A filter that applies itself: choosing an option loads the page with it (keeping the form's
// other fields, leaving out empty ones). Without JavaScript the form's Go button does it.
import { usePathname, useRouter } from 'next/navigation';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from '@/lib/cx';

export function AutoSelect({ label, className, children, ...rest }: ComponentProps<'select'> & { label: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <label className={cx('flex min-w-0 items-center gap-2 text-sm', className)}>
      <span className="shrink-0 font-medium text-slate-600">{label}</span>
      <select
        {...rest}
        className="h-9 min-w-0 rounded-lg border border-slate-300 bg-white py-1 pl-2.5 pr-8 text-sm text-slate-900 shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
        onChange={e => {
          const form = e.currentTarget.form;
          if (!form) return;
          const qs = new URLSearchParams();
          for (const [k, v] of new FormData(form)) if (typeof v === 'string' && v !== '') qs.set(k, v);
          const action = form.getAttribute('action') || pathname;
          router.push(qs.size ? `${action}?${qs}` : action, { scroll: false });
        }}
      >
        {children}
      </select>
    </label>
  );
}
