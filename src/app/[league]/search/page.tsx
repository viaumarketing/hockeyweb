// Search the league's site: teams, players (on a roster this season, then alumni) and news.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page } from '@/components/site/Section';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { posName } from '@/lib/hockey/format';
import { siteDay } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { getCurrentSeason, href } from '@/lib/leagues';
import { one, siteOr404 } from '@/lib/site/params';
import { searchSite, type PlayerHit } from '@/lib/site/search';

export async function generateMetadata({ params }: PageProps<'/[league]/search'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Search'), description: t('Find players, teams and news of the {league}.', { league: site.league.name }), robots: { index: false } };
}

export default async function SearchPage({ params, searchParams }: PageProps<'/[league]/search'>) {
  const site = await siteOr404((await params).league);
  const q = one((await searchParams).q).slice(0, 80);
  const t = await siteT(site.league);
  const season = await getCurrentSeason(site.league.id);
  const r = await searchSite(site.league.id, season?.id ?? null, q);
  const playerRow = (p: PlayerHit) => (
    <li key={p.id}>
      <Link href={href(site, `/players/${p.id}`)} className="flex items-center gap-3 px-5 py-2.5 hover:bg-slate-50">
        <Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={36} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-slate-900">{p.firstName} {p.lastName}</span>
          <span className="block text-xs text-slate-500">{posName(p.position) ? t(posName(p.position)) : ''}{p.number ? ` · #${p.number}` : ''}</span>
        </span>
        {p.team ? <span className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-slate-600"><TeamLogo team={p.team} size={20} />{p.team.abbr || p.team.name}</span>
          : <span className="shrink-0 text-xs text-slate-400">{t('Alumni')}</span>}
      </Link>
    </li>
  );
  const nothing = r.q.length > 0 && !r.players.length && !r.alumni.length && !r.teams.length && !r.news.length;
  return (
    <Page narrow>
      <h1 className="mb-4 font-display text-3xl font-extrabold uppercase tracking-tight text-slate-900 sm:text-4xl">{t('Search')}</h1>
      <form action={href(site, '/search')} method="get" role="search" className="mb-6 flex gap-2">
        <label htmlFor="q" className="sr-only">{t('Player, team or story')}</label>
        <input id="q" name="q" type="search" defaultValue={q} placeholder={t('Player, team or story')} maxLength={80} autoFocus
          className="h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
        <Button type="submit" icon={<Search className="size-4" />}>{t('Search|button')}</Button>
      </form>
      {!r.q.length ? (
        <p className="card px-5 py-8 text-center text-sm text-slate-600">{t('Type at least two letters to search players, teams and news.')}</p>
      ) : nothing ? (
        <p className="card px-5 py-8 text-center text-sm text-slate-600">{t('Nothing matches “{q}”. Try fewer letters, or just a last name.', { q })}</p>
      ) : (
        <div className="grid gap-6">
          {r.teams.length > 0 && (
            <Card>
              <CardHeader title={t('Teams')} />
              <ul className="divide-y divide-slate-100">
                {r.teams.map(x => (
                  <li key={x.id}>
                    <Link href={href(site, `/teams/${x.slug}`)} className="flex items-center gap-3 px-5 py-2.5 font-semibold text-slate-900 hover:bg-slate-50">
                      <TeamLogo team={x} size={28} />{x.city} {x.name}{!x.active && <span className="text-xs font-normal text-slate-400">{t('No longer in the league')}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card>
            <CardHeader title={t('Players')} action={<span className="text-sm text-slate-500">{t.n(r.players.length + r.alumni.length, '{n} found', '{n} found|many')}</span>} />
            {r.players.length + r.alumni.length === 0 ? <p className="px-5 py-6 text-sm text-slate-600">{t('No players match “{q}”.', { q })}</p> : (
              <ul className="divide-y divide-slate-100">{r.players.map(playerRow)}{r.alumni.map(playerRow)}</ul>
            )}
          </Card>
          {r.news.length > 0 && (
            <Card>
              <CardHeader title={t('News')} />
              <ul className="divide-y divide-slate-100">
                {r.news.map(n => (
                  <li key={n.slug}>
                    <Link href={href(site, `/news/${n.slug}`)} className="block px-5 py-3 hover:bg-slate-50">
                      <span className="block font-semibold text-slate-900">{n.title}</span>
                      <span className="block text-xs text-slate-500">{n.publishedAt ? siteDay(t.locale, n.publishedAt.toISOString().slice(0, 10), 'medium') : ''}{n.kind === 'recap' ? ` · ${t('Game recap')}` : ''}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
