// A league's home page: live games, today's and the next games, the latest results, news,
// standings and leaders. On a team's own domain it is that team's page.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { headers } from 'next/headers';
import { ArrowRight, CalendarDays, CalendarPlus, MonitorPlay, Radio } from 'lucide-react';
import { db } from '@/db';
import { sponsors } from '@/db/schema';
import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { LeaderList } from '@/components/site/Leaders';
import { NewsFeature, NewsRow, NewsTile } from '@/components/site/NewsCard';
import { ScoreCard } from '@/components/site/ScoreCard';
import { Page, SectionTitle } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { TeamPage } from '@/components/site/team/TeamPage';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { formatDay, todayIn } from '@/lib/dates';
import { fixed, pct } from '@/lib/hockey/format';
import { clinchFor, gamesAround, leadersFor, standingsFor } from '@/lib/hockey/queries';
import { getCurrentSeason, href, resolveSite } from '@/lib/leagues';
import { leagueFeatures } from '@/lib/leagues/features';
import { newsList } from '@/lib/site/news';
import { withExtras } from '@/lib/site/scores';
import { findTeam } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';

export async function generateMetadata({ params }: PageProps<'/[league]'>): Promise<Metadata> {
  const site = await resolveSite((await params).league);
  if (!site?.teamId) return {};
  const team = await findTeam(site.league.id, String(site.teamId));
  if (!team) return {};
  return {
    title: { absolute: `${team.city} ${team.name}` },
    description: `Schedule, results, roster and stats of the ${team.city} ${team.name} of the ${site.league.name}.`,
  };
}

