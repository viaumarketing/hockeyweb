// One published player list, team by team (?team= for one team). Players released onto waivers
// show "On waivers" until the claims close.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ListChecks } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm } from '@/components/site/Filters';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { publicList, publicLists, type PublicEntry } from '@/lib/site/lists';
import { one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { safeColor } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]/lists/[slug]'>): Promise<Metadata> {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const l = (await publicLists(site.league.id)).find(x => x.slug === slug);
  const t = await siteT(site.league);
  return l ? { title: l.name, description: l.description || t('{list} of the {league}, team by team.', { list: l.name, league: site.league.name }) } : {};
}

export default async function ListPage({ params, searchParams }: PageProps<'/[league]/lists/[slug]'>) {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const sp = await searchParams;
  const { league } = site;
  const tr = await siteT(league);
  const [team, teams, lists] = await Promise.all([findTeam(league.id, one(sp.team)), leagueTeams(league.id), publicLists(league.id)]);
  const data = await publicList(league.id, slug, team?.id);
  if (!data) notFound();
  const { list, entries } = data;
  const groups = new Map<number, PublicEntry[]>();
  for (const e of entries) groups.set(e.teamId, [...(groups.get(e.teamId) ?? []), e]);
  const others = lists.filter(x => x.id !== list.id);

  return (
    <Page>
      <PageHeader
        eyebrow={<Link href={href(site, '/lists')} className="hover:underline">{tr('Player lists')}</Link>}
        title={list.name}
        subtitle={list.description || undefined}
        actions={(
          <FilterForm action={href(site, `/lists/${list.slug}`)}>
            <AutoSelect key={`t${team?.id ?? ''}`} label={tr('Team')} name="team" defaultValue={team?.slug ?? ''}>
              <option value="">{tr('All teams')}</option>
              {[...teams.values()].filter(t => t.active || t.id === team?.id).sort((a, b) => a.city.localeCompare(b.city)).map(t => <option key={t.id} value={t.slug}>{t.city} {t.name}</option>)}
            </AutoSelect>
            {others.map(o => <Link key={o.id} href={href(site, `/lists/${o.slug}`)} className={buttonClass('secondary', 'sm')}>{o.name}</Link>)}
          </FilterForm>
        )}
      />
      {groups.size === 0 ? (
        <Empty icon={<ListChecks />} title={team ? tr('No players on this list for the {team} yet', { team: `${team.city} ${team.name}`.trim() }) : tr('No players on this list yet')} />
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          {[...groups.entries()].map(([tid, rows]) => {
            const t = teams.get(tid);
            const held = rows.filter(e => !e.onWaivers).length;
            return (
              <section key={tid} className="card overflow-hidden" style={{ borderTop: `4px solid ${safeColor(t?.primaryColor, '#64748b')}` }}>
                <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
                  <h2 className="flex min-w-0 items-center gap-2 font-display text-lg font-bold uppercase tracking-wide text-slate-900">
                    {t && <TeamLogo team={t} size={26} />}
                    {t ? <Link href={href(site, `/teams/${t.slug}`)} className="truncate hover:underline">{t.city} {t.name}</Link> : tr('A team since deleted')}
                  </h2>
                  <span className="shrink-0 text-sm text-slate-500">{held}{list.maxSize ? ` / ${list.maxSize}` : ''}</span>
                </header>
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <caption className="sr-only">{tr('{list}: {team}', { list: list.name, team: t ? `${t.city} ${t.name}` : tr('team') })}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className="!pl-5">{tr('Player')}</th>
                        <th scope="col">{tr('Pos')}</th>
                        <th scope="col" className="num">{tr('Born')}</th>
                        <th scope="col" className="!pr-5">{tr('Hometown / team')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(e => (
                        <tr key={e.id}>
                          <td className="!pl-5">
                            {e.playerId ? <Link href={href(site, `/players/${e.playerId}`)} className="font-medium text-slate-900 hover:text-brand hover:underline">{e.last}, {e.first}</Link>
                              : <span className="font-medium text-slate-900">{e.last}, {e.first}</span>}
                            {e.onWaivers && (
                              <Link href={href(site, '/transactions')} title={tr('Released, on waivers: other teams can claim this player')} className="ml-2"><Badge tone="amber">{tr('On waivers')}</Badge></Link>
                            )}
                          </td>
                          <td>{e.position ? tr(`${e.position}|position`) : ''}</td>
                          <td className="num">{e.birthYear ?? ''}</td>
                          <td className="!whitespace-normal !pr-5 text-slate-600">{[e.hometown, e.currentTeam].filter(Boolean).join(' · ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </Page>
  );
}
