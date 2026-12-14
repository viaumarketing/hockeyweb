'use client';
// The team and month filters above the replays. Changing one loads the list again; without
// JavaScript the form still works with its button.
import { useRouter } from 'next/navigation';
import { useRef, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { useT } from '@/lib/i18n/client';

const select = 'h-10 min-w-0 flex-1 rounded-lg border-0 bg-white/10 pl-3 pr-8 text-sm font-medium text-white ring-1 ring-inset ring-white/15 focus:ring-2 focus:ring-white/60 sm:flex-none [&>option]:text-slate-900';

export function ReplayFilters({ action, teams, months, team, month }: {
  action: string;
  teams: { value: string; label: string }[];
  months: { value: string; label: string }[];
  team: string;
  month: string;
}) {
  const tr = useT();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const go = () => {
    const fd = new FormData(form.current!);
    const q = new URLSearchParams();
    for (const k of ['team', 'month']) {
      const v = String(fd.get(k) || '');
      if (v) q.set(k, v);
    }
    const qs = q.toString();
    start(() => router.push(`${action}${qs ? `?${qs}` : ''}#replays`, { scroll: false }));
  };
  return (
    <form
      ref={form}
      action={action}
      method="get"
      onSubmit={e => {
        e.preventDefault();
        go();
      }}
      className="flex w-full items-center gap-2 sm:w-auto"
    >
      <label htmlFor="replay-team" className="sr-only">{tr('Team')}</label>
      <select id="replay-team" name="team" defaultValue={team} onChange={go} className={select}>
        <option value="">{tr('All teams')}</option>
        {teams.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      {months.length > 1 && (
        <>
          <label htmlFor="replay-month" className="sr-only">{tr('Month')}</label>
          <select id="replay-month" name="month" defaultValue={month} onChange={go} className={select}>
            <option value="">{tr('Any month')}</option>
            {months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </>
      )}
      <noscript>
        <button type="submit" className="h-10 rounded-lg bg-white px-4 text-sm font-semibold text-slate-900">{tr('Show')}</button>
      </noscript>
      {pending && <Loader2 className="size-4 animate-spin text-white/70" aria-label={tr('Loading')} />}
    </form>
  );
}
