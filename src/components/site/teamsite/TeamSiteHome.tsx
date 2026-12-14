// A team's own website, home page: the live or next game at centre ice with a countdown, the season
// so far, the team's news and results, the game-day card with tickets, and news from the league.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CalendarPlus, MapPin, Ticket } from 'lucide-react';
import { FollowButton } from '@/components/account/FollowButton';
import { IceMatchup } from '@/components/hockey/IceMatchup';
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
import { todayIn, zonedToUtc } from '@/lib/dates';
import { standingsFor, type ScheduleGame, type TeamRow } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { streakText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { getCurrentSeason, href, type Site } from '@/lib/leagues';
import { dayText, ordinalText, timeText } from '@/lib/site/i18n';
import { mapUrl } from '@/lib/site/links';
import { newsList } from '@/lib/site/news';
import { leagueBase, siteTeam, teamVenue, type VenueRow } from '@/lib/site/teamsite';
import { teamPageData } from '@/lib/site/teams';
import { Countdown } from './Countdown';

const heroButton = 'inline-flex h-10 items-center gap-1.5 rounded border border-white/25 px-4 text-sm font-semibold hover:bg-white/10';

export async function TeamSiteHome({ site }: { site: Site }) {
  const { league } = site;
  const [team, t] = await Promise.all([siteTeam(site), siteT(league)]);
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
  const rec = (id: number) => {
    const r = sd?.rows.find(x => x.team.id === id);
    return r && r.gp > 0 ? `${r.w}-${r.l}-${r.otl + r.sol}${r.t ? `-${r.t}` : ''}` : null;
  };

  return (
    <>
      {live && <LiveRefresh topics={[`team:${team.id}`, `game:${live.id}`]} fallbackSec={45} />}
      <h1 className="sr-only">{team.city} {team.name}</h1>
      {(live ?? next) ? (
        <FeaturedGame site={site} team={team} g={(live ?? next)!} today={today} tz={league.timezone} ics={ics} regulation={regulation} rec={rec} t={t} />
      ) : (
        <section className="relative overflow-hidden bg-brand text-brand-contrast">
          <div aria-hidden className="pointer-events-none absolute top-1/2 -right-16 hidden -translate-y-1/2 opacity-[0.12] md:block"><TeamLogo team={team} size={420} /></div>
          <div className="relative mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:py-14">
            <p className="text-base font-medium opacity-85">{season?.name ?? t('Welcome')}</p>
            <p className="mt-1 font-display text-5xl leading-[0.9] font-extrabold uppercase sm:text-6xl">{team.city} {team.name}</p>
            <p className="mt-4 max-w-xl opacity-85">
              {data?.recent.length ? t('No more games on the schedule for now. Catch up on the latest results below.')
                : season ? t('The {season} schedule appears here once the league publishes it.', { season: season.name }) : t('The season schedule appears here once the league publishes it.')}
            </p>
          </div>
        </section>
      )}
      <section aria-label={season ? t('{season} season', { season: season.name }) : t('This season')} className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 md:flex-row md:items-center md:justify-between">
          {p && p.row.gp > 0 ? (
            <dl className="flex flex-wrap items-end gap-x-8 gap-y-2">
              <div>
                <dt className="text-xs font-semibold text-slate-500">{season ? t('{season} record', { season: season.name }) : t('Record')}</dt>
                <dd className="score text-3xl text-slate-900">{p.row.w}-{p.row.l}-{p.row.otl + p.row.sol}{p.row.t ? `-${p.row.t}` : ''}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-slate-500">{t('Points')}</dt>
                <dd className="score text-3xl text-slate-900">{p.row.pts}</dd>
              </div>
              {p.divRank ? (
                <div>
                  <dt className="text-xs font-semibold text-slate-500">{p.divName ? t('In {group}|place', { group: p.divName }) : t('Place|rank')}</dt>
                  <dd className="score text-3xl text-slate-900">{ordinalText(t, p.divRank)}</dd>
                </div>
              ) : null}
              {p.row.streak && (
                <div>
                  <dt className="text-xs font-semibold text-slate-500">{t('Streak')}</dt>
                  <dd className="score text-3xl text-slate-900">{streakText(t, p.row.streak)}</dd>
                </div>
              )}
              {p.clinched && <dd className="rounded-sm bg-accent px-2 py-0.5 text-xs font-bold text-accent-contrast">{t(p.clinched.title)}</dd>}
            </dl>
          ) : (
            <p className="text-sm text-slate-600">{t('No games played yet this season.')}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Link href={href(site, '/schedule')} className={buttonClass('secondary', 'sm')}>{t('Full schedule')}</Link>
            <FollowButton site={site} teamId={team.id} />
          </div>
        </div>
      </section>

      <Page>
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="min-w-0 space-y-8 lg:col-span-2">
            {featured && (
              <section aria-labelledby="news-title">
                <SectionTitle id="news-title" title={t('Latest news')} action={<Link href={href(site, '/news')} className="link">{t('More news')}</Link>} />
                <div className="space-y-4">
                  <NewsFeature item={featured} href={href(site, `/news/${featured.slug}`)} t={t} />
                  {moreNews.length > 0 && (
                    <Card className="px-4">
                      <div className="divide-y divide-slate-100">
                        {moreNews.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} t={t} />)}
                      </div>
                    </Card>
                  )}
                </div>
              </section>
            )}
            {data && data.recent.length > 0 && (
              <section aria-labelledby="results-title">
                <SectionTitle id="results-title" title={t('Recent results')} action={<Link href={href(site, '/schedule')} className="link">{t('Schedule and results')}</Link>} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {data.recent.slice(0, 4).map(g => (
                    <ScoreCard key={g.id} g={g} gameHref={gameHref(g.id)} watchHref={`${gameHref(g.id)}#video`} regulation={regulation} showDate t={t} />
                  ))}
                </div>
              </section>
            )}
            {data && data.upcoming.length > 0 && (
              <section aria-labelledby="upcoming-title">
                <SectionTitle id="upcoming-title" title={t('Coming up')} />
                <Card>
                  <ul className="divide-y divide-slate-100">
                    {data.upcoming.map(g => <UpcomingRow key={g.id} g={g} teamId={team.id} href={gameHref(g.id)} t={t} />)}
                  </ul>
                </Card>
              </section>
            )}
            {leagueNews.length > 0 && (
              <section aria-labelledby="league-news-title">
                <SectionTitle id="league-news-title" title={t('From the {league}', { league: league.shortName || league.name })} action={<a href={href(lb, '/news')} className="link">{t('League news')}</a>} />
                <Card className="px-4">
                  <div className="divide-y divide-slate-100">
                    {leagueNews.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} t={t} />)}
                  </div>
                </Card>
              </section>
            )}
            {!featured && !data?.recent.length && !data?.upcoming.length && !leagueNews.length && (
              <Empty title={t('More to come')}>{t('News, results and the schedule of the {team} appear here as the season goes.', { team: team.name })}</Empty>
            )}
          </div>

          <aside className="min-w-0 space-y-6">
            {nextHome ? <GameDayCard site={site} team={team} g={nextHome} venue={venue} today={today} t={t} /> : <TicketsCard team={team} t={t} />}
            {division && (
              <Card>
                <CardHeader title={sd && sd.byDivision.length > 1 ? division.name : t('Standings')} action={<Link href={href(site, '/standings')} className="link text-sm">{t('Standings')}</Link>} />
                <StandingsTable site={{ base: lb }} rows={division.rows} variant="compact" highlight={team.id} caption={t('{group} standings', { group: division.name })} short t={t} />
              </Card>
            )}
            {data && <LeadersCard data={data} playerHref={playerHref} stats={site.league.rules.playerStats} t={t} />}
          </aside>
        </div>
      </Page>
    </>
  );
}

