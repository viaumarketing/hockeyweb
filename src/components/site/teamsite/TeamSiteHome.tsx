// A team's own website, home page: the next game with a countdown (or the live one), the season so
// far, the team's news and results, the game-day card with tickets, and news from the league.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CalendarPlus, MapPin, Ticket } from 'lucide-react';
import { FollowButton } from '@/components/account/FollowButton';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { qs } from '@/components/site/Filters';
import { NewsFeature, NewsRow } from '@/components/site/NewsCard';
import { ScoreCard } from '@/components/site/ScoreCard';
import { Page, SectionTitle } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { BuyTickets, TicketsCard } from '@/components/site/team/TeamCards';
import { LeadersCard, UpcomingRow } from '@/components/site/team/TeamPage';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { formatDay, formatTime, todayIn, zonedToUtc } from '@/lib/dates';
import { standingsFor, type ScheduleGame, type TeamRow } from '@/lib/hockey/queries';
import { getCurrentSeason, href, type Site } from '@/lib/leagues';
import { mapUrl } from '@/lib/site/links';
import { newsList } from '@/lib/site/news';
import { leagueBase, siteTeam, teamVenue, type VenueRow } from '@/lib/site/teamsite';
import { teamPageData } from '@/lib/site/teams';
import { ordinal } from '@/lib/text';
import { Countdown } from './Countdown';

const heroButton = 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/15 px-3 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/25';

