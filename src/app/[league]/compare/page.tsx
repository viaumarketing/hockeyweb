// Players side by side (?p=12&p=34, two or three of them): search to add players, then this season's
// and their career regular-season numbers, the leader of each row marked. Goalies compare with goalies.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Search, Users } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { CompareTable } from '@/components/site/CompareTable';
import { Page } from '@/components/site/Section';
import { Avatar } from '@/components/ui/Avatar';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { posName } from '@/lib/hockey/format';
import { siteT } from '@/lib/i18n/server';
import { getCurrentSeason, href } from '@/lib/leagues';
import { compareQuery, comparedIds, comparePlayers, MAX_COMPARE } from '@/lib/site/compare';
import { one, siteOr404 } from '@/lib/site/params';
import { queryWords, searchSite } from '@/lib/site/search';

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/compare'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const ids = comparedIds((await searchParams).p);
  const c = ids.length ? await comparePlayers(site.league, ids) : null;
  const names = c?.players.map(p => p.name) ?? [];
  const t = await siteT(site.league);
  return {
    title: names.length > 1 ? `${names.join(t(' vs |join'))}` : t('Compare players'),
    description: t('Compare {league} players side by side: this season and career.', { league: site.league.name }),
    robots: names.length ? { index: false } : undefined,
  };
}

export default async function ComparePage({ params, searchParams }: PageProps<'/[league]/compare'>) {
  const site = await siteOr404((await params).league);
  const { league } = site;
  const t = await siteT(league);
  const sp = await searchParams;
  const ids = comparedIds(sp.p);
  const q = one(sp.q).trim().slice(0, 80);
  const [c, season] = await Promise.all([comparePlayers(league, ids), getCurrentSeason(league.id)]);
  const chosen = c.players.map(p => p.id);
  const base = href(site, '/compare');
  const link = (list: number[], query?: string) => `${base}${compareQuery(list, query)}`;
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const full = chosen.length >= MAX_COMPARE;
  const found = !full && queryWords(q).length ? await searchSite(league.id, season?.id ?? null, q) : null;
  const hits = found
    ? [...found.players, ...found.alumni].filter(h => !chosen.includes(h.id) && (!chosen.length || (h.position === 'G') === c.goalie)).slice(0, 12)
    : [];

  return (
    <Page>
      <PageHeader title={t('Compare players')} subtitle={t('Two or three players side by side: this season and their careers, with the leader of each stat marked.')} />
      {c.left.length > 0 && (
        <Notice tone="info" className="mb-6">
          {t.n(c.left.length, 'Goalies compare with goalies, and skaters with skaters: {names} was left out.', 'Goalies compare with goalies, and skaters with skaters: {names} were left out.', { names: c.left.map(x => x.name).join(t(' and ')) })}
        </Notice>
      )}

      <Card className="mb-8">
        <CardHeader title={full ? t('Players') : chosen.length ? (c.goalie ? t('Add a goalie') : t('Add a skater')) : t('Pick the players')}
          subtitle={full ? t('You’re comparing {n} players, the most at once: remove one to add another.', { n: MAX_COMPARE }) : chosen.length === 1 ? t('Add one or two players to compare with.') : chosen.length ? t('Add one more, or compare these two.') : t('Search for the first player.')} />
        {!full && (
          <CardBody>
            <form action={base} method="get" role="search" className="flex flex-wrap gap-2">
              {chosen.map(id => <input key={id} type="hidden" name="p" value={id} />)}
              <label htmlFor="compare-q" className="sr-only">{t('Player’s name')}</label>
              <div className="relative min-w-0 flex-1 basis-64">
                <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                <input id="compare-q" name="q" type="search" defaultValue={q} placeholder={t('Player’s name')} maxLength={80} autoComplete="off"
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
              </div>
              <button type="submit" className={buttonClass('primary', 'md')}>{t('Search|button')}</button>
            </form>
            {q && !queryWords(q).length && <p className="mt-3 text-sm text-slate-500">{t('Type at least two letters of the name.')}</p>}
            {found && (hits.length ? (
              <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {hits.map(h => (
                  <li key={h.id}>
                    <Link href={link([...chosen, h.id])} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 hover:border-brand hover:bg-brand-soft/30">
                      <Avatar name={`${h.firstName} ${h.lastName}`} photoKey={h.photoKey} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-slate-900">{h.firstName} {h.lastName}</span>
                        <span className="flex items-center gap-1 text-xs text-slate-500">
                          {h.team && <TeamLogo team={h.team} size={14} />}
                          {[h.team ? h.team.abbr || h.team.name : t('Not on a roster this season'), posName(h.position) ? t(posName(h.position)) : ''].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <Plus className="size-4 shrink-0 text-brand" aria-hidden /><span className="sr-only">{t('Add to the comparison')}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-slate-500">{t(chosen.length ? (c.goalie ? 'No goalie matches “{q}”. Check the spelling, or try the last name.' : 'No skater matches “{q}”. Check the spelling, or try the last name.') : 'No player matches “{q}”. Check the spelling, or try the last name.', { q })}</p>
            ))}
          </CardBody>
        )}
      </Card>

      {c.players.length === 0 ? (
        <Empty icon={<Users />} title={t('No players picked yet')}>{t('Search above, or use Compare on a player’s page.')}</Empty>
      ) : (
        <div className="space-y-6">
          <CompareTable
            title={t('This season')}
            subtitle={season ? t('{season}, regular season', { season: season.name }) : t('Regular season')}
            players={c.players}
            rows={c.seasonRows}
            playerHref={playerHref}
            removeHref={id => link(chosen.filter(x => x !== id))}
            blank={c.players.every(p => !p.season)}
            empty={c.players.length > 1 ? t('None of these players has played this season.') : t('No games this season yet.')}
          />
          <CompareTable
            title={t('Career')}
            subtitle={t('Regular season, in the {league}: {list}', { league: league.shortName || league.name, list: c.players.map(p => `${p.name.split(' ').slice(-1)[0]} ${t.n(p.seasons, '{n} season', '{n} seasons')}`).join(', ') })}
            players={c.players}
            rows={c.careerRows}
            playerHref={playerHref}
            blank={c.players.every(p => !p.career)}
            empty={t('No games yet.')}
          />
          {c.players.length === 1 && <p className="text-sm text-slate-600">{t('Add a player above to see who leads each stat.')}</p>}
        </div>
      )}
    </Page>
  );
}
