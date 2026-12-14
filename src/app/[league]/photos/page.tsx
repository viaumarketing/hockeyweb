// The league's photo albums, newest first (?team=<slug> for one team's, ?page=). On a team's website:
// that team's albums (its own and its games').
import type { Metadata } from 'next';
import Link from 'next/link';
import { Images } from 'lucide-react';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { Page } from '@/components/site/Section';
import { AlbumCard } from '@/components/site/photos/AlbumCard';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { intParam, one, siteOr404 } from '@/lib/site/params';
import { albumOfTeam, publishedAlbums } from '@/lib/site/photos';

const PER_PAGE = 24;

export async function generateMetadata({ params }: PageProps<'/[league]/photos'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Photos'), description: t('Photos from the {league}’s games and events.', { league: site.league.name }) };
}

export default async function PhotosPage({ params, searchParams }: PageProps<'/[league]/photos'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const tr = await siteT(league);
  const [all, tm] = await Promise.all([publishedAlbums(league.id), leagueTeams(league.id)]);
  const teamsWithPhotos = [...tm.values()].filter(t => all.some(a => albumOfTeam(a, t.id)));
  // a team's website shows its own albums; the league's can show one team's
  const picked = site.teamId ? null : teamsWithPhotos.find(t => t.slug === one(sp.team)) ?? null;
  const teamId = site.teamId ?? picked?.id ?? null;
  const list = teamId ? all.filter(a => albumOfTeam(a, teamId)) : all;
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const page = intParam(sp.page, 1, 1, pages);
  const shown = list.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const base = href(site, '/photos');
  const pageHref = (p: number) => `${base}${qs({ team: picked?.slug, page: p > 1 ? p : null })}`;
  const team = (id: number | null) => (id ? tm.get(id) ?? null : null);

  return (
    <Page>
      <PageHeader
        title={tr('Photos')}
        subtitle={picked ? `${picked.city} ${picked.name}` : undefined}
        actions={!site.teamId && teamsWithPhotos.length > 1 ? (
          <FilterForm action={base}>
            <AutoSelect label={tr('Team')} name="team" defaultValue={picked?.slug ?? ''}>
              <option value="">{tr('All teams')}</option>
              {teamsWithPhotos.map(t => <option key={t.id} value={t.slug}>{`${t.city} ${t.name}`.trim()}</option>)}
            </AutoSelect>
          </FilterForm>
        ) : undefined}
      />
      {shown.length === 0 ? (
        <Empty icon={<Images />} title={tr('No photos yet')}>
          {picked ? `${tr('No albums of the {team} yet.', { team: picked.name })} ` : ''}{tr('Albums from games and events show here once they’re published.')}
        </Empty>
      ) : (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {shown.map(a => (
              <li key={a.id}>
                <AlbumCard album={a} href={href(site, `/photos/${a.slug}`)} home={team(a.homeTeamId)} away={team(a.awayTeamId)} />
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label={tr('Pages')} className="mt-8 flex items-center justify-between text-sm">
              {page > 1 ? <Link href={pageHref(page - 1)} className="link font-semibold">← {tr('Newer albums')}</Link> : <span />}
              <span className="text-slate-500">{tr('Page {at} of {pages}', { at: page, pages })}</span>
              {page < pages ? <Link href={pageHref(page + 1)} className="link font-semibold">{tr('Older albums')} →</Link> : <span />}
            </nav>
          )}
        </>
      )}
    </Page>
  );
}
