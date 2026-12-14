// An album in a list: its cover, title, day, photo count and the game it's from.
import Link from 'next/link';
import { Images } from 'lucide-react';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { formatDay } from '@/lib/dates';
import type { AlbumCard as Album } from '@/lib/site/photos';
import { mediaUrl } from '@/lib/storage-url';

export function AlbumCard({ album, href, home, away }: { album: Album; href: string; home?: LogoTeam | null; away?: LogoTeam | null }) {
  const cover = album.cover ? mediaUrl(album.cover.thumbKey ?? album.cover.key) : null;
  return (
    <Link href={href} className="card group block overflow-hidden transition-shadow hover:shadow-lift focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
      <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
        {cover
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={cover} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
          : <span className="grid size-full place-items-center text-slate-300"><Images className="size-10" aria-hidden /></span>}
        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-slate-950/75 px-2 py-0.5 text-xs font-semibold text-white">
          <Images className="size-3.5" aria-hidden /> {album.count}<span className="sr-only">{album.count === 1 ? ' photo' : ' photos'}</span>
        </span>
      </div>
      <div className="p-4">
        {home && away && (
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase">
            <TeamLogo team={away} size={18} /> {away.abbr} <span aria-hidden>@</span><span className="sr-only">at</span> <TeamLogo team={home} size={18} /> {home.abbr}
          </p>
        )}
        <h3 className="line-clamp-2 font-display text-lg leading-tight font-extrabold text-slate-900 uppercase group-hover:text-brand">{album.title}</h3>
        {album.takenOn && <p className="mt-1 text-sm text-slate-500">{formatDay(album.takenOn, 'medium')}</p>}
      </div>
    </Link>
  );
}
