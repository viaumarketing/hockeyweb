// Who can't work when: the days officials are away, away now first, then coming up. Officials mark
// their own from their account (My officiating); the office marks them too. Crews that still have
// an official on a day they're away are listed first, to find a replacement.
import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, CalendarCheck, CalendarX2, X } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { AwayFields } from '@/components/office/AwayFields';
import { SelectField } from '@/components/office/fields';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { addDays, formatDay, formatTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeScorekeeper, qs } from '@/lib/office/context';
import { awayConflicts, leagueBlackouts, markedBy, officialList, type BlackoutRow } from '@/lib/office/officials';
import { awayDays, awayPeriod, sortAway } from '@/lib/people/official-availability';
import { addAway, removeAway } from '../actions';
import { officialsTabs } from '../tabs';

export const metadata: Metadata = { title: 'Officials’ availability' };

export default async function AvailabilityPage({ params, searchParams }: PageProps<'/office/[league]/officials/availability'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeScorekeeper(slug);
  const b = o.base;
  const today = todayIn(o.league.timezone);
  const past = qs(sp.show) === 'past';
  const [rows, earlier, conflicts, offs, tm] = await Promise.all([
    leagueBlackouts(o.league.id, { from: today }),
    past ? leagueBlackouts(o.league.id, { before: today, from: addDays(today, -90), limit: 200 }) : Promise.resolve([] as BlackoutRow[]),
    awayConflicts(o.league.id, today, addDays(today, 365)),
    officialList(o.league.id, o.league.timezone),
    leagueTeams(o.league.id),
  ]);
  const { now, next } = sortAway(rows, today);
  const abbr = (id: number) => tm.get(id)?.abbr ?? '?';
  const byId = new Map(rows.map(r => [r.id, r]));
  const awayToday = new Set(now.map(r => r.officialId)).size;
  const conflictGames = new Set(conflicts.map(c => c.gameId)).size;

  const list = (items: BlackoutRow[], showNow: boolean) => (
    <ul className="divide-y divide-slate-100">
      {items.map(p => (
        <li key={p.id} className="flex items-start gap-3 px-4 py-3 sm:px-5">
          <CalendarX2 className={showNow ? 'mt-0.5 size-4 shrink-0 text-amber-600' : 'mt-0.5 size-4 shrink-0 text-slate-400'} aria-hidden />
          <div className="min-w-0 flex-1 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <Link href={`${b}/officials/${p.officialId}`} className="font-semibold text-slate-900 hover:underline">{p.firstName} {p.lastName}</Link>
              {!p.active && <Badge>Inactive</Badge>}
              <span className="text-slate-700">{awayPeriod(p, today)}</span>
              {awayDays(p) > 1 && <span className="text-xs text-slate-500">{awayDays(p)} days</span>}
            </p>
            {p.note && <p className="text-slate-600">{p.note}</p>}
            <p className="text-xs text-slate-500">{markedBy(p)}</p>
          </div>
          {p.endsOn >= today && (
            <form action={removeAway.bind(null, slug, p.id, 'availability')}>
              <SubmitButton variant="ghost" size="xs" icon={<X className="size-3.5" aria-hidden />} aria-label={`Take off ${p.firstName} ${p.lastName}, ${awayPeriod(p, today)}`}>Take off</SubmitButton>
            </form>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <PageHeader
        title="Officials"
        subtitle="Who can’t work when. Officials mark their own days from their account; the office can mark them here too. The crews board shows them as away."
      />
      <SectionTabs tabs={officialsTabs(b, o.isAdmin)} active="availability" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          {conflicts.length > 0 && (
            <Card className="border-amber-200">
              <CardHeader
                title="Crews to fix"
                subtitle={`${conflictGames} game${conflictGames === 1 ? ' has' : 's have'} an official on a day they’re away.`}
              />
              <ul className="divide-y divide-slate-100">
                {conflicts.map(c => {
                  const p = byId.get(c.blackoutId);
                  return (
                    <li key={`${c.gameId}:${c.officialId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm sm:px-5">
                      <AlertTriangle className="size-4 shrink-0 text-amber-600" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="font-semibold text-slate-900">{p ? `${p.firstName} ${p.lastName}` : 'An official'}</span> is on{' '}
                        <Link href={`${b}/games/${c.gameId}`} className="font-medium hover:underline">{abbr(c.awayTeamId)} at {abbr(c.homeTeamId)}</Link>,{' '}
                        {formatDay(c.date, 'short')}, {formatTime(c.time)}{p?.note ? ` (away: ${p.note})` : ''}.
                      </span>
                      <Link href={`${b}/officials/assign?from=${c.date}#game-${c.gameId}`} className="text-sm font-semibold text-brand hover:underline">Find a replacement</Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {!now.length && !next.length ? (
            <Card>
              <Empty className="border-0" icon={<CalendarCheck />} title="Nobody is marked away">
                Officials mark the days they can’t work from their own account, once the office invites them to sign in. You can also mark them here.
              </Empty>
            </Card>
          ) : (
            <>
              {now.length > 0 && (
                <Card>
                  <CardHeader title="Away now" subtitle={`${awayToday} official${awayToday === 1 ? '' : 's'} today`} />
                  {list(now, true)}
                </Card>
              )}
              {next.length > 0 && (
                <Card>
                  <CardHeader title="Coming up" subtitle="Soonest first" />
                  {list(next, false)}
                </Card>
              )}
            </>
          )}

          <div className="flex items-center gap-3">
            <PillLinks items={[
              { href: `${b}/officials/availability`, label: 'From today', active: !past },
              { href: `${b}/officials/availability?show=past`, label: 'The last 90 days too', active: past },
            ]} />
          </div>
          {past && (
            <Card>
              <CardHeader title="Over" subtitle="The last 90 days, latest first" />
              {earlier.length ? list(earlier, false) : <CardBody><p className="text-sm text-slate-500">Nobody was away in the last 90 days.</p></CardBody>}
            </Card>
          )}
        </div>

        <Card className="self-start">
          <CardHeader title="Mark days away" subtitle="For an official who told the office" />
          <CardBody>
            {offs.some(x => x.active) ? (
              <ActionForm action={addAway.bind(null, slug)} className="space-y-4">
                <SelectField name="officialId" label="Official" required defaultValue="">
                  <option value="" disabled>Pick the official…</option>
                  {offs.filter(x => x.active).map(x => <option key={x.id} value={x.id}>{x.lastName}, {x.firstName}{x.number ? ` #${x.number}` : ''}</option>)}
                </SelectField>
                <AwayFields today={today} />
                <SubmitButton icon={<CalendarX2 className="size-4" aria-hidden />}>Mark days away</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-slate-500">The league has no active officials yet.</p>
            )}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
