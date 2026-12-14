import type { ReactNode } from 'react';
import Link from 'next/link';
import { CalendarX2, ChevronLeft, ChevronRight, Save, Wand2, Wallet, Whistle } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { CrewPicks, CrewSelect, CrewWarnings, type BoardInfo } from '@/components/office/CrewBoard';
import { ConfirmWarnings } from '@/components/office/fields';
import { SectionTabs } from '@/components/people/SectionTabs';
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
import { crewBoard, type OfficialRow } from '@/lib/office/officials';
import { awayLookup } from '@/lib/people/official-availability';
import { saveCrewBoard } from '../actions';
import { officialsTabs } from '../tabs';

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
  const at = (gameId: number, role: string, slot: number) => board.assignments.find(a => a.gameId === gameId && a.role === role && a.slot === slot);
  const isAway = awayLookup(board.away);
  const byDate = new Map<string, typeof board.games>();
  for (const g of board.games) byDate.set(g.date, [...(byDate.get(g.date) || []), g]);
  const range = (f: string, d = days) => `${b}/officials/assign?from=${f}&days=${d}`;
  const open = board.games.reduce((n, g) => n + OFFICIAL_ROLES.reduce((m, r) => m + PLACES[r] - board.assignments.filter(a => a.gameId === g.id && a.role === r).length, 0), 0);
  const abbr = (id: number) => tm.get(id)?.abbr ?? '?';

  // what the live checks need: the games, the officials' names, and the days they're away
  const info: BoardInfo = {
    games: Object.fromEntries(board.games.map(g => [g.id, { id: g.id, date: g.date, time: g.time, homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, label: `${abbr(g.awayTeamId)} at ${abbr(g.homeTeamId)}` }])),
    names: Object.fromEntries(board.officials.map(x => [x.id, `${x.firstName} ${x.lastName}`])),
    away: {},
  };
  for (const a of board.away) (info.away[a.officialId] ??= []).push({ startsOn: a.startsOn, endsOn: a.endsOn, note: a.note });
  const initial: Record<string, string> = {};
  for (const g of board.games) {
    for (const role of OFFICIAL_ROLES) for (let slot = 1; slot <= PLACES[role]; slot++) initial[`crew_${g.id}_${role}_${slot}`] = String(at(g.id, role, slot)?.officialId ?? '');
  }

  // the choices for a place: the officials of the role, those away that day apart, with their note
  const label = (x: OfficialRow) => `${x.lastName}, ${x.firstName}${x.number ? ` #${x.number}` : ''}${x.active ? '' : ' (inactive)'}`;
  const choices = new Map<string, ReactNode>();
  const options = (role: string, date: string) => {
    const k = `${role}:${date}`;
    if (!choices.has(k)) {
      const list = board.officials.filter(x => x.role === role && (x.active || onBoard.has(x.id)));
      const free = list.filter(x => !isAway(x.id, date));
      const away = list.filter(x => isAway(x.id, date));
      choices.set(k, (
        <>
          <option value="">—</option>
          {away.length ? <optgroup label="Available">{free.map(x => <option key={x.id} value={x.id}>{label(x)}</option>)}</optgroup> : free.map(x => <option key={x.id} value={x.id}>{label(x)}</option>)}
          {away.length > 0 && (
            <optgroup label="Away that day">
              {away.map(x => {
                const note = isAway(x.id, date)?.note;
                return <option key={x.id} value={x.id}>{label(x)}: away{note ? `, ${note}` : ''}</option>;
              })}
            </optgroup>
          )}
        </>
      ));
    }
    return choices.get(k);
  };

  return (
    <>
      <PageHeader
        title="Officials"
        subtitle={`${formatDay(from, 'medium')} to ${formatDay(to, 'medium')} · ${board.games.length} game${board.games.length === 1 ? '' : 's'} · ${open} open place${open === 1 ? '' : 's'}`}
      />
      <SectionTabs tabs={officialsTabs(b, o.isAdmin)} active="assign" />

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
        <ActionForm action={saveCrewBoard.bind(null, slug)}>
          <CrewPicks info={info} initial={initial}>
            <input type="hidden" name="from" value={from} />
            <input type="hidden" name="days" value={days} />
            {suggest && (
              <Notice tone={board.suggested.size ? 'info' : 'warning'}>
                {board.suggested.size
                  ? `${board.suggested.size} empty place${board.suggested.size === 1 ? '' : 's'} filled in with the least busy free officials, marked in yellow. Officials away that day are left out. Nothing is saved until you save.`
                  : 'Nobody is free for the empty places. Add officials, or make some active again.'}
              </Notice>
            )}
            <ConfirmWarnings label="Assign them anyway" />
            <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 p-2 shadow-sm backdrop-blur">
              <SubmitButton icon={<Save className="size-4" aria-hidden />} pendingText="Saving…">Save crews</SubmitButton>
              {!suggest && open > 0 && (
                <ButtonLink href={`${range(from)}&suggest=1`} variant="secondary" icon={<Wand2 className="size-4" aria-hidden />}>Fill empty places</ButtonLink>
              )}
              {suggest && <Link href={range(from)} className="px-2 text-sm font-medium text-slate-600 hover:underline">Clear suggestions</Link>}
            </div>

            {[...byDate.entries()].map(([date, list]) => {
              const awayToday = active.filter(x => isAway(x.id, date));
              return (
                <Card key={date}>
                  <CardHeader title={formatDay(date, 'long')} subtitle={`${list.length} game${list.length === 1 ? '' : 's'}`} />
                  {awayToday.length > 0 && (
                    <p className="flex items-start gap-2 border-b border-slate-100 bg-amber-50/70 px-4 py-2 text-xs text-amber-900 sm:px-5">
                      <CalendarX2 className="mt-px size-3.5 shrink-0" aria-hidden />
                      <span>
                        <span className="font-semibold">Away that day: </span>
                        {awayToday.map((x, i) => {
                          const note = isAway(x.id, date)?.note;
                          return <span key={x.id}>{i > 0 && ', '}{x.firstName} {x.lastName}{note ? ` (${note})` : ''}</span>;
                        })}
                      </span>
                    </p>
                  )}
                  <ul className="divide-y divide-slate-100">
                    {list.map(g => {
                      const played = g.status === 'final' || g.status === 'live';
                      return (
                        <li key={g.id} id={`game-${g.id}`} className="scroll-mt-24 px-4 py-3 sm:px-5">
                          <input type="hidden" name="g" value={g.id} />
                          <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <span className="w-20 text-sm text-slate-500">{formatTime(g.time)}</span>
                            <Link href={`${b}/games/${g.id}`} className="font-semibold hover:underline">
                              {abbr(g.awayTeamId)} at {abbr(g.homeTeamId)}
                            </Link>
                            {g.venue && <span className="text-xs text-slate-500">{g.venue}</span>}
                            {g.gameType !== 'regular' && <span className="text-xs font-semibold uppercase text-slate-500">{g.gameType}</span>}
                            {g.status !== 'scheduled' && <span className="text-xs font-semibold uppercase text-slate-500">{g.status}</span>}
                            {o.isAdmin && (
                              <Link href={`${b}/officials/games/${g.id}?back=${encodeURIComponent(`${range(from)}#game-${g.id}`)}`}
                                className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
                                <Wallet className="size-3.5" aria-hidden /> Fees and expenses
                              </Link>
                            )}
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                            {OFFICIAL_ROLES.flatMap(role => Array.from({ length: PLACES[role] }, (_, i) => i + 1).map(slot => {
                              const cur = at(g.id, role, slot);
                              const name = `crew_${g.id}_${role}_${slot}`;
                              return (
                                <div key={`${role}${slot}`}>
                                  <CrewSelect name={name} label={`${ROLE_LABEL[role]} ${slot}`} suggested={board.suggested.has(`${g.id}:${role}:${slot}`)} disabled={played && !o.isAdmin}>
                                    {options(role, g.date)}
                                  </CrewSelect>
                                  {played && !o.isAdmin && cur && <input type="hidden" name={name} value={cur.officialId} />}
                                </div>
                              );
                            }))}
                          </div>
                          <CrewWarnings gameId={g.id} />
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              );
            })}
            <SubmitButton icon={<Save className="size-4" aria-hidden />} pendingText="Saving…">Save crews</SubmitButton>
          </CrewPicks>
        </ActionForm>
      )}
    </>
  );
}
