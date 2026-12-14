// A row of photos on a game's or a player's page, each opening in its album's viewer.
import Link from 'next/link';
import { SectionTitle } from '@/components/site/Section';
import type { Translator } from '@/lib/i18n';
import { siteText } from '@/lib/site/language';
import { mediaUrl } from '@/lib/storage-url';

export interface StripPhoto {
  id: number;
  key: string;
  thumbKey: string | null;
  caption: string | null;
  href: string;
}

export async function PhotoStrip({ title, photos, more, id = 'photos-title', className, t: given }: {
  title?: string;
  photos: StripPhoto[];
  /** the album (or all the photos): "See all 24" */
  more?: { href: string; label: string } | null;
  id?: string;
  className?: string;
  t?: Translator;
}) {
  if (!photos.length) return null;
  const t = await siteText(given);
  return (
    <section aria-labelledby={id} className={className}>
      <SectionTitle id={id} title={title ?? t('Photos')} action={more ? <Link href={more.href} className="link">{more.label}</Link> : undefined} />
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((p, i) => (
          <li key={p.id}>
            <Link href={p.href} className="group block aspect-[4/3] overflow-hidden rounded-lg bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              aria-label={p.caption ? t('Photo {n}: {caption}', { n: i + 1, caption: p.caption }) : t('Photo {n}', { n: i + 1 })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={mediaUrl(p.thumbKey ?? p.key)!} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