export async function TeamSiteHome({ site }: { site: Site }) {
  const { league } = site;
  const team = await siteTeam(site);
  if (!team) notFound();
  const season = await getCurrentSeason(league.id);
  const today = todayIn(league.timezone);
  const [data, sd, teamNews, allNews, venue, lb] = await Promise.all([
    season ? teamPageData(league, season.id, team, today) : null,
    season ? standingsFor(league, season.id) : null,
    newsList(league.id, { teamId: team.id, limit: 5 }),
    newsList(league.id, { limit: 12 }),
    teamVenue(league.id, team.homeVenueId),
    leagueBase(site),
  ]);
  // the league's own announcements: not about one team or game
  const leagueNews = allNews.filter(n => !n.teamId && !n.gameId).slice(0, 4);
  const regulation = league.rules.periods.count;
  const gameHref = (id: number) => href(site, `/games/${id}`);
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const division = sd?.byDivision.find(d => d.rows.some(r => r.team.id === team.id));
  const live = data?.live ?? null;
  const next = data?.next ?? null;
  const nextHome = data?.schedule.find(g => g.status === 'scheduled' && g.date >= today && g.homeTeamId === team.id) ?? null;
  const ics = `/api/v2/leagues/${league.slug}/calendar.ics${qs({ team: team.slug })}`;
  const p = data?.place;
  const [featured, ...moreNews] = teamNews;

  return (
    <>
      {live && <LiveRefresh topics={[`team:${team.id}`, `game:${live.id}`]} fallbackSec={45} />}
      <section className="relative overflow-hidden bg-brand text-brand-contrast">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ background: 'radial-gradient(48rem 24rem at 100% 0%, color-mix(in oklab, var(--accent) 40%, transparent), transparent 70%)' }}
        />
        <div className="relative mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-6 lg:grid-cols-5 lg:py-12">
          <div className="min-w-0 lg:col-span-3">
            {live ? (
              <div aria-live="polite">
                <p className="text-sm font-semibold uppercase tracking-[0.14em] opacity-80">Live now</p>
                <div className="mt-3 max-w-xl text-slate-900">
                  <ScoreCard g={live} gameHref={gameHref(live.id)} watchHref={`${gameHref(live.id)}#video`} regulation={regulation} />
                </div>
              </div>
            ) : next ? (
              <NextGame site={site} team={team} g={next} today={today} tz={league.timezone} ics={ics} />
            ) : (
              <div>
                <p className="text-sm font-semibold uppercase tracking-[0.14em] opacity-80">{season?.name ?? 'Welcome'}</p>
                <h1 className="mt-2 font-display text-4xl font-extrabold uppercase leading-none tracking-tight sm:text-5xl">{team.city} {team.name}</h1>
                <p className="mt-3 max-w-xl opacity-85">
                  {data?.recent.length ? 'No more games on the schedule for now. Catch up on the latest results below.' : `The ${season?.name ?? 'season'} schedule appears here once the league publishes it.`}
                </p>
              </div>
            )}
          </div>
          <div className="min-w-0 lg:col-span-2">
            <div className="rounded-2xl bg-black/15 p-5 ring-1 ring-inset ring-white/15">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] opacity-75">{season ? `${season.name} season` : 'Season'}</p>
              {p && p.row.gp > 0 ? (
                <>
                  <p className="score mt-1 text-5xl leading-none" title="Wins, losses, overtime losses">
                    {p.row.w}-{p.row.l}-{p.row.otl + p.row.sol}{p.row.t ? `-${p.row.t}` : ''}
                  </p>
                  <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-black/10 py-2">
                      <dt className="text-[0.65rem] font-semibold uppercase tracking-wider opacity-75">Points</dt>
                      <dd className="score text-2xl">{p.row.pts}</dd>
                    </div>
                    <div className="rounded-lg bg-black/10 py-2">
                      <dt className="text-[0.65rem] font-semibold uppercase tracking-wider opacity-75">{p.divName ? 'Division' : 'Place'}</dt>
                      <dd className="score text-2xl" title={p.divName ?? undefined}>{p.divRank ? ordinal(p.divRank) : '-'}</dd>
                    </div>
                    <div className="rounded-lg bg-black/10 py-2">
                      <dt className="text-[0.65rem] font-semibold uppercase tracking-wider opacity-75">Streak</dt>
                      <dd className="score text-2xl">{p.row.streak || '-'}</dd>
                    </div>
                  </dl>
                  {p.clinched && <p className="mt-3 inline-flex rounded-full bg-white/20 px-2.5 py-0.5 text-xs font-bold uppercase">{p.clinched.title}</p>}
                </>
              ) : (
                <p className="mt-2 opacity-85">No games played yet this season.</p>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Link href={href(site, '/schedule')} className={heroButton}>Full schedule</Link>
                <FollowButton site={site} teamId={team.id} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <Page>
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="min-w-0 space-y-8 lg:col-span-2">
            {featured && (
              <section aria-labelledby="news-title">
                <SectionTitle id="news-title" title="Latest news" action={<Link href={href(site, '/news')} className="link">More news</Link>} />
                <div className="space-y-4">
                  <NewsFeature item={featured} href={href(site, `/news/${featured.slug}`)} />
                  {moreNews.length > 0 && (
                    <Card className="px-4">
                      <div className="divide-y divide-slate-100">
                        {moreNews.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} />)}
                      </div>
                    </Card>
                  )}
                </div>
              </section>
            )}
            {data && data.recent.length > 0 && (
              <section aria-labelledby="results-title">
                <SectionTitle id="results-title" title="Recent results" action={<Link href={href(site, '/schedule')} className="link">Schedule and results</Link>} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {data.recent.slice(0, 4).map(g => (
                    <ScoreCard key={g.id} g={g} gameHref={gameHref(g.id)} watchHref={`${gameHref(g.id)}#video`} regulation={regulation} showDate />
                  ))}
                </div>
              </section>
            )}
            {data && data.upcoming.length > 0 && (
              <section aria-labelledby="upcoming-title">
                <SectionTitle id="upcoming-title" title="Coming up" />
                <Card>
                  <ul className="divide-y divide-slate-100">
                    {data.upcoming.map(g => <UpcomingRow key={g.id} g={g} teamId={team.id} href={gameHref(g.id)} />)}
                  </ul>
                </Card>
              </section>
            )}
            {leagueNews.length > 0 && (
              <section aria-labelledby="league-news-title">
                <SectionTitle id="league-news-title" title={`From the ${league.shortName || league.name}`} action={<a href={href(lb, '/news')} className="link">League news</a>} />
                <Card className="px-4">
                  <div className="divide-y divide-slate-100">
                    {leagueNews.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} />)}
                  </div>
                </Card>
              </section>
            )}
            {!featured && !data?.recent.length && !data?.upcoming.length && !leagueNews.length && (
              <Empty title="More to come">News, results and the schedule of the {team.name} appear here as the season goes.</Empty>
            )}
          </div>

          <aside className="min-w-0 space-y-6">
            {nextHome ? <GameDayCard site={site} team={team} g={nextHome} venue={venue} today={today} /> : <TicketsCard team={team} />}
            {division && (
              <Card>
                <CardHeader title={sd && sd.byDivision.length > 1 ? division.name : 'Standings'} action={<Link href={href(site, '/standings')} className="link text-sm">Standings</Link>} />
                <StandingsTable site={{ base: lb }} rows={division.rows} variant="compact" highlight={team.id} caption={`${division.name} standings`} short />
              </Card>
            )}
            {data && <LeadersCard data={data} playerHref={playerHref} />}
          </aside>
        </div>
      </Page>
    </>
  );
}

