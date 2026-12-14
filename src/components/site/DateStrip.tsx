// The week around the day a scoreboard shows: each day a link, days with games marked.
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import type { DayPick, StripDay } from '@/lib/site/days';
import { dayText, weekdayText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export async function DateStrip({ strip, pick, link, t: given }: { strip: StripDay[]; pick: DayPick; link: (date: string) => string; t?: Translator }) {
  const t = await siteText(given);
  return (
    <nav aria-label={t('Choose a day')} className="flex items-stretch gap-1.5">
      <Link
        href={pick.prev ? link(pick.prev) : '#'}
        aria-disabled={!pick.prev}
        aria-label={t('Previous day with games')}
        className={cx('flex w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-card hover:bg-slate-50', !pick.prev && 'pointer-events-none opacity-40')}
      >
        <ChevronLeft className="size-5" />
      </Link>
      <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {strip.map(d => {
          return (
            <Link
              key={d.date}
              href={link(d.date)}
              aria-current={d.selected ? 'date' : undefined}
              className={cx(
                'flex min-w-14 flex-1 flex-col items-center rounded-xl border px-2 py-1.5 text-center transition-colors',
                d.selected ? 'border-brand bg-brand text-brand-contrast shadow-card' : cx('border-slate-200 bg-white hover:bg-slate-50', d.hasGames ? 'text-slate-800' : 'text-slate-400'),
              )}
            >
              <span className="text-[0.6875rem] font-semibold uppercase tracking-wide opacity-80">{d.isToday ? t('Today') : weekdayText(t, d.date)}</span>
              <span className="font-display text-lg font-bold leading-tight">{dayText(t, d.date, 'day')}</span>
              <span aria-hidden className={cx('mt-0.5 size-1.5 rounded-full', d.hasGames ? (d.selected ? 'bg-brand-contrast' : 'bg-accent') : 'bg-transparent')} />
              {d.hasGames && <span className="sr-only">{t('(games)')}</span>}
            </Link>
          );
        })}
      </div>
      <Link
        href={pick.next ? link(pick.next) : '#'}
        aria-disabled={!pick.next}
        aria-label={t('Next day with games')}
        className={cx('flex w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-card hover:bg-slate-50', !pick.next && 'pointer-events-none opacity-40')}
      >
        <ChevronRight className="size-5" />
      </Link>
    </nav>
  );
}
