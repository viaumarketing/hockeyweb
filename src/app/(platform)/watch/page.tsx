// The platform's video hub: every league's games on now, what's coming up, the latest replays,
// and what the viewer's passes cover.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, CalendarClock, Film, MonitorPlay, Radio, ShieldCheck, Ticket } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LeagueMark } from '@/components/league/LeagueMark';
import { broadcastItems, replayCards } from '@/components/video/cards';
import { LiveBroadcasts } from '@/components/video/LiveBroadcasts';
import { ReplayCard } from '@/components/video/ReplayCard';
import { VideoRefresh } from '@/components/video/VideoRefresh';
import { getViewer } from '@/lib/auth/viewer';
import { entitlementsFor, packagesUrl, type Entitlement } from '@/lib/commerce/access';
import { addDays, formatDay, formatStamp, formatTime, todayIn } from '@/lib/dates';
import { platformName } from '@/lib/commerce/settings';
import { resolveSettings } from '@/lib/hockey/settings';
import { getCurrentSeason, listLeagues, type League } from '@/lib/leagues';
import { leagueFeatures } from '@/lib/leagues/features';
import { accessLabel } from '@/lib/video/access';
import { puckDrop } from '@/lib/video/match';
import { latestReplayItems, leagueBroadcasts, type Broadcast } from '@/lib/video/queries';

export const metadata: Metadata = {
  title: 'Watch',
  description: 'Live hockey and every replay from every league, with one pass.',
};

function covers(e: Entitlement, all: League[]): string {
  if (e.gameId) return 'One game';
  if (e.leagues === 'all') return 'Every league';
  const names = e.leagues.map(id => all.find(l => l.id === id)?.shortName || all.find(l => l.id === id)?.name).filter(Boolean);
  return names.length ? names.join(', ') : 'Selected leagues';
}

