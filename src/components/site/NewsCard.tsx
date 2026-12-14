// News in lists: the lead story large with its headline over the photo, tiles for the next
// stories, and rows with a thumbnail for the rest.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import { agoText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import type { NewsItem } from '@/lib/site/news';
import { isScorePicture, storyImage } from '@/lib/site/story-image';

function Picture({ item, logo = 56, className }: { item: NewsItem; logo?: number; className?: string }) {
  const url = storyImage(item);
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" loading="lazy" className={cx('h-full w-full object-cover', className)} />;
  }
  // no photo: the league's colour with centre ice drawn on it, and the team's logo on a team's story
  return (
    <div className={cx('relative flex h-full w-full items-center justify-center overflow-hidden bg-brand', className)}>
      <Rink />
      {item.team && <span className="relative flex items-center justify-center rounded-full bg-white p-[10%]"><TeamLogo team={item.team} size={logo} /></span>}
    </div>
  );
}

/** Centre ice in outline: the centre line and the faceoff circle. */
function Rink({ big }: { big?: boolean }) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0">
      <span className={cx('absolute inset-y-0 left-1/2 -translate-x-1/2 bg-accent/70', big ? 'w-2' : 'w-1')} />
      <span className={cx('absolute top-1/2 left-1/2 aspect-square -translate-x-1/2 -translate-y-1/2 rounded-full border-white/20', big ? 'h-[78%] border-[3px]' : 'h-[64%] border-2')} />
    </span>
  );
}

async function Meta({ item, onDark, t: given }: { item: NewsItem; onDark?: boolean; t?: Translator }) {
  const t = await siteText(given);
  return (
    <p className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]', onDark ? 'text-white/80' : 'text-slate-500')}>
      {item.kind === 'recap' && <span className="rounded-sm bg-accent px-1.5 py-px text-xs font-bold text-accent-contrast">{t('Recap')}</span>}
      {item.team && <span className={cx('font-semibold', onDark ? 'text-white' : 'text-slate-700')}>{item.team.city} {item.team.name}</span>}
      {item.publishedAt && <time dateTime={item.publishedAt.toISOString()}>{agoText(t, item.publishedAt)}</time>}
    </p>
  );
}

/** The lead story: its photo large with the headline set over it, or the headline on the league's colour. */
export function NewsFeature({ item, href, t }: { item: NewsItem; href: string; t?: Translator }) {
  const url = storyImage(item);
  // a recap's score picture carries the score: the headline goes under it, not over it
  const score = isScorePicture(item);
  return (
    <Link href={href} className="group relative block overflow-hidden rounded-card bg-brand-deep text-white">
      {url ? (
        <div className={score ? 'aspect-[1200/630]' : 'aspect-[16/10] sm:aspect-[16/9]'}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.015]" />
        </div>
      ) : (
        <div aria-hidden className="relative h-72 overflow-hidden bg-brand sm:h-80">
          <span className="absolute inset-y-0 right-0 w-1/2 opacity-60 [mask-image:linear-gradient(to_left,black,transparent)]"><Rink big /></span>
          {item.team && (
            <div className="absolute top-6 right-6 sm:top-8 sm:right-8">
              <span className="flex items-center justify-center rounded-full bg-white p-3"><TeamLogo team={item.team} size={64} /></span>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-brand-deep via-brand-deep/40 to-transparent" />
        </div>
      )}
      <div className={cx(score ? 'relative p-5 sm:p-8' : 'absolute inset-x-0 bottom-0 p-5 sm:p-8', url && !score && 'bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-24')}>
        <Meta item={item} onDark t={t} />
        <h3 className="mt-2 max-w-3xl text-[1.75rem] leading-[1.05] font-extrabold font-stretch-semi-condensed text-balance group-hover:underline sm:text-[2.5rem]">{item.title}</h3>
        {item.summary && <p className="mt-3 line-clamp-2 hidden max-w-2xl text-white/85 sm:block">{item.summary}</p>}
      </div>
    </Link>
  );
}

/** A story with its photo above the headline. */
export function NewsTile({ item, href, t }: { item: NewsItem; href: string; t?: Translator }) {
  return (
    <Link href={href} className="group flex flex-col">
      <div className="aspect-[16/9] overflow-hidden rounded-card bg-slate-100">
        <Picture item={item} logo={44} className="transition-transform duration-500 group-hover:scale-[1.02]" />
      </div>
      <div className="pt-3">
        <h3 className="line-clamp-3 text-lg leading-snug font-bold font-stretch-semi-condensed text-slate-900 group-hover:underline">{item.title}</h3>
        <div className="mt-1.5"><Meta item={item} t={t} /></div>
      </div>
    </Link>
  );
}

/** A story as a row: a small photo, the headline and when. */
export function NewsRow({ item, href, t }: { item: NewsItem; href: string; t?: Translator }) {
  return (
    <Link href={href} className="group flex gap-3.5 py-3">
      <div className="aspect-[3/2] w-24 shrink-0 overflow-hidden rounded-sm bg-slate-100">
        <Picture item={item} logo={24} />
      </div>
      <div className="min-w-0">
        <h3 className="line-clamp-2 text-[0.9375rem] leading-snug font-bold text-slate-900 group-hover:underline">{item.title}</h3>
        <div className="mt-1"><Meta item={item} t={t} /></div>
      </div>
    </Link>
  );
}
