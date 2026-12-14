// A column heading that sorts the table (a link, so sorted tables can be shared).
import Link from 'next/link';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import { siteText } from '@/lib/site/language';

export async function SortHeader({ label, title, href, active, dir, className, t: given }: {
  label: string; title?: string; href: string; active: boolean; dir: 'asc' | 'desc'; className?: string; t?: Translator;
}) {
  const t = await siteText(given);
  return (
    <th scope="col" aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined} className={cx('num', className)}>
      <Link href={href} scroll={false} title={title ? t('Sort by {column}', { column: title.toLowerCase() }) : undefined} className={cx('inline-flex items-center gap-0.5 hover:text-slate-900', active && 'text-slate-900')}>
        {label}
        {active && (dir === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
      </Link>
    </th>
  );
}
