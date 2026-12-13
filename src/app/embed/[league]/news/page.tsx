// Embed: the league's latest stories (or one team's, ?team=), ?limit= of them (4 by default, 12 at
// most), each opening on the league's site.
import type { Metadata } from 'next';
import { EmbedFrame } from '@/components/site/embed/EmbedFrame';
import { formatStamp } from '@/lib/dates';
import { getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import { embedLimit, showHeader } from '@/lib/site/embed';
import { newsList } from '@/lib/site/news';
import { one } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';

export const metadata: Metadata = { title: 'News' };

export default async function EmbedNews({ params, searchParams }: PageProps<'/embed/[league]/news'>) {
  const league = (await getLeagueBySlug((await params).league))!;
  const sp = await searchParams;
  const [site, team] = await Promise.all([leagueAbsoluteUrl(league), findTeam(league.id, one(sp.team))]);
  const limit = embedLimit(sp.limit, 4, 12);
  const stories = await newsList(league.id, { teamId: team?.id, limit });
  return (
    <EmbedFrame
      league={league}
      site={site}
      header={showHeader('news', sp.header)}
      title={team ? `${team.name} news` : 'News'}
      more={{ href: `${site}/news${team ? `?team=${team.slug}` : ''}`, label: 'More news' }}
    >
      {!stories.length ? (
        <p className="px-3 py-8 text-center text-slate-500">No stories yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {stories.map(n => {
            const img = mediaUrl(n.imageKey);
            return (
              <li key={n.id}>
                <a href={`${site}/news/${n.slug}`} target="_blank" rel="noopener" className="group flex gap-3 px-3 py-2.5 hover:bg-slate-50">
                  {img && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={img} alt="" className="size-14 shrink-0 rounded-md object-cover" loading="lazy" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 font-semibold leading-snug text-slate-900 group-hover:underline">{n.title}</span>
                    {n.summary && <span className="mt-0.5 line-clamp-2 block text-xs text-slate-600">{n.summary}</span>}
                    {n.publishedAt && <span className="mt-0.5 block text-[11px] text-slate-400">{formatStamp(n.publishedAt, league.timezone)}</span>}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </EmbedFrame>
  );
}
