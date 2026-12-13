// A row of filters for a page (season, team, month...): a GET form whose selects apply as soon
// as they change. `keep` carries the page's other settings along.
import type { ReactNode } from 'react';
import { buttonClass } from '@/components/ui/Button';
import { cx } from '@/lib/cx';

export function FilterForm({ action, keep = {}, children, className }: {
  action: string;
  keep?: Record<string, string | number | null | undefined>;
  children: ReactNode;
  className?: string;
}) {
  return (
    <form method="get" action={action} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2', className)}>
      {Object.entries(keep).filter(([, v]) => v != null && v !== '').map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
      {children}
      <noscript>
        <button type="submit" className={buttonClass('secondary', 'sm')}>Go</button>
      </noscript>
    </form>
  );
}

/** A link's query string from settings, leaving out empty ones. */
export function qs(params: Record<string, string | number | null | undefined | false>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
