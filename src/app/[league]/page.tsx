// A league's home page: the featured game at centre ice, the top stories, the latest results and the
// next games, with the standings and leaders alongside. On a team's own site it is the team's home page.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { CalendarDays, CalendarPlus, PlayCircle, Radio } from 'lucide-react';
import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { CentreIce, type CentreIceGame } from '@/components/league/CentreIce';
import { LeaderTabs } from '@/components/site/LeaderTabs';
import { NewsFeature, NewsRow, NewsTile } from '@/components/site/NewsCard';
import { ScoreCard } from '@/components/site/ScoreCard';
import { Page, SectionTitle } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { StarCard } from '@/components/site/StarCards';
import { TeamSiteHome } from '@/components/site/teamsite/TeamSiteHome';
import { Empty } from '@/components/ui/Empty';
import { addDays, dayOfWeek, todayIn } from '@/lib/dates';
import { fixed, pct } from '@/lib/hockey/format';
import { num, type Translator } from '@/lib/i18n';
import { siteDay, siteTime, starPeriodName, weekdayName } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { clinchFor, gamesAround, leadersFor, leagueTeams, standingsFor, type ScheduleGame } from '@/lib/hockey/queries';
import { statShown } from '@/lib/hockey/stat-catalog';
import { getCurrentSeason, href, resolveSite } from '@/lib/leagues';
import { leagueFeatures } from '@/lib/leagues/features';
import { PERIOD_TITLE } from '@/lib/people/star-rules';
import { latestStars } from '@/lib/people/stars';
import { newsList } from '@/lib/site/news';
import { withExtras } from '@/lib/site/scores';
import { findTeam } from '@/lib/site/teams';
import { cleanUrl } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]'>): Promise<Metadata> {
  const site = await resolveSite((await params).league);
  if (!site?.teamId) return {};
  const team = await findTeam(site.league.id, String(site.teamId));
  if (!team) return {};
  const t = await siteT(site.league);
  return {
    title: { absolute: `${team.city} ${team.name}` },
    description: t('Schedule, results, roster and stats of the {team} of the {league}.', { team: `${team.city} ${team.name}`.trim(), league: site.league.name }),
  };
}

/** A box in the right-hand column: its title on a band of the league's colour. */
function Panel({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="overflow-hidden rounded-card border border-line bg-white">
      <header className="flex items-center justify-between gap-3 bg-brand px-4 py-3 text-brand-contrast">
        <h2 id={id} className="font-display text-xl leading-none font-extrabold uppercase">{title}</h2>
        {action && <div className="text-sm font-semibold [&_a]:opacity-85 [&_a:hover]:underline [&_a:hover]:opacity-100">{action}</div>}
      </header>
      {children}
    </section>
  );
}

/** The featured game: one being played, else the next one today, else a result from today or yesterday, else the next game. */
function pickFeatured(around: ScheduleGame[], today: string): ScheduleGame | null {
  const yesterday = addDays(today, -1);
  const finals = around.filter(g => g.status === 'final');
  return around.find(g => g.status === 'live')
    ?? around.find(g => g.date === today && g.status === 'scheduled')
    ?? finals.filter(g => g.date === today || g.date === yesterday).at(-1)
    ?? around.find(g => g.date > today && g.status === 'scheduled')
    ?? finals.at(-1)
    ?? null;
}

function whenLabel(g: ScheduleGame, today: string, t: Translator): string {
  if (g.status === 'live') return t('Live now');
  if (g.date === today) return g.status === 'scheduled' && (g.time ?? '') >= '17:00' ? t('Tonight') : t('Today');
  if (g.date === addDays(today, -1)) return t('Yesterday');
  if (g.date === addDays(today, 1)) return t('Tomorrow');
  return g.status === 'scheduled' ? t('Next game') : t('Latest result');
}

