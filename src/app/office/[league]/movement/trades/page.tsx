import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { tradeTitle } from '@/components/people/TradeCard';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { formatDay, localParts } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { idOf, teamsOffice } from '@/lib/people/context';
import { TRADE_STATUS, TRADE_TONE } from '@/lib/people/movement-text';
import { leagueTrades, seesTrade, tradeCounts } from '@/lib/people/trades';
import { waiverCounts } from '@/lib/people/waivers';
import { one } from '@/lib/site/params';
import { movementTabs } from '../tabs';

export const metadata: Metadata = { title: 'Trades' };

const SHOWS = {
  all: { label: 'All', statuses: [] as string[] },
  waiting: { label: 'Waiting', statuses: ['pending', 'league'] },
  approved: { label: 'Approved', statuses: ['approved'] },
  ended: { label: 'Turned down or withdrawn', statuses: ['rejected', 'cancelled'] },
};

export default async function TradesPage({ params, searchParams }: PageProps<'/office/[league]/movement/trades'>) {
  const o = await teamsOffice((await params).league);
  const sp = await searchParams;
  const show = (Object.hasOwn(SHOWS, one(sp.show)) ? one(sp.show) : 'all') as keyof typeof SHOWS;
  const [teams, counts, wc] = await Promise.all([leagueTeams(o.league.id), tradeCounts(o.league.id), waiverCounts(o.league.id)]);
  const team = idOf(one(sp.team));
  const teamId = team && teams.has(team) ? team : null;
  // a team manager sees the trades of their own teams
  const list = (await leagueTrades(o.league.id, { statuses: SHOWS[show].statuses, teamId, limit: 300 })).filter(t => seesTrade(o, t));
  const base = `${o.base}/movement/trades`;
  const link = (s: string) => `${base}${qs({ show: s === 'all' ? null : s, team: teamId })}`;
  const waiting = (counts.pending ?? 0) + (counts.league ?? 0);

  return (
    <>
      <PageHeader
        title="Trades"
        crumbs={[{ href: `${o.base}/movement`, label: 'Trades, waivers & lists' }, { label: 'Trades' }]}
        actions={<ButtonLink href={`${base}/new`} icon={<Plus className="size-4" />}>{o.isAdmin ? 'New trade' : 'Propose a trade'}</ButtonLink>}
      />
      <SectionTabs tabs={movementTabs(o.base, { trades: waiting, waivers: wc.on + wc.decide })} active="trades" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PillLinks items={Object.entries(SHOWS).map(([k, v]) => ({ href: link(k), label: v.label, active: show === k }))} />
        <FilterForm action={base} keep={{ show: show === 'all' ? null : show }}>
          <AutoSelect key={`t${teamId ?? ''}`} label="Team" name="team" defaultValue={teamId ? String(teamId) : ''}>
            <option value="">All teams</option>
            {[...teams.values()].map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
          </AutoSelect>
        </FilterForm>
      </div>
      <Card>
        {list.length === 0 ? (
          <Empty className="py-12" icon={<ArrowLeftRight />} title={show === 'all' && !teamId ? 'No trades yet' : 'No trades to show'}
            action={show === 'all' && !teamId ? <ButtonLink href={`${base}/new`} size="sm" variant="secondary">{o.isAdmin ? 'Record the first trade' : 'Propose a trade'}</ButtonLink> : undefined}>
            {show === 'all' && !teamId ? (o.isAdmin ? 'Trades the league records or sends to the teams show here.' : 'Trades your team proposes or is sent show here.') : 'Try another filter.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.map(t => (
              <li key={t.id}>
                <Link href={`${base}/${t.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">{tradeTitle(t.teams.map(x => x.teamId), teams)}</p>
                    <p className="line-clamp-2 text-sm text-slate-600 sm:truncate">{t.items.map(i => i.description).join(' · ')}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <Badge tone={TRADE_TONE[t.status]}>{TRADE_STATUS[t.status]}</Badge>
                    <p className="mt-1 text-xs text-slate-500">
                      {t.effectiveDate ? `Effective ${formatDay(t.effectiveDate, 'medium')}` : formatDay(localParts(t.createdAt, o.league.timezone).date, 'medium')}
                    </p>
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
