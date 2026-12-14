import type { Metadata } from 'next';
import Link from 'next/link';
import { Gavel, ShieldAlert } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatDay } from '@/lib/dates';
import { idOf, teamsOffice } from '@/lib/people/context';
import { leagueSuspensions, leagueTeams, teamAbbr, teamLabel } from '@/lib/people/discipline';
import { STATE_LABEL, type Suspension } from '@/lib/people/suspensions';
import { PendingSuspensions } from '../PendingSuspensions';
import { disciplineTabs } from '../tabs';

export const metadata: Metadata = { title: 'Suspensions' };

const TONE = { active: 'red', upcoming: 'amber', served: 'green', lifted: 'blue', rescinded: 'neutral', pending: 'purple' } as const;
const SHOW = {
  current: { label: 'Current', test: (s: Suspension) => s.current },
  served: { label: 'Served', test: (s: Suspension) => s.state === 'served' },
  ended: { label: 'Lifted or rescinded', test: (s: Suspension) => s.state === 'lifted' || s.state === 'rescinded' },
  all: { label: 'All', test: () => true },
} as const;
type Show = keyof typeof SHOW;

export default async function SuspensionsPage({ params, searchParams }: PageProps<'/office/[league]/discipline/suspensions'>) {
  const o = await teamsOffice((await params).league);
  const sp = await searchParams;
  const show: Show = typeof sp.show === 'string' && sp.show in SHOW ? (sp.show as Show) : 'current';
  const teamId = idOf(sp.team);
  const [every, teamMap] = await Promise.all([leagueSuspensions(o.league.id), leagueTeams(o.league.id)]);
  // a team manager sees their own teams' suspensions: the team it was given with, or the one serving it now
  // (not the automatic ones waiting for the office: they aren't suspensions until it confirms them)
  const all = o.isAdmin ? every : every.filter(s => s.state !== 'pending' && (o.teamIds.includes(s.teamId) || o.teamIds.includes(s.servingTeamId)));
  const mine = all.filter(s => !teamId || s.teamId === teamId || s.servingTeamId === teamId);
  // waiting for the office first
  const list = mine.filter(SHOW[show].test).sort((a, b) => Number(b.state === 'pending') - Number(a.state === 'pending'));
  const pending = o.isAdmin ? mine.filter(s => s.state === 'pending').sort((a, b) => a.id - b.id) : [];
  const href = (p: { show?: string; team?: number | null }) => {
    const u = new URLSearchParams();
    const sh = p.show ?? show;
    const t = p.team === undefined ? teamId : p.team;
    if (sh !== 'current') u.set('show', sh);
    if (t) u.set('team', String(t));
    const s = u.toString();
    return `${o.base}/discipline/suspensions${s ? `?${s}` : ''}`;
  };
  return (
    <>
      <PageHeader title="Discipline" subtitle="Every suspension of the league, worked out from the schedule."
        actions={o.isAdmin ? <ButtonLink href={`${o.base}/discipline/suspensions/new`} icon={<Gavel className="size-4" />}>New suspension</ButtonLink> : undefined} />
      {o.isAdmin && <SectionTabs tabs={disciplineTabs(o.base, { pending: all.filter(s => s.state === 'pending').length })} active="suspensions" />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <nav className="flex flex-wrap gap-1" aria-label="Which suspensions">
          {(Object.keys(SHOW) as Show[]).map(k => (
            <Link key={k} href={href({ show: k })} aria-current={k === show ? 'page' : undefined}
              className={k === show ? 'rounded-full bg-brand px-3 py-1 text-sm font-medium text-white' : 'rounded-full px-3 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100'}>
              {SHOW[k].label} <span className="opacity-70">{mine.filter(SHOW[k].test).length}</span>
            </Link>
          ))}
        </nav>
        <form action={`${o.base}/discipline/suspensions`} className="ml-auto flex items-center gap-2">
          {show !== 'current' && <input type="hidden" name="show" value={show} />}
          <Select name="team" defaultValue={teamId ? String(teamId) : ''} aria-label="Team" className="w-auto">
            <option value="">Every team</option>
            {[...teamMap.values()].filter(t => o.isAdmin || o.teamIds.includes(t.id)).map(t => <option key={t.id} value={t.id}>{teamLabel(t)}</option>)}
          </Select>
          <Button type="submit" variant="secondary">Show</Button>
        </form>
      </div>
      {pending.length > 0 && (
        <div className="mb-6">
          <PendingSuspensions slug={o.league.slug} base={o.base} list={pending} abbr={id => teamAbbr(teamMap.get(id))} from="list" />
        </div>
      )}
      <Card>
        {list.length === 0 ? (
          <Empty className="py-14" icon={<ShieldAlert />} title={show === 'current' ? 'Nobody is suspended' : 'None here'}>
            {teamId ? 'Try every team, or another tab.' : show === 'current' ? 'Suspensions in effect, or starting soon, show here.' : 'Try another tab.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.map(s => (
              <li key={s.id}>
                <Link href={`${o.base}/discipline/suspensions/${s.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">
                      {s.who} <span className="font-normal text-slate-500">· {teamAbbr(teamMap.get(s.servingTeamId))}</span>
                      {!s.public && <Badge className="ml-2">Office only</Badge>}
                    </p>
                    <p className="truncate text-sm text-slate-600">{s.infraction} · {s.lengthText} · from {formatDay(s.startDate)}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <Badge tone={TONE[s.state]}>{STATE_LABEL[s.state]}</Badge>
                    <p className="mt-1 hidden text-xs text-slate-500 sm:block">{s.progressText}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