function NextGame({ site, team, g, today, tz, ics }: { site: Site; team: TeamRow; g: ScheduleGame; today: string; tz: string; ics: string }) {
  const home = g.homeTeamId === team.id;
  const opp = home ? g.away : g.home;
  const at = zonedToUtc(g.date, g.time, tz).getTime();
  const when = `${formatDay(g.date, 'long')}${g.time ? ` at ${formatTime(g.time)}` : ''}`;
  return (
    <div>
      <p className="text-sm font-semibold uppercase tracking-[0.14em] opacity-80">{g.date === today ? 'Game day' : 'Next game'}</p>
      <div className="mt-3 flex items-center gap-3 sm:gap-4">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-white shadow-lg sm:size-16"><TeamLogo team={team} size={44} /></span>
        <span className="font-display text-xl font-bold uppercase opacity-75">{home ? 'vs' : '@'}</span>
        <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-white shadow-lg sm:size-16"><TeamLogo team={opp} size={44} /></span>
      </div>
      <h1 className="mt-4 font-display text-3xl font-extrabold uppercase leading-none tracking-tight sm:text-4xl">
        {home ? 'vs' : 'at'} {opp.city} {opp.name}
      </h1>
      <p className="mt-2 opacity-85">{when}{g.venueName ? ` · ${g.venueName}` : ''}</p>
      {g.time && at > Date.now() && (
        <div className="mt-5">
          <Countdown at={at} label={`Time to the game, ${when}`} />
        </div>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Link href={href(site, `/games/${g.id}`)} className={heroButton}>Game preview</Link>
        {home && <BuyTickets team={team} />}
        <a href={ics} className={heroButton}><CalendarPlus className="size-4" aria-hidden /> Add to calendar</a>
      </div>
    </div>
  );
}

function GameDayCard({ site, team, g, venue, today }: { site: Site; team: TeamRow; g: ScheduleGame; venue: VenueRow | null; today: string }) {
  const arena = g.venueName || venue?.name || null;
  const address = venue && (!g.venueName || g.venueName === venue.name) ? [venue.address, venue.city].filter(Boolean).join(', ') : '';
  return (
    <section aria-labelledby="gameday-title" className="card overflow-hidden">
      <div className="bg-accent px-5 py-3 text-accent-contrast">
        <h2 id="gameday-title" className="flex items-center gap-2 font-display text-lg font-bold uppercase tracking-wide">
          <Ticket className="size-4" aria-hidden /> {g.date === today ? 'Game day' : 'Next home game'}
        </h2>
      </div>
      <div className="space-y-4 p-5">
        <Link href={href(site, `/games/${g.id}`)} className="group flex items-center gap-3">
          <TeamLogo team={g.away} size={36} />
          <span className="min-w-0">
            <span className="block font-semibold text-slate-900 group-hover:underline">vs {g.away.city} {g.away.name}</span>
            <span className="block text-sm text-slate-600">{formatDay(g.date, 'long')} · {formatTime(g.time)}</span>
          </span>
        </Link>
        {arena && (
          <p className="flex items-start gap-2 text-sm text-slate-700">
            <MapPin className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
            <span>
              <span className="font-medium text-slate-900">{arena}</span>
              {address && <span className="block text-slate-500">{address}</span>}
            </span>
          </p>
        )}
        {team.ticketsInfo && <p className="whitespace-pre-line text-sm text-slate-700">{team.ticketsInfo}</p>}
        <div className="flex flex-wrap gap-2">
          <BuyTickets team={team} />
          {arena && (
            <a href={mapUrl(arena, address)} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'sm')}>
              Directions
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
