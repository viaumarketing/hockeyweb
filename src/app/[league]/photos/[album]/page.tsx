// One photo album: its photos in a grid, with a full-size viewer (?photo=<id> opens one), the game
// it's from and the photographer's credit. A draft shows only to the league's office, as a preview.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page } from '@/components/site/Section';
import { PhotoGallery } from '@/components/site/photos/PhotoGallery';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { getViewer } from '@/lib/auth/viewer';
import { formatDay } from '@/lib/dates';
import { decorate, getGame } from '@/lib/hockey/queries';
import { href, type Site } from '@/lib/leagues';
import { canManageContent } from '@/lib/people/context';
import { photoCredit } from '@/lib/site/photo-rules';
import { albumOfTeam, anyAlbum, publishedAlbum } from '@/lib/site/photos';
import { intParam, siteOr404 } from '@/lib/site/params';
import { mediaUrl } from '@/lib/storage-url';

async function load(site: Site, raw: string) {
  let slug = '';
  try {
    slug = decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  let found = await publishedAlbum(site.league.id, slug);
  let preview = false;
  if (!found && site.mode !== 'domain' && canManageContent(await getViewer(), site.league.id)) {
    // a draft (or an album without photos yet): a preview for the league's office
    found = await anyAlbum(site.league.id, slug);
    preview = !!found;
  }
  if (!found) return null;
  // a team's website shows its own albums only
  if (site.teamId && !albumOfTeam(found.album, site.teamId)) return null;
  return { ...found, preview };
}

export async function generateMetadata({ params }: PageProps<'/[league]/photos/[album]'>): Promise<Metadata> {
  const { league: seg, album: slug } = await params;
  const site = await siteOr404(seg);
  const found = await load(site, slug);
  if (!found) return {};
  const { album, photos } = found;
  const description = album.description || `${photos.length === 1 ? 'One photo' : `${photos.length} photos`}${album.takenOn ? ` from ${formatDay(album.takenOn, 'long')}` : ''}.`;
  const image = album.cover ? mediaUrl(album.cover.key) : null;
  return {
    title: album.title,
    description,
    robots: found.preview ? { index: false, follow: false } : undefined,
    openGraph: { title: album.title, description, images: image ? [image] : undefined },
    twitter: { card: image ? 'summary_large_image' : 'summary', title: album.title, description },
  };
}

export default async function AlbumPage({ params, searchParams }: PageProps<'/[league]/photos/[album]'>) {
  const { league: seg, album: slug } = await params;
  const site = await siteOr404(seg);
  const found = await load(site, slug);
  if (!found) notFound();
  const { album, photos, preview } = found;
  const sp = await searchParams;
  const gameRow = album.gameId ? await getGame(album.gameId) : null;
  const game = gameRow && gameRow.leagueId === site.league.id ? (await decorate(site.league.id, [gameRow]))[0] : null;
  const credit = photoCredit(album.photographer);
  const wanted = intParam(sp.photo, 0);

  return (
    <Page>
      <Link href={href(site, '/photos')} className="mb-5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" aria-hidden /> Photos
      </Link>
      {preview && (
        <Notice tone="warning" className="mb-5" title={album.status === 'published' ? 'Not listed yet' : 'Draft'}>
          {album.status === 'published'
            ? 'This album has no photos yet, so the website doesn’t list it. Only the league’s office sees this preview.'
            : 'This album is not on the website yet. Only the league’s office sees this preview: publish it in the office, under Photos.'}
        </Notice>
      )}
      <header className="mb-6">
        <h1 className="font-display text-4xl leading-[1.05] font-extrabold tracking-tight text-slate-900 uppercase sm:text-5xl">{album.title}</h1>
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
          {album.takenOn && <time dateTime={album.takenOn}>{formatDay(album.takenOn, 'long')}</time>}
          <span>{photos.length === 1 ? '1 photo' : `${photos.length} photos`}</span>
          {credit && <span>{credit}</span>}
        </p>
        {album.description && <p className="mt-3 max-w-3xl leading-relaxed whitespace-pre-line text-slate-700">{album.description}</p>}
        {game && (
          <Link href={href(site, `/games/${game.id}`)} className="card mt-4 inline-flex flex-wrap items-center gap-x-4 gap-y-2 p-3 pr-4 transition-shadow hover:shadow-lift">
            <span className="eyebrow">{game.status === 'final' ? 'Box score' : 'Game'}</span>
            <span className="flex items-center gap-2 font-semibold text-slate-900">
              <TeamLogo team={game.away} size={22} /> {game.away.abbr} {game.status === 'final' ? game.awayScore : ''}
              <span className="text-slate-400" aria-hidden>@</span><span className="sr-only">at</span>
              <TeamLogo team={game.home} size={22} /> {game.home.abbr} {game.status === 'final' ? game.homeScore : ''}
            </span>
          </Link>
        )}
      </header>
      {photos.length === 0 ? (
        <Empty title="No photos in this album yet">Photos added in the office show here.</Empty>
      ) : (
        <PhotoGallery
          photos={photos.map(p => ({
            id: p.id, src: mediaUrl(p.key)!, thumb: mediaUrl(p.thumbKey ?? p.key)!, width: p.width, height: p.height, caption: p.caption, tags: p.tags,
          }))}
          credit={credit}
          playerBase={href(site, '/players/')}
          initial={wanted || null}
        />
      )}
    </Page>
  );
}
