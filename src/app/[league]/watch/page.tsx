// A league's video: the game on now (with the player), the other games on now, what is coming up
// on video, and every replay with team and month filters. Dark, like a theatre.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { CSSProperties, ReactNode } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Film, MonitorPlay, Radio, ShieldCheck } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { broadcastItems, replayCards } from '@/components/video/cards';
import { GameVideo } from '@/components/video/GameVideo';
import { LiveBroadcasts } from '@/components/video/LiveBroadcasts';
import { PassBand } from '@/components/video/PassBand';
import { promptFor } from '@/components/video/prompt';
import { ReplayCard } from '@/components/video/ReplayCard';
import { ReplayFilters } from '@/components/video/ReplayFilters';
import { VideoRefresh } from '@/components/video/VideoRefresh';
import { getViewer } from '@/lib/auth/viewer';
import { entitlementsFor, gamePassOn, type Access } from '@/lib/commerce/access';
import { addDays, todayIn } from '@/lib/dates';
import { resolveSettings } from '@/lib/hockey/settings';
import type { Translator } from '@/lib/i18n';
import { monthOf, siteDay, siteMoney, siteTime } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href, resolveSite } from '@/lib/leagues';
import { accessLabel, watchAccess } from '@/lib/video/access';
import { leagueBroadcasts, leagueReplays, replayMonths, teamsForFilter, type Broadcast } from '@/lib/video/queries';

