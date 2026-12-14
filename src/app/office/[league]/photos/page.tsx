// Photos: the league's albums, newest first, drafts included (?tab=draft|published). Admins and editors.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Images, Plus } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatDay } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { contentOffice } from '@/lib/people/context';
import { officeAlbums } from '@/lib/site/photos';
import { mediaUrl } from '@/lib/storage-url';

export const metadata: Metadata = { title: 'Photos' };

const TABS = ['all', 'draft', 'published'] as const;
type TabKey = (typeof TABS)[number];

export default async function PhotosPage({ params, searchParams }: PageProps<'/office/[league]/photos'>) {
  const o = await contentOffice((await params).league);
  const sp = await searchParams;
  const tab: TabKey = TABS.includes(sp.tab as TabKey) ? (sp.tab as TabKey) : 'all';
  const [albums, tm] = await Promise.all([officeAlbums(o.league.id), leagueTeams(o.league.id)]);
  const list = tab === 'all' ? albums : albums.filter(a => a.status === tab);
  const abbr = (id: number | null) => (id ? tm.get(id)?.abbr ?? '' : '');
  const teamName = (id: number | null) => {
    const t = id ? tm.get(id) : null;
    return t ? `${t.city} ${t.name}`.trim() : null;
  };
  const tabs = [
    { key: 'all', label: 'All', count: albums.length },
    { key: 'draft', label: 'Drafts', count: albums.filter(a => a.status === 'draft').length },
    { key: 'published', label: 'Published', count: albums.filter(a => a.status === 'published').length },
  ].map(t => ({ ...t, href: `${o.base}/photos${t.key === 'all' ? '' : `?tab=${t.key}`}` }));
  const newHref = `${o.base}/photos/new`;

  return (
    <>
      <PageHeader
        title="Photos"
        subtitle="Albums for games and other days. Published albums show on the website’s photos page, their game’s page and the teams’ websites; tagged players’ pages show their photos."
        actions={<ButtonLink href={newHref} icon={<Plus className="size-4" />}>New album</ButtonLink>}
      />
      {albums.length > 0 && <SectionTabs tabs={tabs} active={tab} />}
      {list.length === 0 ? (
        <Card>
          <Empty className="py-14" icon={<Images />} title={albums.length ? 'No albums here' : 'No albums yet'}
            action={!albums.length ? <ButtonLink href={newHref} icon={<Plus className="size-4" />}>Make the first album</ButtonLink> : undefined}>
            {albums.length ? 'Try another tab.' : 'Make an album for a game (or any day), then drop its photos in.'}
          </Empty>
        </Card>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {list.map(a => {
            const cover = a.cover ? mediaUrl(a.cover.thumbKey ?? a.cover.key) : null;
            return (
              <li key={a.id}>
                <Link href={`${o.base}/photos/${a.id}`} className="card group block overflow-hidden transition-shadow hover:shadow-lift focus-visible:outline-2 focus-visible:outline-brand">
                  <div className="relative aspect-[4/3] bg-slate-100">
                    {cover
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={cover} alt="" loading="lazy" className="size-full object-cover" />
                      : <span className="grid size-full place-items-center text-slate-300"><Images className="size-10" aria-hidden /></span>}
                    <span className="absolute top-2 left-2 flex gap-1">
                      {a.status === 'published' ? <Badge tone="green">Published</Badge> : <Badge>Draft</Badge>}
                    </span>
                  </div>
                  <div className="p-3">
                    <p className="line-clamp-2 font-semibold text-slate-900 group-hover:text-brand">{a.title}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        a.takenOn ? formatDay(a.takenOn, 'medium') : null,
                        a.count === 1 ? '1 photo' : `${a.count} photos`,
                        a.gameId ? `${abbr(a.awayTeamId)} at ${abbr(a.homeTeamId)}` : teamName(a.teamId),
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
