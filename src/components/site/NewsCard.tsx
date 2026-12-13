// News in lists: a large card for the lead story, cards for the rest, and plain rows.
import Link from 'next/link';
import { ArrowRight, Newspaper } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import { relativeTime } from '@/lib/dates';
import type { NewsItem } from '@/lib/site/news';
import { mediaUrl } from '@/lib/storage-url';

function Picture({ item, className }: { item: NewsItem; className?: string }) {
  const url = mediaUrl(item.imageKey);
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" loading="lazy" className={cx('h-full w-full object-cover', className)} />;
  }
  // no photo: the league's colours, with the team's logo when it is a team's story
  return (
    <div className={cx('flex h-full w-full items-center justify-center bg-gradient-to-br from-brand to-[color-mix(in_oklab,var(--brand)_70%,var(--accent))]', className)}>
      {item.team ? <TeamLogo team={item.team} size={56} className="opacity-90" /> : <Newspaper className="size-10 text-brand-contrast/50" aria-hidden />}
    </div>
  );
}

function Meta({ item }: { item: NewsItem }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
      {item.kind === 'recap' && <span className="font-semibold uppercase tracking-wide text-accent">Recap</span>}
      {item.team && <span className="font-semibold uppercase tracking-wide text-slate-600">{item.team.abbr || item.team.name}</span>}
      {item.publishedAt && <time dateTime={item.publishedAt.toISOString()}>{relativeTime(item.publishedAt)}</time>}
    </p>
  );
}

export function NewsFeature({ item, href }: { item: NewsItem; href: string }) {
  if (!item.imageKey) {
    // no photo: the headline set large on the league's colours
    return (
      <Link href={href} className="group relative block overflow-hidden rounded-card bg-brand text-brand-contrast shadow-card transition-shadow hover:shadow-lift">
        <div aria-hidden className="absolute inset-0 opacity-50 [background:radial-gradient(44rem_20rem_at_100%_0%,color-mix(in_oklab,var(--accent)_70%,transparent)_0%,transparent_65%)]" />
        <div aria-hidden className="absolute -right-6 -bottom-10 opacity-[0.12]">
          {item.team ? <TeamLogo team={item.team} size={220} /> : <Newspaper className="size-56" />}
        </div>
        <div className="relative flex min-h-60 flex-col justify-end p-6 sm:min-h-72 sm:p-8">
          <p className="flex flex-wrap items-center gap-x-2 text-xs font-semibold uppercase tracking-[0.12em] opacity-80">
            <span>{item.kind === 'recap' ? 'Recap' : 'Featured'}</span>
            {item.team && <span>· {item.team.abbr || item.team.name}</span>}
            {item.publishedAt && <time dateTime={item.publishedAt.toISOString()} className="normal-case tracking-normal">· {relativeTime(item.publishedAt)}</time>}
          </p>
          <h3 className="mt-2 max-w-3xl font-display text-3xl font-extrabold uppercase leading-[1.05] tracking-tight group-hover:underline sm:text-4xl">{item.title}</h3>
          {item.summary && <p className="mt-3 line-clamp-3 max-w-2xl opacity-85">{item.summary}</p>}
          <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold">Read the story <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
        </div>
      </Link>
    );
  }
  return (
    <Link href={href} className="group card flex flex-col overflow-hidden transition-shadow hover:shadow-lift">
      <div className="aspect-[16/8] overflow-hidden bg-slate-100">
        <Picture item={item} className="transition-transform duration-300 group-hover:scale-[1.02]" />
      </div>
      <div className="p-5">
        <Meta item={item} />
        <h3 className="mt-1.5 font-display text-2xl font-extrabold leading-tight text-slate-900 group-hover:underline sm:text-3xl">{item.title}</h3>
        {item.summary && <p className="mt-2 line-clamp-3 text-slate-600">{item.summary}</p>}
      </div>
    </Link>
  );
}

export function NewsTile({ item, href }: { item: NewsItem; href: string }) {
  return (
    <Link href={href} className="group card flex flex-col overflow-hidden transition-shadow hover:shadow-lift">
      {item.imageKey ? (
        <div className="aspect-[16/9] overflow-hidden bg-slate-100">
          <Picture item={item} />
        </div>
      ) : (
        <div aria-hidden className={cx('h-1.5', item.kind === 'recap' ? 'bg-accent' : 'bg-brand')} />
      )}
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-center gap-2">
          {!item.imageKey && item.team && <TeamLogo team={item.team} size={20} />}
          <Meta item={item} />
        </div>
        <h3 className="mt-1.5 line-clamp-2 font-display text-xl font-bold leading-tight text-slate-900 group-hover:underline">{item.title}</h3>
        {item.summary && <p className="mt-1.5 line-clamp-3 text-sm text-slate-600">{item.summary}</p>}
        <span className="mt-auto pt-3 text-sm font-semibold text-brand">Read more</span>
      </div>
    </Link>
  );
}

export function NewsRow({ item, href }: { item: NewsItem; href: string }) {
  return (
    <Link href={href} className="group flex gap-3 py-3">
      <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-slate-100">
        <Picture item={item} />
      </div>
      <div className="min-w-0">
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-slate-900 group-hover:underline">{item.title}</h3>
        <div className="mt-1"><Meta item={item} /></div>
      </div>
    </Link>
  );
}
