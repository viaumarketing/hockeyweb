import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { and, asc, eq } from 'drizzle-orm';
import {
  Ban, CalendarClock, ClipboardEdit, ExternalLink, History, MapPin, PlayCircle, RotateCcw, Trash2, Trophy, Whistle,
} from 'lucide-react';
import { db } from '@/db';
import { teams, venues } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { BoxScore } from '@/components/office/BoxScore';
import { GameForm } from '@/components/office/GameForm';
import { DisciplineCard, RecapCard, ResultCard } from '@/components/office/GameOfficeCards';
import { GameStatus } from '@/components/office/GameList';
import { SpiideoGameNote } from '@/components/office/spiideo/SpiideoGameNote';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { overlayAddress } from '@/components/video/score-bar/data';
import { ScoreBarBox } from '@/components/video/score-bar/ScoreBarBox';
import { canScoreGame } from '@/lib/auth/permissions';
import { formatDay, formatTime, relativeTime } from '@/lib/dates';
import { gameDetail, leagueTeams } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { office, toId } from '@/lib/office/context';
import { ROLE_LABEL, type OfficialRole } from '@/lib/office/crews';
import { recentChanges } from '@/lib/office/dashboard';
import { eventCount, isTeamInGame, leagueGame } from '@/lib/office/games';
import { crewsFor } from '@/lib/office/officials';
import { hhmm } from '@/lib/office/parse';
import { mapLink } from '@/lib/office/venues';
import { leagueCameras } from '@/lib/video/state';
import { changeGameStatus, removeGame, saveGame } from '../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/games/[id]'>) {
  return { title: `Game ${(await params).id}` };
}

const TYPE_LABEL: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

