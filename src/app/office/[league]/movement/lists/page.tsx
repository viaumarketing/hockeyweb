import type { Metadata } from 'next';
import Link from 'next/link';
import { ClipboardList, Eye, Lock } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams } from '@/lib/hockey/queries';
import { teamsOffice } from '@/lib/people/context';
import { leagueLists } from '@/lib/people/lists';
import { LIST_KINDS } from '@/lib/people/movement-text';
import { tradeCounts } from '@/lib/people/trades';
import { waiverCounts } from '@/lib/people/waivers';
import { createList } from '../actions';
import { movementTabs } from '../tabs';
import { ListForm } from './ListForm';

export const metadata: Metadata = { title: 'Player lists' };

export default async function ListsPage({ params }: PageProps<'/office/[league]/movement/lists'>) {
  const o = await teamsOffice((await params).league);
  const [lists, teams, tc, wc] = await Promise.all([leagueLists(o.league.id), leagueTeams(o.league.id), tradeCounts(o.league.id), waiverCounts(o.league.id)]);
  // a team manager keeps their own team's part of each list
  const active = [...teams.values()].filter(t => (o.isAdmin ? t.active : o.teamIds.includes(t.id)));
  const base = `${o.base}/movement/lists`;

  return (
    <>
      <PageHeader title="Player lists" crumbs={[{ href: `${o.base}/movement`, label: 'Trades, waivers & lists' }, { label: 'Player lists' }]} />
      <SectionTabs tabs={movementTabs(o.base, { trades: (tc.pending ?? 0) + (tc.league ?? 0), waivers: wc.on + wc.decide })} active="lists" />
      <div className={o.isAdmin ? 'grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : 'grid grid-cols-1 gap-6'}>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {lists.length === 0 ? (
            <Card>
              <Empty className="py-12" icon={<ClipboardList />} title="No lists yet">
                {o.isAdmin
                  ? 'Create the league’s protected list (the players each team holds the rights to) or its affiliate list (who a team may call up).'
                  : 'The league hasn’t made any player list yet.'}
              </Empty>
            </Card>
          ) : lists.map(l => (
            <Card key={l.id}>
              <CardHeader
                title={<Link href={`${base}/${l.id}`} className="hover:underline">{l.name}</Link>}
                subtitle={`${LIST_KINDS[l.kind] ?? 'List'}${l.maxSize ? ` · up to ${l.maxSize} players a team` : ''}${l.exclusive ? ' · one team at a time' : ''}`}
                action={(
                  <span className="flex gap-1.5">
                    {l.public && <Badge tone="blue"><Eye className="mr-1 size-3" aria-hidden />On the site</Badge>}
                    {l.locked && <Badge tone="amber"><Lock className="mr-1 size-3" aria-hidden />Locked</Badge>}
                    {!o.isAdmin && !l.locked && !l.teamEditable && <Badge tone="neutral">The league keeps it</Badge>}
                  </span>
                )}
              />
              <CardBody className="pt-0">
                <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {active.map(t => {
                    const n = l.counts.get(t.id) ?? 0;
                    const full = l.maxSize != null && n >= l.maxSize;
                    return (
                      <li key={t.id}>
                        <Link href={`${base}/${l.id}?team=${t.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50">
                          <span className="min-w-0 truncate text-slate-800">{t.city} {t.name}</span>
                          <span className={full ? 'shrink-0 font-semibold tabular-nums text-amber-700' : 'shrink-0 tabular-nums text-slate-600'}>
                            {n}{l.maxSize ? `/${l.maxSize}` : ''}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </CardBody>
            </Card>
          ))}
        </div>
        {o.isAdmin && (
          <Card className="min-w-0 self-start">
            <CardHeader title="New list" />
            <CardBody>
              <ListForm action={createList.bind(null, o.league.slug)} submit="Create the list" />
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
