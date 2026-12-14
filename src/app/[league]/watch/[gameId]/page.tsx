// One game's video, big: the live stream (with the score bar over it, which viewers can switch
// off) or the replay, the score as it happens, and more to watch beside it. Games without video
// go to their game centre.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ChevronLeft, ClipboardList, Film, Radio } from 'lucide-react';
import { toSummary } from '@/components/hockey/summary';
import { broadcastItems, replayCards } from '@/components/video/cards';
import { GameVideo } from '@/components/video/GameVideo';
import { LiveBroadcasts } from '@/components/video/LiveBroadcasts';
import { ReplayCard } from '@/components/video/ReplayCard';
import { TheatreScore } from '@/components/video/TheatreScore';
import { getViewer } from '@/lib/auth/viewer';
import { getGame } from '@/lib/hockey/queries';
import { siteDay } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href, resolveSite } from '@/lib/leagues';
import { gameBroadcast, leagueBroadcasts, leagueReplays } from '@/lib/video/queries';

const idOf = (s: string) => (/^\d{1,10}$/.test(s) ? Number(s) : null);

export async function generateMetadata({ params }: PageProps<'/[league]/watch/[gameId]'>): Promise<Metadata> {
  const p = await params;
  const site = await resolveSite(p.league);
  const id = idOf(p.gameId);
  if (!site || !id) return {};
  const b = await gameBroadcast(site.league, id);
  const t = await siteT(site.league);
  if (!b) return { title: t('Watch') };
  const { game, video } = b;
  const matchup = t('{away} at {home}', { away: `${game.away.city} ${game.away.name}`, home: `${game.home.city} ${game.home.name}` }).replace(/\s+/g, ' ').trim();
  const what = video.state === 'replay' ? t('Replay') : video.state === 'upcoming' ? t('Coming up') : t('Live');
  const date = siteDay(t.locale, game.date, 'long');
  return {
    title: t('{what}: {matchup}', { what, matchup: t('{away} at {home}', { away: game.away.abbr || game.away.name, home: game.home.abbr || game.home.name }) }),
    description: video.state === 'replay' ? t('Watch the replay of {matchup}, {date}.', { matchup, date }) : t('Watch {matchup}, {date}.', { matchup, date }),
  };
}

export default async function TheatrePage({ params }: PageProps<'/[league]/watch/[gameId]'>) {
  const p = await params;
  const site = await resolveSite(p.league);
  const id = idOf(p.gameId);
  if (!site || !id) notFound();
  const { league } = site;
  const t = await siteT(league);
  const b = await gameBroadcast(league, id);
  if (!b) {
    const g = await getGame(id);
    if (g && g.leagueId === league.id) redirect(href(site, `/games/${id}`));
    notFound();
  }
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const theatre = (gid: number) => href(site, `/watch/${gid}`);
  const [{ live }, more] = await Promise.all([leagueBroadcasts(league, { days: 0 }), leagueReplays(league, { per: 9 })]);
  const [liveCards, moreCards] = await Promise.all([
    broadcastItems(league, live.filter(x => x.game.id !== id).slice(0, 4), viewer, theatre),
    replayCards(league, more.items.filter(x => x.game.id !== id).slice(0, 8), viewer, theatre),
  ]);
  const summary = toSummary(b.game, href(site, `/games/${id}`), league.rules.periods.count);

  return (
    <div className="min-h-[70vh] bg-black text-white">
      <div className="mx-auto max-w-[112rem] pb-12 sm:px-6 sm:pt-5 lg:px-8">
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm sm:px-0 sm:pt-0">
          <Link href={href(site, '/watch')} className="inline-flex items-center gap-1 rounded-lg py-1 pr-2 font-semibold text-white/75 hover:text-white">
            <ChevronLeft className="size-4" aria-hidden /> {t('All video')}
          </Link>
          <Link href={href(site, `/games/${id}`)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-semibold text-white/75 hover:bg-white/10 hover:text-white">
            <ClipboardList className="size-4" aria-hidden /> {t('Game centre')}
          </Link>
        </div>
        <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0">
            <GameVideo site={site} gameId={id} variant="theatre" scoreBar />
            <div className="mt-5 px-4 sm:px-0">
              <TheatreScore game={summary} topics={[`game:${id}`]} />
              <p className="mt-4 border-t border-white/10 pt-4 text-sm text-white/55">
                {siteDay(t.locale, b.game.date, 'long')}
                {b.game.gameType === 'playoff' ? ` · ${t('Playoffs')}` : b.game.gameType === 'exhibition' ? ` · ${t('Exhibition')}` : ''}
                {b.game.gameNumber ? ` · ${t('Game {n}', { n: b.game.gameNumber })}` : ''}
              </p>
            </div>
          </div>
          <aside className="space-y-8 px-4 sm:px-0" aria-label={t('More to watch')}>
            {liveCards.length > 0 && (
              <section aria-labelledby="theatre-live">
                <h2 id="theatre-live" className="mb-3 flex items-center gap-2 font-display text-xl font-extrabold uppercase"><Radio className="size-4 text-live" aria-hidden /> {t('Also on now')}</h2>
                <LiveBroadcasts items={liveCards} topics={[`league:${league.id}`]} single />
              </section>
            )}
            <section aria-labelledby="theatre-more">
              <h2 id="theatre-more" className="mb-3 flex items-center gap-2 font-display text-xl font-extrabold uppercase"><Film className="size-4 text-white/60" aria-hidden /> {t('More replays')}</h2>
              {moreCards.length ? (
                <ul className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2 xl:grid-cols-1">
                  {moreCards.map(c => <li key={c.href} className="min-w-0"><ReplayCard {...c} row t={t} /></li>)}
                </ul>
              ) : (
                <p className="rounded-xl bg-white/[0.05] px-4 py-6 text-center text-sm text-white/60 ring-1 ring-white/10">{t('Other replays show up here after each streamed game.')}</p>
              )}
              <Link href={href(site, '/watch#replays')} className="mt-5 inline-flex h-10 w-full items-center justify-center rounded-lg text-sm font-semibold ring-1 ring-inset ring-white/20 hover:bg-white/10">{t('Every replay')}</Link>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
