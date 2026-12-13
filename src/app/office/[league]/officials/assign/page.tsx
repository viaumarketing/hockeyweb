import Link from 'next/link';
import { AlertTriangle, ChevronLeft, ChevronRight, Save, Wand2, Whistle } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { addDays, formatDay, formatTime, isIsoDay, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeScorekeeper, qs } from '@/lib/office/context';
import { OFFICIAL_ROLES, PLACES, ROLE_LABEL } from '@/lib/office/crews';
import { crewBoard } from '@/lib/office/officials';
import { cx } from '@/lib/cx';
import { saveCrewBoard } from '../actions';

export const metadata = { title: 'Assign crews' };

const DAYS = [7, 14, 28];

export default async function AssignCrewsPage({ params, searchParams }: PageProps<'/office/[league]/officials/assign'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeScorekeeper(slug);
  const b = o.base;
  const today = todayIn(o.league.timezone);
  const from = isIsoDay(qs(sp.from)) ? qs(sp.from) : today;
  const days = DAYS.includes(Number(qs(sp.days))) ? Number(qs(sp.days)) : 7;
  const to = addDays(from, days - 1);
  const suggest = qs(sp.suggest) === '1';
  const [board, tm] = await Promise.all([crewBoard(o.league.id, from, to, suggest), leagueTeams(o.league.id)]);
  const active = board.officials.filter(x => x.active);
  const onBoard = new Set(board.assignments.map(a => a.officialId));
  const options = (role: string) => board.officials.filter(x => x.role === role && (x.active || onBoard.has(x.id)));
  const at = (gameId: number, role: string, slot: number) => board.assignments.find(a => a.gameId === gameId && a.role === role && a.slot === slot);
  const name = new Map(board.officials.map(x => [x.id, `${x.firstName} ${x.lastName}`]));
  const byDate = new Map<string, typeof board.games>();
  for (const g of board.games) byDate.set(g.date, [...(byDate.get(g.date) || []), g]);
  const range = (f: string, d = days) => `${b}/officials/assign?from=${f}&days=${d}`;
  const open = board.games.reduce((n, g) => n + OFFICIAL_ROLES.reduce((m, r) => m + PLACES[r] - board.assignments.filter(a => a.gameId === g.id && a.role === r).length, 0), 0);

  return (
    <>
      <PageHeader
        title="Assign crews"
        crumbs={[{ href: `${b}/officials`, label: 'Officials' }, { label: 'Assign crews' }]}
        subtitle={`${formatDay(from, 'medium')} to ${formatDay(to, 'medium')} · ${board.games.length} game${board.games.length === 1 ? '' : 's'} · ${open} open place${open === 1 ? '' : 's'}`}
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <ButtonLink href={range(addDays(from, -days))} variant="secondary" size="sm" aria-label="Earlier" icon={<ChevronLeft className="size-4" aria-hidden />} />
          <ButtonLink href={range(today)} variant="secondary" size="sm">Today</ButtonLink>
          <ButtonLink href={range(addDays(from, days))} variant="secondary" size="sm" aria-label="Later" icon={<ChevronRight className="size-4" aria-hidden />} />
        </div>
        <PillLinks items={DAYS.map(d => ({ href: range(from, d), label: `${d} days`, active: d === days }))} />
        <form action={`${b}/officials/assign`} className="flex items-center gap-2">
          <input type="hidden" name="days" value={days} />
          <label htmlFor="assign-from" className="text-sm font-medium text-slate-600">From</label>
          <input id="assign-from" type="date" name="from" defaultValue={from} className="h-9 rounded-lg border border-slate-300 px-2 text-sm" />
          <button type="submit" className="text-sm font-semibold text-brand hover:underline">Go</button>
        </form>
      </div>

      {!active.length ? (
        <Empty icon={<Whistle />} title="No active officials" action={o.isAdmin ? <ButtonLink href={`${b}/officials`}>Add officials</ButtonLink> : undefined}>
          Crews are made from the league’s active officials.
        </Empty>
      ) : !board.games.length ? (
        <Empty icon={<Whistle />} title="No games in these dates" action={<ButtonLink href={range(addDays(from, days))} variant="secondary">Later dates</ButtonLink>}>
          Pick other dates to assign crews.
        </Empty>
      ) : (
        <form action={saveCrewBoard.bind(null, slug)} className="space-y-5">
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="days" value={days} />
          {suggest && (
            <Notice tone={board.suggested.size ? 'info' : 'warning'}>
              {board.suggested.size
                ? `${board.suggested.size} empty place${board.suggested.size === 1 ? '' : 's'} filled in with the least busy free officials, marked in yellow. Nothing is saved until you save.`
                : 'Nobody is free for the empty places. Add officials, or make some active again.'}
            </Notice>
          )}
          <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 p-2 shadow-sm backdrop-blur">
            <SubmitButton icon={<Save className="size-4" aria-hidden />} pendingText="Saving…">Save crews</SubmitButton>
            {!suggest && open > 0 && (
              <ButtonLink href={`${range(from)}&suggest=1`} variant="secondary" icon={<Wand2 className="size-4" aria-hidden />}>Fill empty places</ButtonLink>
            )}
            {suggest && <Link href={range(from)} className="px-2 text-sm font-medium text-slate-600 hover:underline">Clear suggestions</Link>}
          </div>

          {[...byDate.entries()].map(([date, list]) => (
            <Card key={date}>
              <CardHeader title={formatDay(date, 'long')} subtitle={`${list.length} game${list.length === 1 ? '' : 's'}`} />
              <ul className="divide-y divide-slate-100">
                {list.map(g => {
                  const played = g.status === 'final' || g.status === 'live';
                  const warn = board.assignments.filter(a => a.gameId === g.id).flatMap(a => (board.clash.get(`${g.id}:${a.officialId}`) || []).map(other => (
                    `${name.get(a.officialId)} also works ${tm.get(other.awayTeamId)?.abbr ?? '?'} at ${tm.get(other.homeTeamId)?.abbr ?? '?'}, ${formatTime(other.time)}`
                  )));
                  return (
                    <li key={g.id} id={`game-${g.id}`} className="scroll-mt-24 px-4 py-3 sm:px-5">
                      <input type="hidden" name="g" value={g.id} />
                      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="w-20 text-sm text-slate-500">{formatTime(g.time)}</span>
                        <Link href={`${b}/games/${g.id}`} className="font-semibold hover:underline">
                          {tm.get(g.awayTeamId)?.abbr ?? '?'} at {tm.get(g.homeTeamId)?.abbr ?? '?'}
                        </Link>
                        {g.venue && <span className="text-xs text-slate-500">{g.venue}</span>}
                        {g.status !== 'scheduled' && <span className="text-xs font-semibold uppercase text-slate-500">{g.status}</span>}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        {OFFICIAL_ROLES.flatMap(role => Array.from({ length: PLACES[role] }, (_, i) => i + 1).map(slot => {
                          const cur = at(g.id, role, slot);
                          const suggested = board.suggested.has(`${g.id}:${role}:${slot}`);
                          const clash = cur && board.clash.has(`${g.id}:${cur.officialId}`);
                          return (
                            <label key={`${role}${slot}`} className="block">
                              <span className="mb-0.5 block text-xs font-medium text-slate-500">{ROLE_LABEL[role]} {slot}</span>
                              <select
                                name={`crew_${g.id}_${role}_${slot}`}
                                defaultValue={cur?.officialId ?? ''}
                                disabled={played && !o.isAdmin}
                                className={cx(
                                  'block h-9 w-full rounded-lg border bg-white px-2 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20',
                                  suggested ? 'border-amber-400 bg-amber-50' : clash ? 'border-red-400' : 'border-slate-300',
                                )}
                              >
                                <option value="">—</option>
                                {options(role).map(x => (
                                  <option key={x.id} value={x.id}>{x.lastName}, {x.firstName}{x.number ? ` #${x.number}` : ''}{x.active ? '' : ' (inactive)'}</option>
                                ))}
                              </select>
                              {played && !o.isAdmin && cur && <input type="hidden" name={`crew_${g.id}_${role}_${slot}`} value={cur.officialId} />}
                            </label>
                          );
                        }))}
                      </div>
                      {warn.length > 0 && (
                        <p className="mt-2 flex items-start gap-1.5 text-xs font-medium text-red-700">
                          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden /> {warn.join('; ')}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
          <SubmitButton icon={<Save className="size-4" aria-hidden />} pendingText="Saving…">Save crews</SubmitButton>
        </form>
      )}
    </>
  );
}
