import Link from 'next/link';
import { CalendarX2, Plus, UserCheck, Whistle } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { OfficialFields } from '@/components/office/OfficialFields';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { addDays, formatDay, todayIn } from '@/lib/dates';
import { officeScorekeeper, qs } from '@/lib/office/context';
import { roleName } from '@/lib/office/crews';
import { leagueBlackouts, officialList } from '@/lib/office/officials';
import { awayWords, sortAway } from '@/lib/people/official-availability';
import { createOfficial } from './actions';
import { officialsTabs } from './tabs';

export const metadata = { title: 'Officials' };

export default async function OfficialsPage({ params, searchParams }: PageProps<'/office/[league]/officials'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeScorekeeper(slug);
  const b = o.base;
  const today = todayIn(o.league.timezone);
  const [list, away] = await Promise.all([
    officialList(o.league.id, o.league.timezone),
    leagueBlackouts(o.league.id, { from: today, to: addDays(today, 30) }),
  ]);
  const show = qs(sp.show) === 'inactive' ? 'inactive' : qs(sp.show) === 'all' ? 'all' : 'active';
  const shown = list.filter(x => (show === 'all' ? true : show === 'active' ? x.active : !x.active));
  const inactive = list.filter(x => !x.active).length;
  // each official's first time away, now or in the next 30 days
  const { now, next } = sortAway(away, today);
  const awayOf = new Map<number, (typeof away)[number]>();
  for (const a of [...now, ...next]) if (!awayOf.has(a.officialId)) awayOf.set(a.officialId, a);

  return (
    <>
      <PageHeader title="Officials" subtitle="Referees and linesmen, their games and their crews, the days they can’t work and their pay." />
      <SectionTabs tabs={officialsTabs(b, o.isAdmin)} active="list" />
      <div className={o.isAdmin ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]' : undefined}>
        <Card className="min-w-0 self-start">
          <CardHeader
            title={`${shown.length} official${shown.length === 1 ? '' : 's'}`}
            action={inactive > 0 ? (
              <PillLinks
                items={[
                  { href: `${b}/officials`, label: 'Active', active: show === 'active' },
                  { href: `${b}/officials?show=inactive`, label: `Inactive (${inactive})`, active: show === 'inactive' },
                  { href: `${b}/officials?show=all`, label: 'All', active: show === 'all' },
                ]}
              />
            ) : undefined}
          />
          {shown.length ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr><th>Name</th><th>Role</th><th className="num">#</th><th>Level</th><th className="num">Worked</th><th className="num">To come</th><th>Next game</th></tr>
                </thead>
                <tbody>
                  {shown.map(x => {
                    const a = awayOf.get(x.id);
                    return (
                      <tr key={x.id}>
                        <td>
                          <Link href={`${b}/officials/${x.id}`} className="font-semibold text-slate-900 hover:underline">{x.lastName}, {x.firstName}</Link>
                          {x.userId && (
                            <span title="Signs in with their own account" className="ml-1.5 inline-flex align-middle text-slate-400">
                              <UserCheck className="size-3.5" aria-hidden /><span className="sr-only">Signs in with their own account</span>
                            </span>
                          )}
                          {!x.active && <Badge className="ml-2">Inactive</Badge>}
                          {a && x.active && (
                            <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-amber-800">
                              <CalendarX2 className="size-3.5" aria-hidden /> {awayWords(a, today)}{a.note ? `: ${a.note}` : ''}
                            </span>
                          )}
                        </td>
                        <td>{roleName(x.role)}</td>
                        <td className="num">{x.number ?? ''}</td>
                        <td>{x.level ?? ''}</td>
                        <td className="num">{x.worked}</td>
                        <td className="num">{x.upcoming}</td>
                        <td>{x.nextDate ? formatDay(x.nextDate, 'short') : <span className="text-slate-400">–</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <Empty icon={<Whistle />} title={list.length ? 'Nobody here' : 'No officials yet'}>
                {list.length ? 'Try the other list.' : o.isAdmin ? 'Add the league’s referees and linesmen, then give games their crews.' : 'The league office hasn’t added officials yet.'}
              </Empty>
            </CardBody>
          )}
        </Card>

        {o.isAdmin && (
          <Card className="self-start">
            <CardHeader title="Add an official" />
            <CardBody>
              <ActionForm action={createOfficial.bind(null, slug)}>
                <OfficialFields />
                <SubmitButton icon={<Plus className="size-4" aria-hidden />}>Add official</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