export default async function GamePage({ params }: PageProps<'/office/[league]/games/[id]'>) {
  const { league: slug, id } = await params;
  const o = await office(slug);
  const g = await leagueGame(o.league.id, toId(id));
  if (!g) notFound();
  const mineOnly = !o.isAdmin && !o.isScorekeeper && !o.isEditor;
  if (mineOnly && !isTeamInGame(g, o.teamIds)) forbidden();

  const played = g.status === 'final' || g.status === 'live';
  const [tm, events, crew, venue, detail, changes, seasons, teamRows, venueRows, cameraRows] = await Promise.all([
    leagueTeams(o.league.id),
    eventCount(g.id),
    o.isScorekeeper ? crewsFor([g.id]) : Promise.resolve([]),
    g.venueId ? db.select().from(venues).where(and(eq(venues.id, g.venueId), eq(venues.leagueId, o.league.id))).limit(1).then(r => r[0] ?? null) : Promise.resolve(null),
    played ? gameDetail(o.league, g.id) : Promise.resolve(null),
    o.isAdmin ? recentChanges(o.league.id, 6, { gameId: g.id }) : Promise.resolve([]),
    o.isAdmin ? listSeasons(o.league.id) : Promise.resolve([]),
    o.isAdmin ? db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams)
      .where(eq(teams.leagueId, o.league.id)).orderBy(asc(teams.city), asc(teams.name)) : Promise.resolve([]),
    o.isAdmin ? db.select({ id: venues.id, name: venues.name, city: venues.city }).from(venues)
      .where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)) : Promise.resolve([]),
    o.isAdmin ? leagueCameras(o.league.id) : Promise.resolve([]),
  ]);
  const home = tm.get(g.homeTeamId);
  const away = tm.get(g.awayTeamId);
  const b = o.base;
  const canScore = canScoreGame(o.viewer, g);
  const title = `${away?.abbr ?? 'Visitors'} at ${home?.abbr ?? 'Home'}`;
  const where = venue ? venue.name : g.venueName;
  const lockSeries = g.seriesId ? 'This game belongs to a playoff series: its teams, type and season come from the series. Change them on the Playoffs page.' : null;
  const lockTeams = !lockSeries && (played || events > 0) ? 'The teams can’t change once the game has a scoresheet. Reopen it in the scoring console to correct it.' : null;
  const canDelete = o.isAdmin && !played && events === 0;

  const consoleButton = canScore && g.status !== 'cancelled' && g.status !== 'postponed' ? (
    <ButtonLink
      href={`/score/${g.id}`}
      variant={g.status === 'live' ? 'accent' : g.status === 'final' ? 'secondary' : 'primary'}
      icon={g.status === 'final' ? <ClipboardEdit className="size-4" aria-hidden /> : <PlayCircle className="size-4" aria-hidden />}
    >
      {g.status === 'final' ? 'Reopen in console' : g.status === 'live' ? 'Open the console' : 'Score this game'}
    </ButtonLink>
  ) : null;

  return (
    <>
      <PageHeader
        eyebrow={[TYPE_LABEL[g.gameType] ?? g.gameType, g.gameNumber ? `Game ${g.gameNumber}` : null].filter(Boolean).join(' · ')}
        title={title}
        crumbs={[{ href: `${b}/games?season=${g.seasonId}`, label: 'Games' }, { label: title }]}
        actions={consoleButton}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardBody className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <GameStatus g={g} regulation={o.league.rules.periods.count} />
                <p className="flex items-center gap-1.5 text-sm text-slate-600">
                  <CalendarClock className="size-4 text-slate-400" aria-hidden />
                  {formatDay(g.date, 'long')} · {formatTime(g.time)}
                </p>
              </div>
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 sm:gap-6">
                {[away, home].map((t, i) => (
                  <div key={i} className={i === 0 ? 'flex min-w-0 flex-col items-center gap-2 text-center' : 'order-3 flex min-w-0 flex-col items-center gap-2 text-center'}>
                    {t && <TeamLogo team={t} size={56} />}
                    <span className="min-w-0 truncate font-display text-lg font-bold uppercase leading-tight sm:text-xl">
                      <span className="sm:hidden">{t?.abbr}</span>
                      <span className="hidden sm:inline">{t ? `${t.city} ${t.name}` : 'Unknown team'}</span>
                    </span>
                    <span className="text-xs font-medium uppercase tracking-wide text-slate-500">{i === 0 ? 'Visitors' : 'Home'}</span>
                  </div>
                ))}
                <div className="order-2 text-center">
                  {played
                    ? <span className="score font-display text-4xl font-extrabold tabular-nums sm:text-5xl">{g.awayScore}<span className="px-2 text-slate-300">–</span>{g.homeScore}</span>
                    : <span className="font-display text-2xl font-bold text-slate-300">vs</span>}
                </div>
              </div>
              <dl className="grid gap-3 border-t border-slate-100 pt-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="eyebrow">Venue</dt>
                  <dd className="mt-0.5 flex flex-wrap items-center gap-x-2">
                    {where ?? <span className="text-slate-500">Not set</span>}
                    {where && (
                      <a href={mapLink(venue ?? { name: where })} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
                        <MapPin className="size-3.5" aria-hidden /> Map
                      </a>
                    )}
                  </dd>
                </div>
                {g.streamUrl && (
                  <div>
                    <dt className="eyebrow">Stream</dt>
                    <dd className="mt-0.5">
                      <a href={g.streamUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                        {hostOf(g.streamUrl)} <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    </dd>
                  </div>
                )}
                {/* streamed by a Spiideo camera: a line saying so, with its setup (src/components/office/spiideo) */}
                <SpiideoGameNote league={o.league} game={g} viewer={o.viewer} />
                {g.notes && (
                  <div className="sm:col-span-2">
                    <dt className="eyebrow">Notes</dt>
                    <dd className="mt-0.5 whitespace-pre-line text-slate-700">{g.notes}</dd>
                  </div>
                )}
                {g.seriesId && (
                  <div className="sm:col-span-2">
                    <dt className="eyebrow">Series</dt>
                    <dd className="mt-0.5">
                      {o.isAdmin
                        ? <Link href={`${b}/playoffs?season=${g.seasonId}#series-${g.seriesId}`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline"><Trophy className="size-3.5" aria-hidden /> See the series</Link>
                        : 'Part of a playoff series'}
                      {g.autoCancelled && <span className="ml-2 text-slate-500">The series ended before this game was needed.</span>}
                    </dd>
                  </div>
                )}
              </dl>
            </CardBody>
          </Card>

          {detail && (
            <Card>
              <CardHeader
                title={g.status === 'live' ? 'Box score so far' : 'Box score'}
                subtitle={g.status === 'final' ? (g.officialAt ? 'Signed by the referee.' : 'Not signed yet.') : undefined}
                action={canScore ? <ButtonLink href={`/score/${g.id}`} variant="secondary" size="sm" icon={<ClipboardEdit className="size-4" aria-hidden />}>{g.status === 'final' ? 'Reopen in console' : 'Console'}</ButtonLink> : undefined}
              />
              <CardBody><BoxScore d={detail} /></CardBody>
            </Card>
          )}

          {o.isAdmin && (
            <Card>
              <CardHeader title="Details" subtitle={played ? 'The result is kept in the scoring console; the details below can still change.' : undefined} />
              <CardBody>
                <GameForm
                  action={saveGame.bind(null, slug, g.id)}
                  values={{
                    seasonId: g.seasonId, gameType: g.gameType, gameNumber: g.gameNumber, date: g.date, time: hhmm(g.time),
                    homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, venueId: g.venueName ? null : g.venueId, venueName: g.venueName,
                    notes: g.notes, streamUrl: g.streamUrl, cameraId: g.cameraId, freeVideo: g.freeVideo,
                  }}
                  seasons={seasons}
                  teams={teamRows}
                  venues={venueRows}
                  cameras={cameraRows.map(c => ({ id: c.id, name: c.name }))}
                  lockTeams={lockTeams}
                  lockSeries={lockSeries}
                  submitLabel="Save game"
                />
              </CardBody>
            </Card>
          )}

          {o.isAdmin && <DisciplineCard o={o} g={g} teams={tm} />}
        </div>

        <aside className="space-y-6">
          {o.isAdmin && <ResultCard o={o} g={g} home={home} away={away} events={events} />}
          {o.isAdmin && <RecapCard o={o} g={g} />}
          {o.isAdmin && (
            <Card>
              <CardHeader title="Game status" />
              <CardBody className="space-y-3">
                {played ? (
                  <p className="text-sm text-slate-600">This game has been played. To correct the score or the scoresheet, reopen it in the scoring console.</p>
                ) : (
                  <>
                    {g.status === 'postponed' && <Notice tone="warning">Postponed. Change its date in the details when it’s rescheduled, then put it back on the schedule.</Notice>}
                    {g.status === 'cancelled' && <Notice>{g.autoCancelled ? 'The playoff series ended before this game was needed.' : 'Cancelled. It doesn’t count in the standings.'}</Notice>}
                    <div className="flex flex-wrap gap-2">
                      {g.status === 'scheduled' && (
                        <form action={changeGameStatus.bind(null, slug, g.id, 'postpone')}>
                          <SubmitButton variant="secondary" size="sm" icon={<CalendarClock className="size-4" aria-hidden />} confirm="Postpone this game? Its date stays until you change it.">Postpone</SubmitButton>
                        </form>
                      )}
                      {g.status !== 'scheduled' && !g.autoCancelled && (
                        <form action={changeGameStatus.bind(null, slug, g.id, 'restore')}>
                          <SubmitButton variant="secondary" size="sm" icon={<RotateCcw className="size-4" aria-hidden />}>Back on the schedule</SubmitButton>
                        </form>
                      )}
                      {g.status !== 'cancelled' && (
                        <form action={changeGameStatus.bind(null, slug, g.id, 'cancel')}>
                          <SubmitButton variant="secondary" size="sm" icon={<Ban className="size-4" aria-hidden />} confirm="Cancel this game? It stays on the schedule, marked cancelled.">Cancel game</SubmitButton>
                        </form>
                      )}
                    </div>
                  </>
                )}
                {canDelete ? (
                  <form action={removeGame.bind(null, slug, g.id)} className="border-t border-slate-100 pt-3">
                    <SubmitButton variant="ghost" size="sm" className="text-red-700 hover:bg-red-50" icon={<Trash2 className="size-4" aria-hidden />} confirm={`Delete ${title} on ${formatDay(g.date, 'medium')}? This can’t be undone.`}>
                      Delete game
                    </SubmitButton>
                  </form>
                ) : !played && events > 0 ? (
                  <p className="border-t border-slate-100 pt-3 text-xs text-slate-500">It has a scoresheet, so it can’t be deleted. Cancel it instead.</p>
                ) : null}
              </CardBody>
            </Card>
          )}

          {o.isScorekeeper && (
            <Card>
              <CardHeader
                title="Officials"
                action={o.isAdmin
                  ? <ButtonLink href={`${b}/officials/games/${g.id}`} variant="ghost" size="xs" icon={<Whistle className="size-3.5" aria-hidden />}>{crew.length ? 'Crew & pay' : 'Assign'}</ButtonLink>
                  : <ButtonLink href={`${b}/officials/assign?from=${g.date}#game-${g.id}`} variant="ghost" size="xs" icon={<Whistle className="size-3.5" aria-hidden />}>Assign</ButtonLink>}
              />
              <CardBody>
                {crew.length ? (
                  <ul className="space-y-1.5 text-sm">
                    {crew.map(c => (
                      <li key={`${c.role}:${c.slot}`} className="flex items-center justify-between gap-2">
                        <Link href={`${b}/officials/${c.officialId}`} className="font-medium hover:underline">{c.firstName} {c.lastName}{c.number ? ` #${c.number}` : ''}</Link>
                        <span className="text-xs text-slate-500">{ROLE_LABEL[c.role as OfficialRole] ?? c.role}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-slate-500">No officials assigned.</p>}
              </CardBody>
            </Card>
          )}

          {/* the overlay for the stream (src/components/video/score-bar) */}
          {(g.status === 'scheduled' || g.status === 'live') && (
            <ScoreBarBox address={overlayAddress(slug, g.id)} subtitle="This game’s score, clock and power plays, live over your video." />
          )}

          {o.isAdmin && changes.length > 0 && (
            <Card>
              <CardHeader title="Changes" />
              <CardBody>
                <ol className="space-y-2.5 text-sm">
                  {changes.map((c, i) => (
                    <li key={c.txId ?? i} className="flex gap-2.5">
                      <History className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                      <span className="min-w-0">
                        <span className="font-medium text-slate-800">{c.who}</span> <span className="text-slate-600">{c.what}</span>
                        <span className="block text-xs text-slate-500">{relativeTime(c.at)}{c.via ? ` · ${c.via}` : ''}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </CardBody>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
