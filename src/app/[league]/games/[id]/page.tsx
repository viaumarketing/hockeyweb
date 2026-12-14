// The game centre: the scoreboard and the video, then the box score of a game being played or
// played (scoring, penalties, goalies, lineups, stars), or the preview of one still to come.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ImageDown, MapPin, Newspaper, Printer, Whistle } from 'lucide-react';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { GoalieTable, Lineup, PenaltySummary, PeriodTable, ScoringSummary, TeamCompare, ThreeStars } from '@/components/site/game/BoxScore';
import { GameSuspensionsCard } from '@/components/site/Discipline';
import { OfficialMark, PulledGoalies } from '@/components/site/game/GameExtras';
import { GameHeader } from '@/components/site/game/GameHeader';
import { MilestoneList } from '@/components/site/Milestones';
import { GameTickets, PlayersToWatch, SeasonSeries, TaleOfTheTape } from '@/components/site/game/Preview';
import { Page } from '@/components/site/Section';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { GameVideo } from '@/components/video/GameVideo';
import { todayIn } from '@/lib/dates';
import type { Translator } from '@/lib/i18n';
import { siteDay, siteTime } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { gameDetail, getGame, headToHead, leagueTeams, standingsFor, type GameRow, type TeamLite } from '@/lib/hockey/queries';
import { href } from '@/lib/leagues';
import { gameDiscipline, penaltySuspension } from '@/lib/site/discipline';
import { gameCrew, gameVenue, matchup } from '@/lib/site/game';
import { gameOfficial, pulledGoalies } from '@/lib/site/game-extras';
import { gameMilestones } from '@/lib/site/milestones';
import { mapUrl } from '@/lib/site/links';
import { recapFor } from '@/lib/site/news';
import { shareAlt, WIDE } from '@/lib/site/share-image';
import { intParam, siteOr404 } from '@/lib/site/params';
import { PhotoStrip } from '@/components/site/photos/PhotoStrip';
import { albumOfTeam, gameAlbum } from '@/lib/site/photos';
import { FanVote } from '@/components/site/FanVote';
import { ShotMap } from '@/components/site/ShotMap';
import { gameShotMap } from '@/lib/site/shot-map';

const finalText = (g: Pick<GameRow, 'finalType'>, t: Translator) => t(g.finalType === 'OT' ? 'Final/OT' : g.finalType === 'SO' ? 'Final/SO' : 'Final');

function gameLabel(g: GameRow, t: Translator): string | null {
  if (g.gameType === 'playoff') {
    const n = g.gameNumber ? String(g.gameNumber).replace(/\D/g, '') : '';
    return n ? t('Playoffs · Game {n}', { n }) : t('Playoffs');
  }
  return g.gameType === 'exhibition' ? t('Exhibition') : null;
}

