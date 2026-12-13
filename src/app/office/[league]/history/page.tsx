import type { Metadata } from 'next';
import Link from 'next/link';
import { History, X } from 'lucide-react';
import { HistoryList } from '@/components/people/HistoryList';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { adminOffice, idOf } from '@/lib/people/context';
import {
  cursorText, dayParam, historyPage, historyPeople, historySubject, parseCursor, parseThing, type HistoryFilter,
} from '@/lib/people/history';
import { AREAS, isArea } from '@/lib/people/history-text';

export const metadata: Metadata = { title: 'Change history' };

export default async function HistoryPage({ params, searchParams }: PageProps<'/office/[league]/history'>) {
  const o = await adminOffice((await params).league);
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  let from = dayParam(one('from')), to = dayParam(one('to'));
  if (from && to && from > to) [from, to] = [to, from];
  const area = one('area');
  const f: HistoryFilter = {
    area: isArea(area) ? area : null,
    user: idOf(one('user')),
    game: idOf(one('game')),
    player: idOf(one('player')),
    team: idOf(one('team')),
    thing: parseThing(one('thing')),
    from,
    to,
  };
  const before = parseCursor(one('before'));
  const [page, people, subject] = await Promise.all([
    historyPage(o.league, f, { before }),
    historyPeople(o.league.id),
    historySubject(o.league, f),
  ]);

  const href = (p: Partial<Record<keyof HistoryFilter | 'before', string | number | null>>) => {
    const all: Record<string, string | number | null | undefined> = {
      area: f.area, user: f.user, from: f.from, to: f.to, game: f.game, player: f.player, team: f.team,
      thing: f.thing ? `${f.thing.table}:${f.thing.id}` : null, ...p,
    };
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(all)) if (v != null && v !== '') u.set(k, String(v));
    const s = u.toString();
    return `${o.base}/history${s ? `?${s}` : ''}`;
  };
  const picked = !!(f.area || f.user || f.from || f.to);
  const narrowed = picked || !!subject;
  const keep = (['game', 'player', 'team'] as const).filter(k => f[k]);

  return (
    <>
      <PageHeader
        title="Change history"
        subtitle="Who changed a score, a roster, a suspension or a setting, when, and what it was before. The database records every save as it happens, so nothing is left out and nobody can edit the history."
      />

      <form action={`${o.base}/history`} className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
        {keep.map(k => <input key={k} type="hidden" name={k} value={String(f[k])} />)}
        {f.thing && <input type="hidden" name="thing" value={`${f.thing.table}:${f.thing.id}`} />}
        <label className="col-span-2 block text-xs font-medium text-slate-500 sm:col-span-1">
          What
          <Select name="area" defaultValue={f.area ?? ''} className="mt-1 sm:w-56">
            <option value="">Everything</option>
            {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.label}</option>)}
          </Select>
        </label>
        <label className="col-span-2 block text-xs font-medium text-slate-500 sm:col-span-1">
          Who
          <Select name="user" defaultValue={f.user ? String(f.user) : ''} className="mt-1 sm:w-48">
            <option value="">Everyone</option>
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            {f.user && !people.some(p => p.id === f.user) && <option value={f.user}>Someone else</option>}
          </Select>
        </label>
        <label className="block text-xs font-medium text-slate-500">
          From
          <Input type="date" name="from" defaultValue={f.from ?? ''} className="mt-1 sm:w-40" />
        </label>
        <label className="block text-xs font-medium text-slate-500">
          To
          <Input type="date" name="to" defaultValue={f.to ?? ''} className="mt-1 sm:w-40" />
        </label>
        <div className="col-span-2 flex items-center gap-3 sm:col-span-1">
          <Button type="submit" variant="secondary">Show</Button>
          {picked && (
            <Link href={href({ area: null, user: null, from: null, to: null })} className="text-sm font-medium text-slate-500 hover:text-slate-800">
              Clear
            </Link>
          )}
        </div>
      </form>

      {subject && (
        <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-brand/5 px-3 py-2 text-sm text-slate-700 ring-1 ring-brand/10">
          <span>
            The history of{' '}
            {subject.href ? <Link href={subject.href} className="font-semibold text-slate-900 hover:underline">{subject.text}</Link> : <b className="text-slate-900">{subject.text}</b>}
          </span>
          <Link href={href({ game: null, player: null, team: null, thing: null })} className="ml-auto inline-flex items-center gap-1 font-medium text-brand hover:underline">
            <X className="size-3.5" aria-hidden /> Show everything
          </Link>
        </p>
      )}

      <Card className="overflow-hidden">
        {page.saves.length === 0 ? (
          <Empty className="py-14" icon={<History />} title={narrowed || before ? 'No changes match' : 'No changes yet'}>
            {narrowed || before
              ? 'Try another area, person or dates.'
              : 'What the league office, editors, team managers and scorekeepers change from now on shows here.'}
          </Empty>
        ) : (
          <HistoryList saves={page.saves} tz={o.league.timezone} personHref={id => href({ user: id, before: null })} />
        )}
      </Card>

      {(before || page.next) && (
        <div className="mt-4 flex items-center justify-between text-sm">
          {before ? <Link className="font-medium text-brand hover:underline" href={href({ before: null })}>← Newest changes</Link> : <span />}
          {page.next && <Link className="font-medium text-brand hover:underline" href={href({ before: cursorText(page.next) })}>Older changes →</Link>}
        </div>
      )}
      <p className="mt-4 text-xs text-slate-500">
        Times are the league’s ({o.league.timezone.replace(/_/g, ' ')}). The clock ticking during a game isn’t listed, and neither are the shots and lineups entered before a game is final; changes to them afterwards are.
      </p>
    </>
  );
}
