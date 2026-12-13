// The week around the day a scoreboard shows: each day a link, days with games marked.
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cx } from '@/lib/cx';
import { DAYS, MONTHS, parseDay } from '@/lib/dates';
import type { DayPick, StripDay } from '@/lib/site/days';

export function DateStrip({ strip, pick, link }: { strip: StripDay[]; pick: DayPick; link: (date: string) => string }) {
  return (
    <nav aria-label="Choose a day" className="flex items-stretch gap-1.5">
      <Link
        href={pick.prev ? link(pick.prev) : '#'}
        aria-disabled={!pick.prev}
        aria-label="Previous day with games"
        className={cx('flex w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-card hover:bg-slate-50', !pick.prev && 'pointer-events-none opacity-40')}
      >
        <ChevronLeft className="size-5" />
      </Link>
      <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {strip.map(d => {
          const dt = parseDay(d.date);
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
              <span className="text-[0.6875rem] font-semibold uppercase tracking-wide opacity-80">{d.isToday ? 'Today' : DAYS[dt.getUTCDay()]}</span>
              <span className="font-display text-lg font-bold leading-tight">{MONTHS[dt.getUTCMonth()]} {dt.getUTCDate()}</span>
              <span aria-hidden className={cx('mt-0.5 size-1.5 rounded-full', d.hasGames ? (d.selected ? 'bg-brand-contrast' : 'bg-accent') : 'bg-transparent')} />
              {d.hasGames && <span className="sr-only">(games)</span>}
            </Link>
          );
        })}
      </div>
      <Link
        href={pick.next ? link(pick.next) : '#'}
        aria-disabled={!pick.next}
        aria-label="Next day with games"
        className={cx('flex w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-card hover:bg-slate-50', !pick.next && 'pointer-events-none opacity-40')}
      >
        <ChevronRight className="size-5" />
      </Link>
    </nav>
  );
}