export default async function LeagueHome({ params, searchParams }: PageProps<'/[league]'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  if (site.teamId) return <TeamPage site={site} teamKey={String(site.teamId)} searchParams={await searchParams} home />;

  const { league } = site;
  const season = await getCurrentSeason(league.id);
  const today = todayIn(league.timezone);
  const regulation = league.rules.periods.count;
  const [around, sd, clinch, leaders, stories, features, partners] = await Promise.all([
    gamesAround(league, season?.id ?? null, { back: 7, ahead: 10 }),
    season ? standingsFor(league, season.id) : null,
    season ? clinchFor(league, season.id) : null,
    season ? leadersFor(league, season.id, 5) : null,
    newsList(league.id, { limit: 7 }),
    leagueFeatures(league.id, season?.id ?? null),
    db.select().from(sponsors).where(and(eq(sponsors.leagueId, league.id), isNull(sponsors.teamId), eq(sponsors.active, true)))
      .orderBy(asc(sponsors.sortOrder), asc(sponsors.name)).limit(8),
  ]);

  const card = (g: (typeof around)[number]) => toSummary(g, href(site, `/games/${g.id}`), regulation);
  const live = around.filter(g => g.status === 'live');
  const todays = around.filter(g => g.date === today && g.status !== 'live');
  const upcoming = around.filter(g => g.date > today && g.status === 'scheduled').slice(0, 5);
  const results = await withExtras(league, around.filter(g => g.status === 'final' && g.date < today).reverse().slice(0, 4));
  const lastDay = results[0]?.date;
  const topics = [`league:${league.id}`];
  const featured = stories.find(s => s.featured) ?? stories[0] ?? null;
  const more = stories.filter(s => s !== featured);
  const story = (slug: string) => href(site, `/news/${slug}`);
  const player = (id: number) => href(site, `/players/${id}`);
  const singleDivision = !sd || sd.byDivision.length < 2;

  return (
    <Page>
      <h1 className="sr-only">{league.name}</h1>

      {live.length > 0 && (
        <section aria-labelledby="live-now" className="mb-8">
          <SectionTitle id="live-now" title={<span className="flex items-center gap-2"><Radio className="size-5 text-live" aria-hidden /> Live now</span>} />
          <LiveGames games={live.map(card)} topics={topics} />
        </section>
      )}

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="min-w-0 space-y-8 lg:col-span-2">
          {featured ? (
            <section aria-label="Top stories" className="space-y-4">
              <NewsFeature item={featured} href={story(featured.slug)} />
              {more.length > 0 && (
                <div className={more.slice(0, 4).length === 3 ? 'grid gap-4 sm:grid-cols-3' : 'grid gap-4 sm:grid-cols-2'}>
                  {more.slice(0, 4).map(n => <NewsTile key={n.id} item={n} href={story(n.slug)} />)}
                </div>
              )}
              {more.length > 4 && (
                <Card className="px-4">
                  <div className="divide-y divide-slate-100">
                    {more.slice(4).map(n => <NewsRow key={n.id} item={n} href={story(n.slug)} />)}
                  </div>
                </Card>
              )}
              <p className="text-right text-sm"><Link href={href(site, '/news')} className="link">All news <ArrowRight className="inline size-3.5" aria-hidden /></Link></p>
            </section>
          ) : null}

          {results.length > 0 && (
            <section aria-labelledby="results-title">
              <SectionTitle id="results-title" title="Latest results" action={<Link href={href(site, `/scores?date=${lastDay}`)} className="link">Scoreboard</Link>} />
              <div className="grid gap-4 sm:grid-cols-2">
                {results.map(g => (
                  <ScoreCard key={g.id} g={g} gameHref={href(site, `/games/${g.id}`)} watchHref={href(site, `/games/${g.id}#video`)} regulation={regulation} showDate />
                ))}
              </div>
            </section>
          )}

          {sd && sd.rows.length > 0 && (
            <section aria-labelledby="standings-title">
              <SectionTitle id="standings-title" title="Standings" action={<Link href={href(site, '/standings')} className="link">Full standings</Link>} />
              <div className="space-y-4">
                {(singleDivision ? [{ key: 'all', name: '', rows: sd.rows }] : sd.byDivision).map(d => (
                  <Card key={d.key}>
                    {d.name && <CardHeader title={d.name} className="py-2.5" />}
                    <StandingsTable site={site} rows={d.rows} variant="compact" marks={clinch?.marks} caption={d.name || 'Standings'} />
                  </Card>
                ))}
              </div>
              {clinch && clinch.legend.length > 0 && (
                <p className="mt-2 text-xs text-slate-500">{clinch.legend.map(([m, t]) => `${m}: ${t}`).join(' · ')}</p>
              )}
            </section>
          )}

          {!featured && (!sd || !sd.rows.length) && (
            <Empty icon={<CalendarDays />} title={`Welcome to the ${league.name}`}>
              The schedule, standings and news appear here as the season gets going.
            </Empty>
          )}
        </div>

        <aside className="min-w-0 space-y-6">
          <Card>
            <CardHeader
              title={todays.length ? 'Today' : 'Coming up'}
              subtitle={todays.length ? formatDay(today, 'long') : undefined}
              action={<Link href={href(site, '/scores')} className="link text-sm">Scores</Link>}
            />
            <div className="p-3">
              <LiveGames
                games={(todays.length ? todays : upcoming).map(card)}
                topics={topics}
                variant="list"
                empty={<p className="px-2 py-4 text-sm text-slate-500">No games scheduled in the next few days.</p>}
              />
              {todays.length > 0 && upcoming.length > 0 && (
                <>
                  <h3 className="eyebrow mt-4 mb-2 px-1">Coming up</h3>
                  <LiveGames games={upcoming.slice(0, 3).map(card)} topics={topics} variant="list" />
                </>
              )}
            </div>
          </Card>


          {leaders && (leaders.points.length > 0 || leaders.gaa.length > 0) && (
            <Card>
              <CardHeader title="Leaders" subtitle={season?.name} action={<Link href={href(site, '/stats')} className="link text-sm">All stats</Link>} />
              <div className="grid gap-5 p-4 sm:grid-cols-2 lg:grid-cols-1">
                <LeaderList title="Points" playerHref={player} entries={leaders.points.slice(0, 4).map(r => ({ player: r.player, team: r.team, value: String(r.pts) }))} />
                <LeaderList title="Goals" playerHref={player} entries={leaders.goals.slice(0, 4).map(r => ({ player: r.player, team: r.team, value: String(r.g) }))} />
                <LeaderList title="Assists" playerHref={player} entries={leaders.assists.slice(0, 4).map(r => ({ player: r.player, team: r.team, value: String(r.a) }))} />
                <LeaderList title="Goals-against average" playerHref={player} entries={leaders.gaa.slice(0, 4).map(r => ({ player: r.player, team: r.team, value: fixed(r.gaa, 2) }))} />
                <LeaderList title="Save percentage" playerHref={player} entries={leaders.svPct.slice(0, 4).map(r => ({ player: r.player, team: r.team, value: pct(r.svPct) }))} />
                <LeaderList title="Goalie wins" playerHref={player} entries={leaders.wins.filter(r => r.w > 0).slice(0, 4).map(r => ({ player: r.player, team: r.team, value: String(r.w) }))} />
              </div>
            </Card>
          )}

          {season && (
            <Card>
              <div className="p-5">
                <CalendarPlus className="size-6 text-accent" aria-hidden />
                <p className="mt-2 font-display text-xl font-bold uppercase text-slate-900">Never miss a game</p>
                <p className="mt-1 text-sm text-slate-600">Add the full league schedule, or just your team, to your Google, Apple or Outlook calendar. It updates by itself.</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <a href={`webcal://${(await headers()).get('host') ?? ''}/api/v2/leagues/${league.slug}/calendar.ics`} className="font-semibold text-brand hover:underline">Subscribe to the league calendar</a>
                  <Link href={href(site, '/schedule')} className="text-slate-600 hover:text-slate-900 hover:underline">One team's games</Link>
                </div>
              </div>
            </Card>
          )}

          {features.hasVideo && (
            <Link href={href(site, '/watch')} className="group block overflow-hidden rounded-card bg-brand text-brand-contrast shadow-card">
              <div className="relative p-5">
                <div aria-hidden className="absolute inset-0 opacity-25 [background:radial-gradient(30rem_12rem_at_100%_0%,var(--accent)_0%,transparent_60%)]" />
                <MonitorPlay className="relative size-7 text-accent" aria-hidden />
                <p className="relative mt-3 font-display text-2xl font-extrabold uppercase leading-tight">Watch every game</p>
                <p className="relative mt-1 text-sm opacity-80">Live streams and full replays of {league.shortName || league.name} games.</p>
                <span className="relative mt-4 inline-flex items-center gap-1.5 text-sm font-semibold group-hover:underline">Go to Watch <ArrowRight className="size-4" aria-hidden /></span>
              </div>
            </Link>
          )}

          {partners.length > 0 && (
            <Card>
              <CardHeader title="Partners" />
              <ul className="grid grid-cols-2 gap-3 p-4">
                {partners.map(s => {
                  const logo = mediaUrl(s.logoKey);
                  const inner = logo
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={logo} alt={s.name} className="mx-auto h-10 w-auto object-contain" loading="lazy" />
                    : <span className="text-sm font-semibold text-slate-700">{s.name}</span>;
                  return (
                    <li key={s.id} className="flex min-h-16 items-center justify-center rounded-lg border border-slate-100 bg-slate-50/60 px-2 text-center">
                      {s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer sponsored" className="hover:opacity-80">{inner}</a> : inner}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          {!features.hasVideo && season && (
            <ButtonLink href={href(site, '/schedule')} variant="secondary" className="w-full"><CalendarDays className="size-4" aria-hidden /> Full schedule</ButtonLink>
          )}
        </aside>
      </div>
    </Page>
  );
}
