import type { Metadata } from 'next';
import Link from 'next/link';
import { Hourglass, Settings2 } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { invalidateLeague } from '@/lib/cache';
import { formatStamp } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { teamsOffice } from '@/lib/people/context';
import { OPEN_WAIVER, WAIVER_STATUS, WAIVER_TONE } from '@/lib/people/movement-text';
import { tradeCounts } from '@/lib/people/trades';
import { describeRule, whenText } from '@/lib/people/waiver-rule';
import { leagueRule, leagueWaivers, settleWaivers, type WaiverView } from '@/lib/people/waivers';
import { movementTabs } from '../tabs';

export const metadata: Metadata = { title: 'Waivers' };

export default async function WaiversPage({ params }: PageProps<'/office/[league]/movement/waivers'>) {
  const o = await teamsOffice((await params).league);
  const { league } = o;
  if ((await settleWaivers(league.id)).length) invalidateLeague(league.id);
  const [rule, open, past, teams, tc] = await Promise.all([
    leagueRule(league),
    leagueWaivers(league.id, { statuses: OPEN_WAIVER }),
    leagueWaivers(league.id, { statuses: ['claimed', 'cleared', 'cancelled'], limit: 60 }),
    leagueTeams(league.id),
    tradeCounts(league.id),
  ]);
  const full = (id: number | null | undefined) => { const t = id ? teams.get(id) : null; return t ? `${t.city} ${t.name}`.trim() : 'a team since deleted'; };
  const tz = league.timezone;
  const base = `${o.base}/movement/waivers`;
  const outcome = (w: WaiverView) => (w.status === 'claimed' && w.won ? `Claimed by the ${full(w.won.teamId)}`
    : w.status === 'cleared' ? 'Nobody claimed the player: released' : w.note || 'Waivers cancelled');

  return (
    <>
      <PageHeader
        title="Waivers"
        crumbs={[{ href: `${o.base}/movement`, label: 'Trades, waivers & lists' }, { label: 'Waivers' }]}
        actions={o.isAdmin ? <ButtonLink href={`${base}/rule`} variant="secondary" icon={<Settings2 className="size-4" />}>The rule</ButtonLink> : undefined}
      />
      <SectionTabs tabs={movementTabs(o.base, { trades: (tc.pending ?? 0) + (tc.league ?? 0), waivers: open.length })} active="waivers" />

      <Card className="mb-6">
        <CardBody className="flex flex-wrap items-start gap-3">
          <Badge tone={rule.on ? 'green' : 'neutral'}>{rule.on ? 'On' : 'Off'}</Badge>
          <p className="min-w-0 flex-1 text-sm text-slate-700">
            {describeRule(rule)} {rule.on && (rule.order === 'standings' ? 'The team lowest in the standings gets the first claim.' : 'The first claim made comes first.')}
          </p>
          {o.isAdmin && <Link href={`${base}/rule`} className="shrink-0 text-sm font-medium text-brand hover:underline">Change it</Link>}
        </CardBody>
      </Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader title="On waivers now" subtitle="Release a player from a team’s protected list (Player lists) to put them on waivers." />
          {open.length === 0 ? (
            <Empty className="py-10" icon={<Hourglass />} title="Nobody is on waivers" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {open.map(w => (
                <li key={w.id}>
                  <Link href={`${base}/${w.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900">{w.name}{w.position ? <span className="font-normal text-slate-500"> · {w.position}</span> : null}</p>
                      <p className="truncate text-sm text-slate-600">From the {full(w.teamId)}{w.listName ? ` (${w.listName})` : ''}</p>
                      <p className="text-xs text-slate-500">
                        {w.status === 'on' ? `Claims close ${whenText(w.clearsAt, tz)}` : 'Claims closed'} · {w.pendingClaims} claim{w.pendingClaims === 1 ? '' : 's'}
                      </p>
                    </div>
                    <Badge tone={WAIVER_TONE[w.status]}>{WAIVER_STATUS[w.status]}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="min-w-0">
          <CardHeader title="Lately" />
          {past.length === 0 ? (
            <Empty className="py-10" icon={<Hourglass />} title="No waivers yet">Claimed and released players show here.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {past.map(w => (
                <li key={w.id}>
                  <Link href={`${base}/${w.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-900">{w.name} <span className="font-normal text-slate-500">· from the {full(w.teamId)}</span></p>
                      <p className="truncate text-sm text-slate-600">{outcome(w)}</p>
                      <p className="text-xs text-slate-500">{formatStamp(w.endedAt ?? w.placedAt, tz)}</p>
                    </div>
                    <Badge tone={WAIVER_TONE[w.status]}>{WAIVER_STATUS[w.status]}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
