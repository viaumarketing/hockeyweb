import Link from 'next/link';
import { CalendarRange, Plus, Whistle } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { OfficialFields } from '@/components/office/OfficialFields';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay } from '@/lib/dates';
import { officeScorekeeper, qs } from '@/lib/office/context';
import { ROLE_LABEL, type OfficialRole } from '@/lib/office/crews';
import { officialList } from '@/lib/office/officials';
import { createOfficial } from './actions';

export const metadata = { title: 'Officials' };

export default async function OfficialsPage({ params, searchParams }: PageProps<'/office/[league]/officials'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeScorekeeper(slug);
  const b = o.base;
  const list = await officialList(o.league.id, o.league.timezone);
  const show = qs(sp.show) === 'inactive' ? 'inactive' : qs(sp.show) === 'all' ? 'all' : 'active';
  const shown = list.filter(x => (show === 'all' ? true : show === 'active' ? x.active : !x.active));
  const inactive = list.filter(x => !x.active).length;

  return (
    <>
      <PageHeader
        title="Officials"
        subtitle="Referees and linesmen, their games and their crews."
        actions={<ButtonLink href={`${b}/officials/assign`} icon={<CalendarRange className="size-4" aria-hidden />}>Assign crews</ButtonLink>}
      />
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
                  {shown.map(x => (
                    <tr key={x.id}>
                      <td>
                        <Link href={`${b}/officials/${x.id}`} className="font-semibold text-slate-900 hover:underline">{x.lastName}, {x.firstName}</Link>
                        {!x.active && <Badge className="ml-2">Inactive</Badge>}
                      </td>
                      <td>{ROLE_LABEL[x.role as OfficialRole] ?? x.role}</td>
                      <td className="num">{x.number ?? ''}</td>
                      <td>{x.level ?? ''}</td>
                      <td className="num">{x.worked}</td>
                      <td className="num">{x.upcoming}</td>
                      <td>{x.nextDate ? formatDay(x.nextDate, 'short') : <span className="text-slate-400">–</span>}</td>
                    </tr>
                  ))}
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