export default async function LeagueHome({ params }: PageProps<'/[league]'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  if (site.teamId) return <TeamSiteHome site={site} />;

  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const season = await getCurrentSeason(league.id);
  const today = todayIn(league.timezone);
  const regulation = league.rules.periods.count;
  const [around, sd, clinch, leaders, stories, features, teamRows, lastStars] = await Promise.all([
    gamesAround(league, season?.id ?? null, { back: 7, ahead: 10 }),
    season ? standingsFor(league, season.id) : null,
    season ? clinchFor(league, season.id) : null,
    season ? leadersFor(league, season.id, 5) : null,
    newsList(league.id, { limit: 8 }),
    leagueFeatures(league.id, season?.id ?? null),
    leagueTeams(league.id),
    latestStars(league),
  ]);
  // the latest players of the week (or month), while they're recent
  const stars = lastStars && lastStars.end >= addDays(today, lastStars.period === 'week' ? -21 : -45) ? lastStars : null;

  const gameHref = (id: number) => href(site, `/games/${id}`);
  const card = (g: (typeof around)[number]) => toSummary(g, gameHref(g.id), regulation);
  const topics = [`league:${league.id}`];

  // centre ice
  const pick = pickFeatured(around, today);
  const [featuredGame] = pick ? await withExtras(league, [pick]) : [];
  const hero: CentreIceGame | null = featuredGame ? {
    ...card(featuredGame),
    hasVideo: featuredGame.hasVideo,
    venueName: featuredGame.venueName,
    homeRec: featuredGame.homeRec,
    awayRec: featuredGame.awayRec,
    when: whenLabel(featuredGame, today, t),
    watchHref: features.hasVideo && (featuredGame.hasVideo || featuredGame.status === 'live') ? href(site, `/games/${featuredGame.id}#video`) : null,
    ticketsHref: cleanUrl(teamRows.get(featuredGame.homeTeamId)?.ticketsUrl),
  } : null;

  const live = around.filter(g => g.status === 'live' && g.id !== featuredGame?.id);
  const upcoming = around.filter(g => g.date >= today && g.status === 'scheduled' && g.id !== featuredGame?.id).slice(0, 6);
  const results = await withExtras(league, around.filter(g => g.status === 'final' && g.date <= today && g.id !== featuredGame?.id).reverse().slice(0, 4));
  const lastDay = results[0]?.date;
  const featured = stories.find(s => s.featured) ?? stories[0] ?? null;
  const more = stories.filter(s => s !== featured);
  const story = (slug: string) => href(site, `/news/${slug}`);
  const player = (id: number) => href(site, `/players/${id}`);
  const singleDivision = !sd || sd.byDivision.length < 2;
  const entry = <T extends { player: { id: number } }>(r: T, value: string) => ({ ...r, value, href: player(r.player.id) }) as T & { value: string; href: string };

  return (
    <>
      <h1 className="sr-only">{league.name}</h1>
      {hero && <CentreIce game={hero} topics={topics} />}

      <Page className="sm:py-10">
        {live.length > 0 && (
          <section aria-labelledby="live-now" className="mb-10">
            <SectionTitle id="live-now" title={<span className="flex items-center gap-2"><Radio className="size-6 text-live" aria-hidden /> {t('Also live')}</span>} />
            <LiveGames games={live.map(card)} topics={topics} />
          </section>
        )}

        <div className="grid gap-x-8 gap-y-10 lg:grid-cols-12">
          <div className="min-w-0 space-y-12 lg:col-span-8">
            {featured && (
              <section aria-labelledby="top-stories">
                <SectionTitle id="top-stories" title={t('Top stories')} action={<Link href={href(site, '/news')} className="text-slate-700 hover:underline">{t('All news')}</Link>} />
                <div className="grid gap-x-6 gap-y-4 md:grid-cols-12">
                  <div className={more.length ? 'md:col-span-7' : 'md:col-span-12'}>
                    <NewsFeature item={featured} href={story(featured.slug)} />
                  </div>
                  {more.length > 0 && (
                    <div className="divide-y divide-line md:col-span-5 md:-mt-3">
                      {more.slice(0, 4).map(n => <NewsRow key={n.id} item={n} href={story(n.slug)} />)}
                    </div>
                  )}
                </div>
                {more.length > 4 && (
                  <div className="mt-8 grid gap-6 sm:grid-cols-3">
                    {more.slice(4, 7).map(n => <NewsTile key={n.id} item={n} href={story(n.slug)} />)}
                  </div>
                )}
              </section>
            )}

            {results.length > 0 && (
              <section aria-labelledby="results-title">
                <SectionTitle id="results-title" title={t('Latest results')} action={<Link href={href(site, `/scores?date=${lastDay}`)} className="text-slate-700 hover:underline">{t('Scoreboard')}</Link>} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {results.map(g => (
                    <ScoreCard key={g.id} g={g} gameHref={gameHref(g.id)} watchHref={features.hasVideo ? `${gameHref(g.id)}#video` : null} regulation={regulation} showDate />
                  ))}
                </div>
              </section>
            )}

            {stars && (
              <section aria-labelledby="stars-title">
                <SectionTitle id="stars-title" title={t(PERIOD_TITLE[stars.period])}
                  action={<Link href={href(site, `/players-of-the-week${stars.period === 'month' ? '?period=month' : ''}`)} className="text-slate-700 hover:underline">{t('All of them')}</Link>} />
                <p className="-mt-1 mb-3 text-sm font-semibold text-slate-500">{starPeriodName(l, stars.period, stars.start, stars.end)}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {stars.picks.map(p => <StarCard key={p.slot} site={site} pick={p} period={stars.period} compact />)}
                </div>
              </section>
            )}

            {sd && sd.rows.length > 0 && !singleDivision && (
              <section aria-labelledby="standings-title">
                <SectionTitle id="standings-title" title={t('Standings')} action={<Link href={href(site, '/standings')} className="text-slate-700 hover:underline">{t('Full standings')}</Link>} />
                <div className="grid gap-4 xl:grid-cols-2">
                  {sd.byDivision.map(d => (
                    <div key={d.key} className="card overflow-hidden">
                      <h3 className="border-b border-line px-4 py-2.5 font-display text-lg leading-none font-extrabold uppercase text-slate-900">{d.name}</h3>
                      <StandingsTable site={site} rows={d.rows} variant="compact" marks={clinch?.marks} caption={d.name} short />
                    </div>
                  ))}
                </div>
                {clinch && clinch.legend.length > 0 && (
                  <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-slate-500">{clinch.legend.map(([m, title]) => <span key={m}><b className="text-slate-700">{m}</b> {t(title)}</span>)}</p>
                )}
              </section>
            )}

            {!featured && !results.length && (!sd || !sd.rows.length) && (
              <Empty icon={<CalendarDays />} title={t('Welcome to the {league}', { league: league.name })}>
                {t('The schedule, standings and news appear here as the season gets going.')}
              </Empty>
            )}
          </div>

          <aside className="min-w-0 space-y-8 lg:col-span-4">
            {sd && sd.rows.length > 0 && singleDivision && (
              <Panel id="standings-title" title={t('Standings')} action={<Link href={href(site, '/standings')}>{t('Full standings')}</Link>}>
                <StandingsTable site={site} rows={sd.rows} variant="compact" marks={clinch?.marks} caption={t('Standings')} short />
                {clinch && clinch.legend.length > 0 && (
                  <p className="flex flex-wrap gap-x-3 border-t border-line px-4 py-2 text-xs text-slate-500">{clinch.legend.map(([m, title]) => <span key={m}><b className="text-slate-700">{m}</b> {t(title)}</span>)}</p>
                )}
              </Panel>
            )}

            {upcoming.length > 0 && (
              <Panel id="upcoming-title" title={t('Coming up')} action={<Link href={href(site, '/schedule')}>{t('Schedule')}</Link>}>
                <ul className="divide-y divide-line">
                  {upcoming.map(g => (
                    <li key={g.id}>
                      <Link href={gameHref(g.id)} className="group flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                        <span className="w-14 shrink-0 font-display leading-tight uppercase">
                          <span className="block text-[0.9375rem] font-extrabold text-slate-900">{g.date === today ? t('Today|short') : weekdayName(l, dayOfWeek(g.date))}</span>
                          <span className="block text-xs font-semibold text-slate-500">{siteDay(l, g.date, 'day')}</span>
                        </span>
                        <span className="min-w-0 flex-1 space-y-1">
                          {[g.away, g.home].map((tm, i) => (
                            <span key={tm.id} className="flex items-center gap-2 text-sm">
                              <TeamLogo team={tm} size={20} />
                              <span className="truncate font-semibold text-slate-800 group-hover:underline">{i === 1 && <span className="font-normal text-slate-500">{t('at|before home team')} </span>}{tm.city} {tm.name}</span>
                            </span>
                          ))}
                        </span>
                        <span className="shrink-0 text-right text-sm font-semibold text-slate-700 tabular-nums">{siteTime(l, g.time)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}

            {leaders && (leaders.points.length > 0 || leaders.gaa.length > 0) && (
              <Panel id="leaders-title" title={t('Leaders')} action={<Link href={href(site, '/stats')}>{t('All stats')}</Link>}>
                <LeaderTabs categories={[
                  { key: 'pts', tab: t('Points'), unit: t('points|unit'), entries: leaders.points.map(r => entry(r, String(r.pts))) },
                  { key: 'g', tab: t('Goals'), unit: t('goals|unit'), entries: leaders.goals.map(r => entry(r, String(r.g))) },
                  { key: 'a', tab: t('Assists'), unit: t('assists|unit'), entries: leaders.assists.map(r => entry(r, String(r.a))) },
                  ...(statShown(league.rules.playerStats, 'goalie', 'gaa') ? [{ key: 'gaa', tab: t('GAA'), unit: t('goals against avg'), entries: leaders.gaa.map(r => entry(r, num(l, fixed(r.gaa, 2)))) }] : []),
                  ...(statShown(league.rules.playerStats, 'goalie', 'svPct') ? [{ key: 'sv', tab: t('SV%'), unit: t('save percentage'), entries: leaders.svPct.map(r => entry(r, num(l, pct(r.svPct)))) }] : []),
                  { key: 'w', tab: t('Wins'), unit: t('wins|unit'), entries: leaders.wins.filter(r => r.w > 0).map(r => entry(r, String(r.w))) },
                ]} />
              </Panel>
            )}

            {features.hasVideo && (
              <Link href={href(site, '/watch')} className="group relative block overflow-hidden rounded-card bg-brand-deep p-6 text-brand-contrast">
                <div aria-hidden className="absolute inset-y-0 left-0 w-1.5 bg-accent" />
                <PlayCircle className="size-9" aria-hidden />
                <p className="mt-3 font-display text-[1.75rem] leading-none font-extrabold uppercase">{t('Watch every game')}</p>
                <p className="mt-2 text-sm opacity-80">{t('Live streams and full replays of {league} games.', { league: league.shortName || league.name })}</p>
                <span className="mt-4 inline-flex text-sm font-bold group-hover:underline">{t('Go to Watch')}</span>
              </Link>
            )}

            {season && (
              <section aria-labelledby="calendar-title" className="rounded-card border border-line bg-white p-5">
                <CalendarPlus className="size-6 text-slate-700" aria-hidden />
                <h2 id="calendar-title" className="mt-2 font-display text-xl leading-none font-extrabold uppercase text-slate-900">{t('Never miss a game')}</h2>
                <p className="mt-2 text-sm text-slate-600">{t('Add the league schedule, or one team’s games, to your Google, Apple or Outlook calendar. It updates by itself.')}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <a href={`webcal://${(await headers()).get('host') ?? ''}/api/v2/leagues/${league.slug}/calendar.ics`} className="font-semibold text-brand hover:underline">{t('Subscribe to the league calendar')}</a>
                  <Link href={href(site, '/schedule')} className="text-slate-600 hover:text-slate-900 hover:underline">{t('One team’s games')}</Link>
                </div>
              </section>
            )}
          </aside>
        </div>
      </Page>
    </>
  );
}