export async function generateMetadata({ params }: PageProps<'/[league]/games/[id]'>): Promise<Metadata> {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const g = await getGame(intParam(id, 0));
  if (!g || g.leagueId !== site.league.id) return {};
  const d = await gameDetail(site.league, g.id);
  if (!d) return {};
  const t = await siteT(site.league);
  const l = t.locale;
  const A = `${d.away.city} ${d.away.name}`;
  const H = `${d.home.city} ${d.home.name}`;
  const when = siteDay(l, g.date, 'medium');
  const played = g.status === 'final' || g.status === 'live';
  const title = played
    ? `${d.away.abbr} ${g.awayScore}, ${d.home.abbr} ${g.homeScore} (${g.status === 'live' ? t('Live') : finalText(g, t)}) · ${when}`
    : `${d.away.abbr} @ ${d.home.abbr} · ${when}`;
  const score = { away: A, awayScore: g.awayScore, home: H, homeScore: g.homeScore };
  const day = siteDay(l, g.date, 'long');
  const at = g.time && g.status === 'scheduled' ? t('{date} at {time}', { date: day, time: siteTime(l, g.time) }) : day;
  const description = g.status === 'final'
    ? t('{final}: {away} {awayScore}, {home} {homeScore} on {date}. Box score, scoring summary, penalties and player stats.', { ...score, final: finalText(g, t), date: day })
    : g.status === 'live'
      ? t('Live: {away} {awayScore}, {home} {homeScore}. Follow every goal and penalty as it happens.', score)
      : g.venueName
        ? t('{away} at {home}, {when}, {venue}. Game preview, season series and players to watch.', { away: A, home: H, when: at, venue: g.venueName })
        : t('{away} at {home}, {when}. Game preview, season series and players to watch.', { away: A, home: H, when: at });
  const image = { url: `/api/og/game/${g.id}?v=${g.version}`, width: WIDE.width, height: WIDE.height, alt: shareAlt(g, site.league, d.away, d.home, t) };
  return {
    title, description,
    openGraph: { title, description, images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  };
}

const roleName = (r: string, t: Translator) => {
  const k = r.toLowerCase();
  if (k.startsWith('ref')) return t('Referee');
  if (k.startsWith('lines')) return t('Linesperson');
  return r.charAt(0).toUpperCase() + r.slice(1);
};

export default async function GamePage({ params }: PageProps<'/[league]/games/[id]'>) {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const gid = intParam(id, 0);
  if (!gid) notFound();
  const d = await gameDetail(league, gid);
  if (!d) notFound();
  const g = d.game;
  const played = g.status === 'live' || g.status === 'final';
  const [sd, venue, crew, recap, preview, series, discipline, teamMap, official, milestones] = await Promise.all([
    standingsFor(league, g.seasonId),
    gameVenue(g),
    played ? gameCrew(g.id) : Promise.resolve([]),
    g.status === 'final' ? recapFor(league.id, g.id) : Promise.resolve(null),
    played ? Promise.resolve(null) : matchup(league, g),
    played ? headToHead(league, g.seasonId, g.homeTeamId, g.awayTeamId) : Promise.resolve(null),
    gameDiscipline(league.id, g.id),
    leagueTeams(league.id),
    gameOfficial(g),
    played ? gameMilestones(league, d) : Promise.resolve([]),
  ]);
  // the game's photo album (on a team's site, when the game is the team's)
  const photoAlbum = await gameAlbum(league.id, g.id).then(a => (a && (!site.teamId || albumOfTeam(a.album, site.teamId)) ? a : null));
  // where the shots came from, when the league records them (settings.shotMap)
  const shots = played ? await gameShotMap(league, d) : null;
  const sitting = (tid: number) => discipline.serving.filter(x => x.teamId === tid);
  const record = (t: TeamLite) => {
    if (g.gameType !== 'regular') return null;
    const r = sd.rows.find(x => x.team.id === t.id);
    return r && r.gp > 0 ? `${r.w}-${r.l}-${r.otl + r.sol}${r.t ? `-${r.t}` : ''}` : null;
  };
  const playerHref = (pid: number) => href(site, `/players/${pid}`);
  const gameHref = (x: number) => href(site, `/games/${x}`);
  const teamHref = (slug: string) => href(site, `/teams/${slug}`);
  const today = todayIn(league.timezone);
  const h2h = preview?.series ?? series;
  const watchLive = g.status === 'live' || (g.status === 'scheduled' && g.date === today);

  return (
    <>
      {watchLive && <LiveRefresh topics={[`game:${g.id}`]} fallbackSec={g.status === 'live' ? 30 : 120} />}
      <GameHeader
        g={g}
        home={d.home}
        away={d.away}
        homeRecord={record(d.home)}
        awayRecord={record(d.away)}
        teamHref={teamHref}
        regulation={d.regulation}
        label={gameLabel(g, t)}
        venue={venue}
      />
      <Page>
        {(g.status === 'postponed' || g.status === 'cancelled' || g.notes) && (
          <Notice tone={g.status === 'cancelled' ? 'danger' : g.status === 'postponed' ? 'warning' : 'info'} className="mb-6" title={g.status === 'postponed' ? t('This game is postponed') : g.status === 'cancelled' ? t('This game is cancelled') : undefined}>
            {g.notes || (g.status === 'postponed' ? t('A new date will be posted on the schedule.') : null)}
          </Notice>
        )}
        {official && <div className="mb-4"><OfficialMark o={official} tz={league.timezone} /></div>}
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="min-w-0 space-y-6 lg:col-span-2">
            <section id="video" aria-label={t('Video')} className="scroll-mt-24 empty:hidden">
              <GameVideo site={site} gameId={g.id} />
            </section>
            {played ? (
              <>
                <ScoringSummary d={d} playerHref={playerHref} />
                <PenaltySummary d={d} playerHref={playerHref} susp={(eid, pid) => penaltySuspension(discipline, eid, pid)} />
                <GoalieTable d={d} playerHref={playerHref} />
                <PulledGoalies list={pulledGoalies(d)} teams={teamMap} />
                <Lineup d={d} team={d.away} playerHref={playerHref} sitting={sitting(d.away.id)} />
                <Lineup d={d} team={d.home} playerHref={playerHref} sitting={sitting(d.home.id)} />
              </>
            ) : preview ? (
              <>
                <TaleOfTheTape away={d.away} home={d.home} m={preview} />
                <PlayersToWatch away={d.away} home={d.home} m={preview} playerHref={playerHref} stats={league.rules.playerStats} />
              </>
            ) : null}
            {shots && (
              <Card>
                <CardHeader title={t('Shot map')} subtitle={t('Where each team’s shots came from')} />
                <div className="p-5"><ShotMap data={shots} id="game-shots" /></div>
              </Card>
            )}
            {photoAlbum && (
              <PhotoStrip
                id="game-photos-title"
                photos={photoAlbum.photos.slice(0, 8).map(p => ({ ...p, href: href(site, `/photos/${photoAlbum.album.slug}?photo=${p.id}`) }))}
                more={{ href: href(site, `/photos/${photoAlbum.album.slug}`), label: photoAlbum.photos.length > 8 ? t('See all {n}|photos', { n: photoAlbum.photos.length }) : t('Open the album') }}
              />
            )}
          </div>
          <aside className="min-w-0 space-y-6">
            {g.status === 'scheduled' && <GameTickets leagueId={league.id} teamId={g.homeTeamId} />}
            {recap && (
              <Link href={href(site, `/news/${recap.slug}`)} className="group card block p-5 transition-shadow hover:shadow-lift">
                <p className="eyebrow flex items-center gap-1.5 !text-accent"><Newspaper className="size-3.5" aria-hidden /> {t('Game recap')}</p>
                <p className="mt-1.5 font-display text-xl font-bold leading-tight text-slate-900 group-hover:underline">{recap.title}</p>
                {recap.summary && <p className="mt-1 line-clamp-3 text-sm text-slate-600">{recap.summary}</p>}
              </Link>
            )}
            {milestones.length > 0 && (
              <Card>
                <CardHeader title={t('Milestones')} />
                <MilestoneList items={milestones} playerHref={playerHref} gameHref={gameHref} />
              </Card>
            )}
            {played && <PeriodTable d={d} />}
            {played && <TeamCompare d={d} />}
            {g.status === 'final' && <ThreeStars d={d} playerHref={playerHref} />}
            <FanVote site={site} d={d} playerHref={playerHref} />
            <GameSuspensionsCard d={discipline} teams={teamMap} final={g.status === 'final'} playerHref={playerHref} suspensionsHref={href(site, '/suspensions')} />
            {h2h && <SeasonSeries g={g} series={h2h} gameHref={gameHref} />}
            {(crew.length > 0 || (played && g.officials)) && (
              <Card>
                <CardHeader title={<span className="flex items-center gap-2"><Whistle className="size-4 text-slate-400" aria-hidden />{t('Officials')}</span>} />
                {crew.length > 0 && (
                  <ul className="divide-y divide-slate-100 px-5">
                    {crew.map((c, i) => (
                      <li key={i} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                        <span className="font-medium text-slate-900">{c.name}{c.number ? <span className="text-slate-400"> #{c.number}</span> : null}</span>
                        <span className="text-slate-500">{roleName(c.role, t)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {/* as the scorekeeper wrote them: a change on the night, or the names when none was assigned */}
                {played && g.officials && <p className="px-5 pb-4 pt-1 text-sm text-slate-600">{crew.length ? t('On the night: {names}', { names: g.officials }) : g.officials}</p>}
              </Card>
            )}
            {venue && !played && (
              <Card>
                <CardHeader title={t('Where|venue')} />
                <div className="flex items-start gap-3 p-5">
                  <MapPin className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-slate-900">{venue.name}</p>
                    {venue.address && <p className="text-slate-600">{venue.address}</p>}
                    <p className="mt-1 text-slate-600">{siteDay(l, g.date, 'long')}{g.time ? ` · ${siteTime(l, g.time)}` : ''}</p>
                    <a
                      className="link mt-1 inline-block"
                      target="_blank"
                      rel="noopener noreferrer"
                      href={mapUrl(venue.name, venue.address)}
                    >
                      {t('Map and directions')}
                    </a>
                  </div>
                </div>
              </Card>
            )}
            {g.status !== 'cancelled' && (
              <Card>
                <CardHeader title={<span className="flex items-center gap-2"><ImageDown className="size-4 text-slate-400" aria-hidden />{t('Share this game')}</span>} />
                <div className="space-y-3 p-5 text-sm">
                  <p className="text-slate-600">{played ? t('The score as a picture, ready to post. It updates with the game.') : t('The matchup as a picture, ready to post. It updates with the game.')}</p>
                  <div className="flex flex-wrap gap-2">
                    {g.status === 'final' && <Link className={buttonClass('secondary', 'sm')} href={href(site, `/games/${g.id}/sheet`)}><Printer className="size-4" aria-hidden /> {t('Game sheet')}</Link>}
                    <a className={buttonClass('secondary', 'sm')} href={`/api/og/game/${g.id}?format=square&v=${g.version}`} download={`game-${g.id}-square.png`}>{t('Square (Instagram)')}</a>
                    <a className={buttonClass('secondary', 'sm')} href={`/api/og/game/${g.id}?v=${g.version}`} download={`game-${g.id}.png`}>{t('Wide (X, Facebook)')}</a>
                  </div>
                </div>
              </Card>
            )}
          </aside>
        </div>
      </Page>
    </>
  );
}