export default async function PlatformWatchPage() {
  const viewer = await getViewer();
  const leagues = await listLeagues();
  const withVideo: League[] = [];
  for (const l of leagues) {
    const season = await getCurrentSeason(l.id);
    if ((await leagueFeatures(l.id, season?.id ?? null)).hasVideo) withVideo.push(l);
  }
  const perLeague = await Promise.all(withVideo.map(async l => ({ league: l, b: await leagueBroadcasts(l, { days: 7 }) })));
  const liveCards = (await Promise.all(perLeague.map(({ league, b }) =>
    broadcastItems(league, b.live, viewer, id => `/${league.slug}/watch/${id}`, league.abbreviation || league.shortName || null)))).flat();
  const upcoming = perLeague
    .flatMap(({ league, b }) => b.upcoming.map(x => ({ league, x, at: puckDrop(x.game, league.timezone) })))
    .sort((a, z) => a.at - z.at)
    .slice(0, 8);
  const latest = await latestReplayItems(withVideo, 12);
  const replayGroups = await Promise.all(withVideo.map(l =>
    replayCards(l, latest.filter(r => r.league.id === l.id).map(r => r.item), viewer, id => `/${l.slug}/watch/${id}`, l.abbreviation || l.shortName || null)));
  const byHref = new Map(replayGroups.flat().map(c => [c.href, c]));
  const replayList = latest.flatMap(r => {
    const c = byHref.get(`/${r.league.slug}/watch/${r.item.game.id}`);
    return c ? [c] : [];
  });
  const passes = viewer ? (await entitlementsFor(viewer.id)).filter(e => e.features.includes('live') || e.features.includes('replays')) : [];
  const liveCount = new Map<number, number>(perLeague.map(({ league, b }) => [league.id, b.live.length]));
  const platformTz = withVideo[0]?.timezone ?? 'America/Toronto';

  return (
    <main className="min-h-[70vh] bg-slate-950 text-white">
      <VideoRefresh topics={['live']} fallbackSec={180} />
      <section className="relative isolate overflow-hidden border-b border-white/10">
        <div aria-hidden className="absolute inset-0 -z-10 opacity-40 [background:radial-gradient(60rem_30rem_at_85%_-15%,#e11d48_0%,transparent_60%),radial-gradient(40rem_25rem_at_0%_120%,#2563eb_0%,transparent_60%)]" />
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-end">
          <div>
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.16em] text-white/55">{await platformName()} · Video</p>
            <h1 className="mt-2 font-display text-5xl font-extrabold uppercase leading-[0.95] tracking-tight sm:text-7xl">
              Every league.<br /><span className="text-[#fb7185]">On your screen.</span>
            </h1>
            <p className="mt-4 max-w-2xl text-lg text-white/70">
              Live games from {withVideo.length === 1 ? 'the league' : `${withVideo.length || 'every'} leagues`}, with every replay a few minutes after the final horn. One pass covers them all.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {liveCards.length > 0 && (
                <a href="#live" className="inline-flex h-11 items-center gap-2 rounded-lg bg-live px-5 font-semibold text-white hover:brightness-110">
                  <span aria-hidden className="size-2 animate-live rounded-full bg-white" /> {liveCards.length} live now
                </a>
              )}
              {!passes.length && (
                <Link href={packagesUrl()} className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-5 font-semibold text-slate-900 hover:bg-slate-100">
                  See the packages <ArrowRight className="size-4" aria-hidden />
                </Link>
              )}
            </div>
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-5 ring-1 ring-white/10" aria-labelledby="your-access">
            <h2 id="your-access" className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/70"><ShieldCheck className="size-4" aria-hidden /> Your access</h2>
            {!viewer ? (
              <div className="mt-3">
                <p className="text-white/75">Sign in to watch with your pass, or to see which games your account covers.</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link href="/login?next=%2Fwatch" className="inline-flex h-10 items-center rounded-lg bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-100">Sign in</Link>
                  <Link href={packagesUrl()} className="inline-flex h-10 items-center rounded-lg px-4 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/10">Packages</Link>
                </div>
              </div>
            ) : passes.length ? (
              <ul className="mt-3 space-y-3">
                {passes.map(e => (
                  <li key={e.purchaseId} className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 text-emerald-300" aria-hidden><Ticket className="size-4" /></span>
                    <span className="min-w-0">
                      <span className="block font-semibold">{e.label}</span>
                      <span className="block text-sm text-white/60">
                        {covers(e, leagues)}
                        {e.endsAt ? ` · until ${formatStamp(e.endsAt, platformTz)}` : ''}
                      </span>
                    </span>
                  </li>
                ))}
                <li><Link href="/account" className="text-sm font-semibold text-white/80 underline-offset-2 hover:underline">Manage your passes</Link></li>
              </ul>
            ) : (
              <div className="mt-3">
                <p className="text-white/75">You don&apos;t have a pass yet. Leagues that are free to watch play for everyone; the rest need a package or a single-game pass.</p>
                <Link href={packagesUrl()} className="mt-4 inline-flex h-10 items-center gap-1.5 rounded-lg bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-100">Get a pass <ArrowRight className="size-4" aria-hidden /></Link>
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-12 px-4 py-10 sm:px-6">
        <section id="live" aria-labelledby="live-title" className="scroll-mt-24">
          <h2 id="live-title" className="mb-4 flex items-center gap-2 font-display text-2xl font-extrabold uppercase"><Radio className="size-5 text-live" aria-hidden /> Live now</h2>
          {liveCards.length ? (
            <LiveBroadcasts items={liveCards} topics={['live']} />
          ) : (
            <div className="flex flex-col items-start gap-1 rounded-xl bg-white/[0.04] px-5 py-6 ring-1 ring-white/10 sm:flex-row sm:items-center sm:gap-4">
              <MonitorPlay className="size-6 shrink-0 text-white/50" aria-hidden />
              <p className="text-white/70">
                Nothing is on right now.{upcoming[0] ? ` Next up: ${upcoming[0].x.game.away.name} at ${upcoming[0].x.game.home.name}, ${upcoming[0].x.game.date === todayIn(upcoming[0].league.timezone) ? 'today' : formatDay(upcoming[0].x.game.date, 'short')} at ${formatTime(upcoming[0].x.game.time)}.` : ''}
              </p>
            </div>
          )}
        </section>

        {upcoming.length > 0 && (
          <section aria-labelledby="up-title">
            <h2 id="up-title" className="mb-4 flex items-center gap-2 font-display text-2xl font-extrabold uppercase"><CalendarClock className="size-5 text-white/70" aria-hidden /> Coming up</h2>
            <ul className="divide-y divide-white/10 overflow-hidden rounded-xl bg-white/[0.04] ring-1 ring-white/10">
              {upcoming.map(({ league, x }: { league: League; x: Broadcast }) => {
                const today = todayIn(league.timezone);
                const day = x.game.date === today ? 'Today' : x.game.date === addDays(today, 1) ? 'Tomorrow' : formatDay(x.game.date, 'short');
                return (
                  <li key={x.game.id}>
                    <Link href={`/${league.slug}/watch/${x.game.id}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-white/[0.06] sm:gap-4">
                      <span className="w-24 shrink-0 sm:w-32">
                        <span className="block text-sm font-semibold">{day}</span>
                        <span className="block text-xs text-white/55">{formatTime(x.game.time)}</span>
                      </span>
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <TeamLogo team={x.game.away} size={24} />
                        <span className="truncate text-sm font-medium sm:text-base">{x.game.away.abbr || x.game.away.name}</span>
                        <span className="text-white/40">at</span>
                        <TeamLogo team={x.game.home} size={24} />
                        <span className="truncate text-sm font-medium sm:text-base">{x.game.home.abbr || x.game.home.name}</span>
                      </span>
                      <span className="hidden shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wide text-white/75 sm:inline">{league.abbreviation || league.shortName || league.name}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section aria-labelledby="latest-title">
          <h2 id="latest-title" className="mb-4 flex items-center gap-2 font-display text-2xl font-extrabold uppercase"><Film className="size-5 text-white/70" aria-hidden /> Latest replays</h2>
          {replayList.length ? (
            <div className="grid grid-cols-1 gap-x-4 gap-y-6 min-[30rem]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {replayList.map(c => <ReplayCard key={c.href} {...c} />)}
            </div>
          ) : (
            <p className="rounded-xl bg-white/[0.04] px-5 py-6 text-white/65 ring-1 ring-white/10">Replays show up here a few minutes after each streamed game ends.</p>
          )}
        </section>

        <section aria-labelledby="leagues-title">
          <h2 id="leagues-title" className="mb-4 font-display text-2xl font-extrabold uppercase">Leagues on video</h2>
          {withVideo.length ? (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {withVideo.map(l => {
                const n = liveCount.get(l.id) ?? 0;
                return (
                  <li key={l.id}>
                    <Link href={`/${l.slug}/watch`} className="group flex items-center gap-4 rounded-xl bg-white/[0.05] p-4 ring-1 ring-white/10 transition hover:bg-white/[0.09]">
                      <span className="rounded-lg bg-white p-1.5"><LeagueMark league={l} size={40} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 font-display text-lg font-bold uppercase leading-tight">{l.name}</span>
                        <span className="block truncate text-sm text-white/60">{accessLabel(resolveSettings(l.settings).video.access)}</span>
                      </span>
                      {n > 0 ? (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-live/15 px-2.5 py-1 text-xs font-bold text-red-200 ring-1 ring-inset ring-live/40">
                          <span aria-hidden className="size-1.5 animate-live rounded-full bg-live" /> {n} live
                        </span>
                      ) : <ArrowRight className="size-4 shrink-0 text-white/40 transition group-hover:translate-x-0.5 group-hover:text-white" aria-hidden />}
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="rounded-xl bg-white/[0.04] px-5 py-6 text-white/65 ring-1 ring-white/10">No league streams its games yet. When one does, its games play here.</p>
          )}
        </section>
      </div>
    </main>
  );
}