/** The live or next game at centre ice, with when and where, a countdown, and tickets for a home game. */
function FeaturedGame({ site, team, g, today, tz, ics, regulation, rec, t }: {
  site: Site; team: TeamRow; g: ScheduleGame; today: string; tz: string; ics: string; regulation: number; rec: (teamId: number) => string | null; t: Translator;
}) {
  const home = g.homeTeamId === team.id;
  const at = zonedToUtc(g.date, g.time, tz).getTime();
  const day = dayText(t, g.date, 'long');
  const when = g.time ? t('{day}, {time}', { day, time: timeText(t, g.time) }) : day;
  const live = g.status === 'live';
  const label = live ? t('Live now') : g.date === today ? t('Game day') : t('Next game');
  return (
    <section aria-labelledby="featured-game" className="relative overflow-hidden bg-brand-deep text-brand-contrast">
      <h2 id="featured-game" className="sr-only">{t('{label}: {away} at {home}', { label, away: `${g.away.city} ${g.away.name}`, home: `${g.home.city} ${g.home.name}` })}</h2>
      <IceMatchup
        away={g.away} home={g.home} awayRec={rec(g.awayTeamId)} homeRec={rec(g.homeTeamId)}
        status={g.status} awayScore={g.awayScore} homeScore={g.homeScore} finalType={g.finalType}
        time={g.time ? g.time.slice(0, 5) : null} regulation={regulation}
        clock={{
          status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
          clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
        }}
      />
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <span className="font-display text-lg font-extrabold uppercase">{label}</span>
            <span className="opacity-85">{when}</span>
            {g.venueName && <span className="flex items-center gap-1.5 opacity-85"><MapPin className="size-4" aria-hidden />{g.venueName}</span>}
            {!live && g.time && at > Date.now() && <Countdown at={at} label={t('Time to the game, {when}', { when })} />}
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={href(site, `/games/${g.id}`)} className="inline-flex h-10 items-center rounded bg-accent px-4 text-sm font-bold text-accent-contrast hover:brightness-110">
              {live ? t('Game centre') : t('Game preview')}
            </Link>
            {home && !live && <BuyTickets team={team} t={t} />}
            {!live && <a href={ics} className={heroButton}><CalendarPlus className="size-4" aria-hidden /> {t('Add to calendar')}</a>}
          </div>
        </div>
      </div>
    </section>
  );
}

