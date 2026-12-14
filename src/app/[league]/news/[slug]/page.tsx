// One story: headline, summary, photo and body (Markdown), the team it's about, the game it
// recaps, and more news. A draft or a story scheduled for later shows only to those who can edit it.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Clock } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { NewsRow } from '@/components/site/NewsCard';
import { Page } from '@/components/site/Section';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { canEditNews } from '@/lib/auth/permissions';
import { getViewer } from '@/lib/auth/viewer';
import { siteDay, siteStamp } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { decorate, getGame, leagueTeams } from '@/lib/hockey/queries';
import { href, type Site } from '@/lib/leagues';
import { plainText, renderMarkdown } from '@/lib/markdown';
import { newsList, newsStory } from '@/lib/site/news';
import { siteOr404 } from '@/lib/site/params';
import { isScorePicture, storyImage } from '@/lib/site/story-image';

async function load(site: Site, slug: string) {
  const found = await newsStory(site.league.id, decodeURIComponent(slug));
  if (!found) return null;
  if (found.live) return { ...found, preview: false };
  // not on the site yet: a preview for the people who can edit it
  const viewer = await getViewer();
  return canEditNews(viewer, site.league.id, found.story.teamId) ? { ...found, preview: true } : null;
}

export async function generateMetadata({ params }: PageProps<'/[league]/news/[slug]'>): Promise<Metadata> {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const found = await load(site, slug);
  if (!found) return {};
  const s = found.story;
  const description = s.summary || plainText(s.body, 200);
  // a recap shares as its score picture (1200×630)
  const gameRow = s.gameId && !s.imageKey ? await getGame(s.gameId) : null;
  const image = storyImage({ ...s, gameVersion: gameRow?.version });
  return {
    title: s.title,
    description,
    robots: found.preview ? { index: false, follow: false } : undefined,
    openGraph: {
      type: 'article', title: s.title, description, images: image ? [image] : undefined,
      publishedTime: s.publishedAt?.toISOString(), authors: s.author ? [s.author] : undefined,
    },
    twitter: { card: image ? 'summary_large_image' : 'summary', title: s.title, description },
  };
}

export default async function StoryPage({ params }: PageProps<'/[league]/news/[slug]'>) {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const found = await load(site, slug);
  if (!found) notFound();
  const s = found.story;
  const [teams, latest, gameRow] = await Promise.all([
    leagueTeams(league.id),
    newsList(league.id, { limit: 6 }),
    s.gameId ? getGame(s.gameId) : null,
  ]);
  const team = s.teamId ? teams.get(s.teamId) ?? null : null;
  const game = gameRow && gameRow.leagueId === league.id ? (await decorate(league.id, [gameRow]))[0] : null;
  const image = storyImage({ ...s, gameVersion: gameRow?.version });
  const more = latest.filter(n => n.id !== s.id).slice(0, 5);
  const html = renderMarkdown(s.body);

  return (
    <Page>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <article className="min-w-0">
          <Link href={href(site, '/news')} className="mb-5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800">
            <ArrowLeft className="size-4" aria-hidden /> {t('News')}
          </Link>
          {found.preview && (
            <Notice tone="warning" className="mb-5" title={s.status === 'published' ? t('Scheduled|story') : t('Draft|story')}>
              {s.status === 'published' && s.publishedAt
                ? t('This story goes on the site {when}. Only people who can edit news see it until then.', { when: siteStamp(l, s.publishedAt, league.timezone) })
                : t('This story is not on the site yet. Only people who can edit news see this preview.')}
            </Notice>
          )}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold uppercase tracking-[0.12em]">
            {s.kind === 'recap' && <span className="text-accent">{t('Game recap')}</span>}
            {team && (
              <Link href={href(site, `/teams/${team.slug}`)} className="flex items-center gap-1.5 text-slate-600 hover:text-slate-900">
                <TeamLogo team={team} size={16} /> {team.city} {team.name}
              </Link>
            )}
          </p>
          <h1 className="mt-2 font-display text-4xl font-extrabold leading-[1.05] tracking-tight text-slate-900 sm:text-5xl">{s.title}</h1>
          {s.summary && <p className="mt-4 text-lg leading-relaxed text-slate-600">{s.summary}</p>}
          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 pb-5 text-sm text-slate-500">
            {s.author && <span className="font-semibold text-slate-700">{t('By {author}', { author: s.author })}</span>}
            {s.publishedAt && (
              <time dateTime={s.publishedAt.toISOString()} className="flex items-center gap-1.5">
                <Clock className="size-3.5" aria-hidden /> {siteStamp(l, s.publishedAt, league.timezone)}
              </time>
            )}
          </p>
          {image && (
            <figure className="mt-6 overflow-hidden rounded-card bg-slate-100">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt={isScorePicture(s) ? t('Final score: {title}', { title: s.title }) : ''} width={isScorePicture(s) ? 1200 : undefined} height={isScorePicture(s) ? 630 : undefined} className="h-auto w-full object-cover" />
            </figure>
          )}
          {html ? (
            <div className="prose-hw mt-6 max-w-none text-[1.0625rem]" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="mt-6 text-slate-500">{t('This story has no text yet.')}</p>
          )}
          {game && (
            <Link href={href(site, `/games/${game.id}`)} className="card mt-8 flex items-center gap-4 p-4 transition-shadow hover:shadow-lift">
              <span className="eyebrow shrink-0">{game.status === 'final' ? t('Box score') : t('Game')}</span>
              <span className="flex min-w-0 flex-1 items-center gap-2 font-semibold text-slate-900">
                <TeamLogo team={game.away} size={24} /> {game.away.abbr} {game.status === 'final' ? game.awayScore : ''}
                <span className="text-slate-400">@</span>
                <TeamLogo team={game.home} size={24} /> {game.home.abbr} {game.status === 'final' ? game.homeScore : ''}
              </span>
              <span className="hidden text-sm text-slate-500 sm:inline">{siteDay(l, game.date, 'medium')}</span>
            </Link>
          )}
        </article>
        <aside className="min-w-0 space-y-6">
          {more.length > 0 && (
            <Card>
              <CardHeader title={t('More news')} action={<Link href={href(site, '/news')} className="link text-sm">{t('All|news')}</Link>} />
              <div className="divide-y divide-slate-100 px-4">
                {more.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} />)}
              </div>
            </Card>
          )}
        </aside>
      </div>
    </Page>
  );
}