export async function generateMetadata({ params }: PageProps<'/[league]/watch'>): Promise<Metadata> {
  const site = await resolveSite((await params).league);
  if (!site) return {};
  const t = await siteT(site.league);
  return { title: t('Watch'), description: t('Watch {league} games live, and every replay on demand.', { league: site.league.name }) };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
async function chipText(t: Translator, access: { live: Access; replay: Access }, userId: number | null, rule: 'free' | 'account' | 'package'): Promise<{ text: string; ok: boolean }> {
  const { live, replay } = access;
  if (live.ok && replay.ok) {
    if (replay.reason === 'free') return { text: t('Free to watch'), ok: true };
    if (replay.reason === 'account') return { text: t('Free with your account'), ok: true };
    if (replay.reason === 'staff') return { text: t('League staff: full access'), ok: true };
    const e = userId && replay.purchaseId ? (await entitlementsFor(userId)).find(x => x.purchaseId === replay.purchaseId) : null;
    return { text: e ? t('Watching with {pass}', { pass: e.label }) : t('You have full access'), ok: true };
  }
  if (live.ok) return { text: t('Live games included'), ok: true };
  if (replay.ok) return { text: t('Replays included'), ok: true };
  return { text: t(accessLabel(rule)), ok: false };
}

function dayLabel(t: Translator, day: string, today: string) {
  if (day === today) return t('Today');
  if (day === addDays(today, 1)) return t('Tomorrow');
  return siteDay(t.locale, day, 'short');
}

function Heading({ icon, children, id, action }: { icon: ReactNode; children: ReactNode; id?: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <h2 id={id} className="flex items-center gap-2 font-display text-2xl font-extrabold uppercase tracking-tight [&_svg]:size-5">{icon}{children}</h2>
      {action}
    </div>
  );
}

export default async function WatchPage({ params, searchParams }: PageProps<'/[league]/watch'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const monthLabel = (m: string) => monthOf(l, m);
  const sp = await searchParams;
  const teams = await teamsForFilter(league.id);
  const siteTeam = site.teamId ? teams.find(t => t.id === site.teamId) ?? null : null;
  const teamSlug = one(sp.team) || siteTeam?.slug || '';
  const team = teams.find(t => t.slug === teamSlug) ?? null;
  const month = /^\d{4}-\d{2}$/.test(one(sp.month)) ? one(sp.month) : '';
  const page = Math.max(1, Math.min(1000, Math.floor(Number(one(sp.page))) || 1));
  const rule = resolveSettings(league.settings).video.access;

  const viewer = site.mode === 'domain' ? null : await getViewer();
  const [broadcasts, replays, months, live, replay] = await Promise.all([
    leagueBroadcasts(league, { teamId: siteTeam?.id ?? null }),
    leagueReplays(league, { teamId: team?.id ?? null, month: month || null, page }),
    replayMonths(league.id),
    watchAccess(viewer, league, null, 'live'),
    watchAccess(viewer, league, null, 'replay'),
  ]);
  const chip = await chipText(t, { live, replay }, viewer?.id ?? null, rule);
  const watchHref = href(site, '/watch');
  const theatre = (id: number) => href(site, `/watch/${id}`);

  const pick = (s: Broadcast['video']['state']) => broadcasts.live.find(b => b.video.state === s);
  const featured = pick('live') ?? pick('pregame') ?? broadcasts.live[0] ?? null;
  const others = broadcasts.live.filter(b => b !== featured);
  const [featuredCard, otherCards, cards] = await Promise.all([
    featured ? broadcastItems(league, [featured], viewer, theatre) : Promise.resolve([]),
    broadcastItems(league, others, viewer, theatre),
    replayCards(league, replays.items, viewer, theatre),
  ]);
  const notOk = !replay.ok ? replay : !live.ok ? live : null;
  const prompt = notOk ? await promptFor({ site, access: notOk, kind: 'replay', game: null, returnPath: `/${league.slug}/watch` }) : null;
  const pass = await gamePassOn(league);
  const today = todayIn(league.timezone);
  const upcoming = broadcasts.upcoming.slice(0, 8);
  const next = broadcasts.upcoming[0] ?? null;
  const filtered = !!team || !!month;
  const nothing = !broadcasts.live.length && !broadcasts.upcoming.length && !replays.total && !filtered;
  const name = league.shortName || league.name;

  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    if (team && team.slug !== siteTeam?.slug) q.set('team', team.slug);
    if (month) q.set('month', month);
    if (n > 1) q.set('page', String(n));
    const qs = q.toString();
    return `${watchHref}${qs ? `?${qs}` : ''}#replays`;
  };
  const glow = {
    background: 'radial-gradient(55rem 26rem at 88% -12%, color-mix(in oklab, var(--accent) 40%, transparent), transparent 70%), radial-gradient(42rem 26rem at -8% 115%, color-mix(in oklab, var(--brand) 85%, transparent), transparent 70%)',
  } as CSSProperties;

  return (
    <div className="min-h-[70vh] bg-slate-950 text-white">
      <VideoRefresh topics={[`league:${league.id}`]} fallbackSec={180} />
      <section className="relative isolate overflow-hidden border-b border-white/10">
        <div aria-hidden className="absolute inset-0 -z-10 opacity-60" style={glow} />
        <div className="mx-auto max-w-7xl px-4 pb-10 pt-8 sm:px-6 sm:pt-12">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.16em] text-white/55">{name} · {t('Video')}</p>
              <h1 className="mt-1 font-display text-4xl font-extrabold uppercase leading-none tracking-tight sm:text-6xl">
                {t('Live|heading')} <span className="text-white/40">&amp;</span> {t('on demand')}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {broadcasts.live.length > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-live/15 px-3 py-1 font-semibold text-red-200 ring-1 ring-inset ring-live/40">
                  <span aria-hidden className="size-1.5 animate-live rounded-full bg-live" /> {t('{n} on now', { n: broadcasts.live.length })}
                </span>
              )}
              {chip.ok ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 px-3 py-1 font-semibold text-emerald-200 ring-1 ring-inset ring-emerald-400/30">
                  <ShieldCheck className="size-4" aria-hidden /> {chip.text}
                </span>
              ) : (
                <a href="#get-access" className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 font-semibold text-white/85 ring-1 ring-inset ring-white/20 hover:bg-white/15">
                  <ShieldCheck className="size-4" aria-hidden /> {chip.text}
                </a>
              )}
            </div>
          </div>

          {featured ? (
            <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-6">
              <GameVideo site={site} gameId={featured.game.id} />
              <div className="flex flex-col gap-3">
                <LiveBroadcasts items={featuredCard} topics={[`league:${league.id}`]} single />
                <Link href={theatre(featured.game.id)} className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-white font-semibold text-slate-900 hover:bg-slate-100">
                  <MonitorPlay className="size-4" aria-hidden /> {t('Open the theatre')}
                </Link>
                <Link href={href(site, `/games/${featured.game.id}`)} className="inline-flex h-11 items-center justify-center rounded-lg font-semibold text-white/85 ring-1 ring-inset ring-white/20 hover:bg-white/10">
                  {t('Game centre: stats & play-by-play')}
                </Link>
              </div>
            </div>
          ) : next ? (
            <Link href={theatre(next.game.id)} className="group mt-6 flex flex-col gap-4 rounded-2xl bg-white/[0.06] p-5 ring-1 ring-white/10 transition hover:bg-white/[0.09] sm:flex-row sm:items-center sm:p-6">
              <span className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-white/10" aria-hidden><CalendarClock className="size-6" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-white/55">{t('Next on video')}</span>
                <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-display text-2xl font-bold uppercase leading-tight sm:text-3xl">
                  <span className="inline-flex items-center gap-2"><TeamLogo team={next.game.away} size={32} />{next.game.away.name}</span>
                  <span className="text-white/40">{t('at|before home team')}</span>
                  <span className="inline-flex items-center gap-2"><TeamLogo team={next.game.home} size={32} />{next.game.home.name}</span>
                </span>
                <span className="mt-1 block text-white/65">{dayLabel(t, next.game.date, today)} · {siteTime(l, next.game.time)}{next.video.camera ? ` · ${next.video.camera.name}` : ''}</span>
              </span>
              <span className="inline-flex items-center gap-1 font-semibold text-white/85 group-hover:text-white">{t('Details')} <ChevronRight className="size-4" aria-hidden /></span>
            </Link>
          ) : null}
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-12 px-4 py-10 sm:px-6">
        {nothing ? (
          <div className="mx-auto max-w-lg py-12 text-center">
            <span className="mx-auto inline-flex size-14 items-center justify-center rounded-full bg-white/10" aria-hidden><Film className="size-7 text-white/70" /></span>
            <h2 className="mt-4 font-display text-3xl font-extrabold uppercase">{t('No video yet')}</h2>
            <p className="mt-2 text-white/65">
              {t('When the {league} streams a game, it plays here live, and the replay is up shortly after the final horn.', { league: name })}
            </p>
            <Link href={href(site, '/schedule')} className="mt-5 inline-flex h-11 items-center rounded-lg bg-white px-5 font-semibold text-slate-900 hover:bg-slate-100">{t('See the schedule')}</Link>
          </div>
        ) : (
          <>
            {otherCards.length > 0 && (
              <section aria-labelledby="also-live">
                <Heading id="also-live" icon={<Radio className="text-live" />}>{t('Also on now')}</Heading>
                <LiveBroadcasts items={otherCards} topics={[`league:${league.id}`]} />
              </section>
            )}

            {prompt && (
              <div id="get-access" className="scroll-mt-24">
                <PassBand prompt={prompt} leagueName={name} gamePassFrom={pass ? siteMoney(t.locale, pass.amount, pass.currency) : null} t={t} />
              </div>
            )}

            {upcoming.length > 0 && (
              <section aria-labelledby="coming-up">
                <Heading id="coming-up" icon={<CalendarClock className="text-white/70" />}>{t('Coming up on video')}</Heading>
                <ul className="divide-y divide-white/10 overflow-hidden rounded-xl bg-white/[0.04] ring-1 ring-white/10">
                  {upcoming.map(b => (
                    <li key={b.game.id}>
                      <Link href={theatre(b.game.id)} className="flex items-center gap-3 px-4 py-3 transition hover:bg-white/[0.06] sm:gap-4">
                        <span className="w-24 shrink-0 sm:w-32">
                          <span className="block text-sm font-semibold">{dayLabel(t, b.game.date, today)}</span>
                          <span className="block text-xs text-white/55">{siteTime(l, b.game.time)}</span>
                        </span>
                        <span className="flex min-w-0 flex-1 items-center gap-2 text-sm sm:text-base">
                          <TeamLogo team={b.game.away} size={26} />
                          <span className="truncate font-medium"><span className="sm:hidden">{b.game.away.abbr || b.game.away.name}</span><span className="hidden sm:inline">{b.game.away.city} {b.game.away.name}</span></span>
                          <span className="shrink-0 text-white/40">{t('at|before home team')}</span>
                          <TeamLogo team={b.game.home} size={26} />
                          <span className="truncate font-medium"><span className="sm:hidden">{b.game.home.abbr || b.game.home.name}</span><span className="hidden sm:inline">{b.game.home.city} {b.game.home.name}</span></span>
                        </span>
                        {b.game.freeVideo && rule === 'package' && (
                          <span className="hidden shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/30 sm:inline">{t('Free game')}</span>
                        )}
                        <ChevronRight className="size-4 shrink-0 text-white/40" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section id="replays" aria-labelledby="replays-title" className="scroll-mt-24">
              <Heading
                id="replays-title"
                icon={<Film className="text-white/70" />}
                action={(
                  <ReplayFilters
                    action={watchHref}
                    teams={teams.map(x => ({ value: x.slug, label: `${x.city} ${x.name}`.trim() }))}
                    months={months.map(m => ({ value: m, label: monthLabel(m) }))}
                    team={team?.slug ?? ''}
                    month={month}
                  />
                )}
              >
                {t('Replays')}
              </Heading>
              {cards.length ? (
                <>
                  <p className="mb-4 text-sm text-white/55">
                    {(() => {
                      const games = t.n(replays.total, '{n} game|count', '{n} games|count');
                      if (team && month) return t('{games} with the {team} in {month}', { games, team: team.name, month: monthLabel(month) });
                      if (team) return t('{games} with the {team}', { games, team: team.name });
                      return month ? t('{games} in {month}', { games, month: monthLabel(month) }) : games;
                    })()}
                  </p>
                  <div className="grid grid-cols-1 gap-x-4 gap-y-6 min-[30rem]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {cards.map(c => <ReplayCard key={c.href} {...c} t={t} />)}
                  </div>
                  {replays.pages > 1 && (
                    <nav aria-label={t('Replay pages')} className="mt-8 flex items-center justify-center gap-2 text-sm">
                      {replays.page > 1 ? (
                        <Link href={pageHref(replays.page - 1)} scroll={false} className="inline-flex h-10 items-center gap-1 rounded-lg px-3 font-semibold ring-1 ring-inset ring-white/20 hover:bg-white/10"><ChevronLeft className="size-4" aria-hidden /> {t('Newer')}</Link>
                      ) : <span className="inline-flex h-10 items-center gap-1 rounded-lg px-3 font-semibold text-white/30 ring-1 ring-inset ring-white/10"><ChevronLeft className="size-4" aria-hidden /> {t('Newer')}</span>}
                      <span className="px-3 text-white/60">{t('Page {at} of {pages}', { at: replays.page, pages: replays.pages })}</span>
                      {replays.page < replays.pages ? (
                        <Link href={pageHref(replays.page + 1)} scroll={false} className="inline-flex h-10 items-center gap-1 rounded-lg px-3 font-semibold ring-1 ring-inset ring-white/20 hover:bg-white/10">{t('Older')} <ChevronRight className="size-4" aria-hidden /></Link>
                      ) : <span className="inline-flex h-10 items-center gap-1 rounded-lg px-3 font-semibold text-white/30 ring-1 ring-inset ring-white/10">{t('Older')} <ChevronRight className="size-4" aria-hidden /></span>}
                    </nav>
                  )}
                </>
              ) : (
                <div className="rounded-xl bg-white/[0.04] px-6 py-12 text-center ring-1 ring-white/10">
                  <p className="font-display text-xl font-bold uppercase">{filtered ? t('No replays match') : t('No replays yet')}</p>
                  <p className="mt-1 text-sm text-white/60">
                    {filtered ? t('Try another team or month.') : t('Each streamed game’s replay is up here shortly after the final horn.')}
                  </p>
                  {filtered && <Link href={watchHref} className="mt-4 inline-flex h-10 items-center rounded-lg bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-100">{t('Show every replay')}</Link>}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