function GameDayCard({ site, team, g, venue, today, t }: { site: Site; team: TeamRow; g: ScheduleGame; venue: VenueRow | null; today: string; t: Translator }) {
  const arena = g.venueName || venue?.name || null;
  const address = venue && (!g.venueName || g.venueName === venue.name) ? [venue.address, venue.city].filter(Boolean).join(', ') : '';
  return (
    <section aria-labelledby="gameday-title" className="card overflow-hidden">
      <div className="bg-accent px-5 py-3 text-accent-contrast">
        <h2 id="gameday-title" className="flex items-center gap-2 font-display text-lg font-bold uppercase tracking-wide">
          <Ticket className="size-4" aria-hidden /> {g.date === today ? t('Game day') : t('Next home game')}
        </h2>
      </div>
      <div className="space-y-4 p-5">
        <Link href={href(site, `/games/${g.id}`)} className="group flex items-center gap-3">
          <TeamLogo team={g.away} size={36} />
          <span className="min-w-0">
            <span className="block font-semibold text-slate-900 group-hover:underline">{t('vs {team}', { team: `${g.away.city} ${g.away.name}` })}</span>
            <span className="block text-sm text-slate-600">{dayText(t, g.date, 'long')} · {timeText(t, g.time)}</span>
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
          <BuyTickets team={team} t={t} />
          {arena && (
            <a href={mapUrl(arena, address)} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'sm')}>
              {t('Directions')}
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
