// A list of saves from the change history (lib/people/history.ts), grouped by day: who saved,
// when and where, each change in a sentence, and the values before and after.
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { addDays, formatDay, formatStamp, formatTime, localParts, todayIn } from '@/lib/dates';
import type { Detail, Save } from '@/lib/people/history-text';

function Swatch({ color }: { color?: string | null }) {
  if (!color || !/^#[0-9a-f]{3,8}$/i.test(color)) return null;
  return <span aria-hidden className="mr-1 inline-block size-3 rounded-sm align-[-1px] ring-1 ring-black/10" style={{ background: color }} />;
}

function DetailRow({ d }: { d: Detail }) {
  return (
    <>
      <dt className="text-slate-500">{d.label}</dt>
      <dd className="min-w-0 break-words text-slate-700">
        {d.from !== undefined && (
          <>
            <span className="text-slate-500"><Swatch color={d.swatch?.from} />{d.from}</span>
            <ArrowRight className="mx-1 inline size-3 text-slate-400" aria-label="changed to" />
          </>
        )}
        <span className="font-medium text-slate-900"><Swatch color={d.swatch?.to} />{d.to}</span>
        {d.long && (d.long.from || d.long.to) && (
          <details className="mt-1">
            <summary className="cursor-pointer text-xs font-medium text-brand hover:underline">Show the words before and after</summary>
            <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
              <div>
                <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Before</p>
                <p className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-slate-50 p-2 text-xs text-slate-600 ring-1 ring-slate-200">{d.long.from || 'Nothing'}</p>
              </div>
              <div>
                <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">After</p>
                <p className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-emerald-50/60 p-2 text-xs text-slate-700 ring-1 ring-emerald-200">{d.long.to || 'Nothing'}</p>
              </div>
            </div>
          </details>
        )}
      </dd>
    </>
  );
}

function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === addDays(today, -1)) return 'Yesterday';
  return formatDay(day, 'long');
}

export function HistoryList({ saves, tz, personHref, compact = false }: {
  saves: Save[];
  tz: string;
  /** the history of everything one person saved */
  personHref?: (userId: number) => string;
  /** a short list on another page: no day headings */
  compact?: boolean;
}) {
  const today = todayIn(tz);
  const days: Array<{ day: string; saves: Save[] }> = [];
  for (const s of saves) {
    const day = localParts(s.at, tz).date;
    const last = days[days.length - 1];
    if (last && last.day === day) last.saves.push(s);
    else days.push({ day, saves: [s] });
  }
  return (
    <div>
      {days.map(d => (
        <section key={d.day} aria-label={compact ? undefined : dayLabel(d.day, today)}>
          {!compact && (
            <h2 className="sticky top-0 z-[1] border-b border-slate-100 bg-slate-50/95 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 backdrop-blur sm:px-5">
              {dayLabel(d.day, today)}
            </h2>
          )}
          <ol className="divide-y divide-slate-100">
            {d.saves.map(s => (
              <li key={s.key} className="flex gap-3 px-4 py-3 sm:px-5">
                <Avatar name={s.who} size={32} className="mt-0.5 hidden sm:inline-flex" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                    {personHref && s.userId
                      ? <Link href={personHref(s.userId)} className="font-semibold text-slate-900 hover:text-brand hover:underline">{s.who}</Link>
                      : <span className="font-semibold text-slate-900">{s.who}</span>}
                    {s.role && <Badge>{s.role}</Badge>}
                    {s.where && <span className="text-xs text-slate-500">in {s.where}</span>}
                    <time dateTime={s.at.toISOString()} title={formatStamp(s.at, tz)} className="ml-auto whitespace-nowrap text-xs tabular-nums text-slate-500">
                      {compact ? formatStamp(s.at, tz) : formatTime(localParts(s.at, tz).time)}
                    </time>
                  </div>
                  <ul className="mt-1.5 space-y-2">
                    {s.lines.map((l, i) => (
                      <li key={i} className="text-sm leading-snug text-slate-800">
                        {l.href ? <Link href={l.href} className="hover:text-brand hover:underline">{l.text}</Link> : l.text}
                        {l.details.length > 0 && (
                          <dl className="mt-1 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 border-l-2 border-slate-100 pl-3 text-xs sm:grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)]">
                            {l.details.map((d, j) => <DetailRow key={j} d={d} />)}
                          </dl>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
