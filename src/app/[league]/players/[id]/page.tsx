// A player's page: profile and photo, this season's numbers, career by season, a season's game log
// (?season=&type=) and its splits, and honours.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Award, Star } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AutoSelect } from '@/components/site/AutoSelect';
import { DisciplineTable, SuspensionBanner } from '@/components/site/Discipline';
import { FilterForm, qs } from '@/components/site/Filters';
import { MilestoneList } from '@/components/site/Milestones';
import { MovementCard } from '@/components/site/Movement';
import { RosterStatus, TeamCell } from '@/components/site/People';
import { Page, SectionTitle } from '@/components/site/Section';
import { Avatar } from '@/components/ui/Avatar';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PillLinks } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { ageOn, formatDay, MONTHS_LONG } from '@/lib/dates';
import { fixed, LETTER_LABEL, pct, plusMinus, posName, toi } from '@/lib/hockey/format';
import { leagueTeams } from '@/lib/hockey/queries';
import { type PlayerStatSettings, statShown } from '@/lib/hockey/stat-catalog';
import { combineGoalies, combineSkaters, type GoalieTotals, type SkaterTotals } from '@/lib/hockey/stats';
import { num, type Translator } from '@/lib/i18n';
import { monthName, ordinal, siteDay, starPeriodName } from '@/lib/i18n/format';
import { resultText, statLabel } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { slotTitle } from '@/lib/people/star-rules';
import { playerStars } from '@/lib/people/stars';
import { publicSuspensions, versus, type GameBrief } from '@/lib/site/discipline';
import { playerMilestones } from '@/lib/site/milestones';
import { playerMovement } from '@/lib/site/movement';
import { intParam, one, siteOr404 } from '@/lib/site/params';
import { getPlayer, playerPageData, type CareerLine, type PlayerPageData } from '@/lib/site/players';
import type { SplitRow } from '@/lib/site/splits';
import { cellText, GOALIE_COLUMNS, SKATER_COLUMNS, type StatColumn, visibleColumns } from '@/lib/site/stat-columns';
import { mediaUrl } from '@/lib/storage-url';
import { contrastText, safeColor, teamName } from '@/lib/text';
import { PhotoStrip } from '@/components/site/photos/PhotoStrip';
import { playerPhotos } from '@/lib/site/photos';
import { ShotMap } from '@/components/site/ShotMap';
import { playerDraft } from '@/lib/site/draft-history';
import { playerShotMap } from '@/lib/site/shot-map';

export async function generateMetadata({ params }: PageProps<'/[league]/players/[id]'>): Promise<Metadata> {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const p = await getPlayer(site.league.id, intParam(id, 0));
  if (!p) return {};
  const photo = mediaUrl(p.photoKey);
  const t = await siteT(site.league);
  return {
    title: `${p.firstName} ${p.lastName}`,
    description: t('{name}, {position} in the {league}: stats, game log and career.', { name: `${p.firstName} ${p.lastName}`, position: t(posName(p.position)).toLowerCase(), league: site.league.name }),
    openGraph: photo ? { images: [photo] } : undefined,
  };
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  if (value == null || value === '') return null;
  return (
    <div>
      <dt className="text-[0.6875rem] font-semibold uppercase tracking-wider opacity-70">{label}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
    </div>
  );
}

function StatBox({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="px-4 py-3 text-center">
      <p className="score text-3xl text-slate-900">{value}</p>
      <p className="mt-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
    </div>
  );
}

export default async function PlayerPage({ params, searchParams }: PageProps<'/[league]/players/[id]'>) {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const sp = await searchParams;
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const stats = league.rules.playerStats;
  const p = await getPlayer(league.id, intParam(id, 0));
  if (!p) notFound();
  const askedSeason = intParam(sp.season, 0);
  const [d, discipline, movement, teamMap, milestones, stars] = await Promise.all([
    playerPageData(league, p, { seasonId: askedSeason || null, type: one(sp.type) === 'playoff' ? 'playoff' : 'regular' }),
    publicSuspensions(league.id, { playerId: p.id }),
    playerMovement(league.id, p.id),
    leagueTeams(league.id),
    playerMilestones(league, p.id, 10),
    playerStars(league.id, p.id),
  ]);
  // the photos they're tagged in (on a team's site, the team's albums only)
  const tagged = await playerPhotos(league.id, p.id, { limit: 8, teamId: site.teamId });
  // where they were drafted, and where the game log season's shots came from (a league that records them)
  const [drafted, shots] = await Promise.all([
    playerDraft(league.id, p.id),
    d.logSeason ? playerShotMap(league, p.id, { seasonId: d.logSeason.seasonId, seasonName: d.logSeason.seasonName }, d.type === 'playoff' ? 'playoff' : 'regular') : Promise.resolve(null),
  ]);
  const susp = discipline.find(s => s.current) ?? null;
  const abbr = (tid: number) => { const t = teamMap.get(tid); return t ? t.abbr || t.name : '?'; };
  const vs = (g: GameBrief, tid: number) => versus(g, tid, abbr);
  const name = `${p.firstName} ${p.lastName}`;
  const team = d.currentTeam;
  const entry = d.current;
  const primary = safeColor(team?.primaryColor, safeColor(league.primaryColor, '#0b2346'));
  const fg = contrastText(primary);
  const photo = mediaUrl(p.photoKey);
  const age = ageOn(p.birthdate);
  const base = href(site, `/players/${p.id}`);
  const teamHref = (slug: string) => href(site, `/teams/${slug}`);
  const gameHref = (gid: number) => href(site, `/games/${gid}`);
  const logLink = (extra: Record<string, string | number | null>) => `${base}${qs({ season: d.logSeason && !d.logSeason.isCurrent ? d.logSeason.seasonId : null, type: d.type === 'playoff' ? 'playoff' : null, ...extra })}`;
  const sk = d.line?.skater;
  const gl = d.line?.goalie;
  const born = p.birthdate ? (l === 'fr' ? `${siteDay(l, p.birthdate, 'day')} ${p.birthdate.slice(0, 4)}` : `${formatDay(p.birthdate, 'day')}, ${p.birthdate.slice(0, 4)}`) : null;
  // the game log season, and "playoffs" when it shows the playoffs
  const logSeasonName = d.logSeason ? (d.type === 'playoff' ? t('{season} playoffs', { season: d.logSeason.seasonName }) : d.logSeason.seasonName) : '';

  return (
    <>
      <div className="relative overflow-hidden" style={{ backgroundColor: primary, color: fg }}>
        <div aria-hidden className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(40rem 20rem at 100% 0%, color-mix(in oklab, ${safeColor(team?.secondaryColor, '#f2c14e')} 40%, transparent), transparent 70%)` }} />
        {team && <div aria-hidden className="pointer-events-none absolute -right-10 top-1/2 hidden -translate-y-1/2 opacity-10 md:block"><TeamLogo team={team} size={320} /></div>}
        <div className="relative mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:flex-row sm:items-end sm:px-6 sm:py-8">
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} alt={name} className="size-32 shrink-0 rounded-2xl bg-white/10 object-cover shadow-lg sm:size-40" />
          ) : (
            <Avatar name={name} size={128} className="shrink-0 shadow-lg ring-4 ring-white/20" />
          )}
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold uppercase tracking-[0.14em] opacity-85">
              {entry?.number && <span className="font-display text-2xl tracking-normal">#{entry.number}</span>}
              <span>{t(posName(p.position))}</span>
              {entry?.letter && <span>· {LETTER_LABEL[entry.letter] ? t(LETTER_LABEL[entry.letter]) : entry.letter}</span>}
              {entry?.rookie && <span>· {t('Rookie')}</span>}
              {entry && entry.status !== 'active' && <RosterStatus status={entry.status} />}
              {susp?.state === 'active' && <span className="rounded bg-red-600 px-2 py-0.5 text-xs font-bold tracking-wider text-white">{t('Suspended')}</span>}
            </p>
            <h1 className="mt-1 font-display text-4xl font-extrabold uppercase leading-none tracking-tight sm:text-5xl">
              <span className="block text-2xl font-bold opacity-90 sm:text-3xl">{p.firstName}</span>
              {p.lastName}
            </h1>
            {team && (
              <Link href={teamHref(team.slug)} className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/15 py-1 pl-1 pr-3 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/25">
                <span className="flex size-7 items-center justify-center rounded-full bg-white"><TeamLogo team={team} size={20} /></span>
                {team.city} {team.name}
              </Link>
            )}
            <Link href={href(site, `/compare?p=${p.id}`)} className={cx('mt-3 inline-flex items-center rounded-full bg-white/15 px-3 py-1.5 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current', team && 'ml-2')}>
              {t('Compare')}
            </Link>
            {drafted.map(x => (
              <p key={`${x.draftId}:${x.overall}`} className="mt-3 text-sm font-semibold opacity-90">
                {t('Drafted by {team}, {draft}, round {round}, {pick} pick ({overall} overall)', {
                  team: x.team ? teamName(x.team) : t('a team that has left the league'),
                  draft: x.draft, round: x.round, pick: ordinal(l, x.pick), overall: ordinal(l, x.overall),
                })}
              </p>
            ))}
            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:flex sm:flex-wrap">
              <Fact label={p.position === 'G' ? t('Catches') : t('Shoots')} value={p.shoots === 'L' ? t('Left') : p.shoots === 'R' ? t('Right') : p.shoots} />
              <Fact label={t('Height')} value={p.height} />
              <Fact label={t('Weight')} value={p.weight ? t('{n} lb', { n: p.weight }) : null} />
              <Fact label={t('Born')} value={born ? (age != null ? t('{date} ({age})', { date: born, age }) : born) : null} />
              <Fact label={t('Hometown')} value={p.hometown} />
              <Fact label={t('Nationality')} value={p.nationality} />
            </dl>
          </div>
        </div>
      </div>

      <Page>
        {susp && <SuspensionBanner s={susp} gameHref={gameHref} vs={vs} suspensionsHref={href(site, '/suspensions')} />}
        {(sk || gl) && d.current && (
          <Card className="mb-8">
            <CardHeader title={t('{season} season', { season: d.current.seasonName })} subtitle={t('Regular season')} />
            <div className="grid grid-cols-3 divide-x divide-y divide-slate-100 sm:grid-cols-6 sm:divide-y-0">
              {sk && (
                <>
                  <StatBox label={t('Games')} value={sk.gp} />
                  <StatBox label={t('Goals')} value={sk.g} />
                  <StatBox label={t('Assists')} value={sk.a} />
                  <StatBox label={t('Points')} value={sk.pts} />
                  {seasonBoxes(sk, stats, sk.pm !== 0 || d.career.some(c => c.skater && c.skater.pm !== 0)).map(b => <StatBox key={b.label} label={t(b.label)} value={b.value} />)}
                </>
              )}
              {gl && (
                <>
                  <StatBox label={t('Games')} value={gl.gp} />
                  <StatBox label={t('Record')} value={`${gl.w}-${gl.l}-${gl.otl + gl.sol}`} />
                  {goalieBoxes(gl, stats).map(b => <StatBox key={b.label} label={statLabel(t, b.label)} value={num(l, b.value)} />)}
                </>
              )}
            </div>
          </Card>
        )}

        <div className="grid gap-8 lg:grid-cols-3">
          <div className="min-w-0 space-y-8 lg:col-span-2">
            <section aria-labelledby="career-title">
              <SectionTitle id="career-title" title={t('Career')} />
              {d.career.length ? <CareerTable d={d} teamHref={teamHref} gameLen={league.rules.periods.count * league.rules.periods.minutes * 60} stats={stats} t={t} /> : <Empty title={t('No seasons yet')}>{t('{name}’s seasons appear here once on a roster.', { name })}</Empty>}
            </section>

            <section aria-labelledby="log-title">
              <SectionTitle
                id="log-title"
                title={t('Game log')}
                action={d.seasons.length > 1 ? (
                  <FilterForm action={base} keep={{ type: d.type === 'playoff' ? 'playoff' : null }}>
                    <AutoSelect key={d.logSeason?.seasonId} label={t('Season')} name="season" defaultValue={String(d.logSeason?.seasonId ?? '')}>
                      {d.seasons.map(s => <option key={s.seasonId} value={s.seasonId}>{s.seasonName}</option>)}
                    </AutoSelect>
                  </FilterForm>
                ) : undefined}
              />
              {d.hasPlayoffs && (
                <PillLinks
                  className="mb-3"
                  items={[
                    { href: logLink({ type: null }), label: t('Regular season'), active: d.type !== 'playoff' },
                    { href: logLink({ type: 'playoff' }), label: t('Playoffs'), active: d.type === 'playoff' },
                  ]}
                />
              )}
              {d.log.length ? <GameLog d={d} gameHref={gameHref} stats={stats} t={t} /> : (
                <Empty title={t('No games yet')}>
                  {d.logSeason ? (d.type === 'playoff' ? t('No playoff games in {season} yet.', { season: d.logSeason.seasonName }) : t('No games in {season} yet.', { season: d.logSeason.seasonName })) : t('No games yet.')}
                </Empty>
              )}
            </section>

            {shots && d.logSeason && (
              <section aria-labelledby="shots-title">
                <SectionTitle id="shots-title" title={t('Shot map')} action={<span className="font-medium text-slate-500">{logSeasonName}</span>} />
                <Card className="p-5"><ShotMap data={shots} id="player-shots" areas /></Card>
              </section>
            )}

            {discipline.length > 0 && (
              <DisciplineTable list={discipline} gameHref={gameHref} vs={vs} suspensionsHref={href(site, '/suspensions')}
                teamLabel={tid => { const t = teamMap.get(tid); return t ? <TeamCell team={t} href={teamHref(t.slug)} size={20} /> : '—'; }} />
            )}

            <PhotoStrip
              id="player-photos-title"
              title={tagged.total > tagged.photos.length ? t('Photos ({n})', { n: tagged.total }) : t('Photos')}
              photos={tagged.photos.map(ph => ({ ...ph, href: href(site, `/photos/${ph.album.slug}?photo=${ph.id}`) }))}
            />
          </div>

          <aside className="min-w-0 space-y-6">
            {p.bio && (
              <Card>
                <CardHeader title={t('Profile')} />
                <p className="whitespace-pre-line p-5 text-sm leading-relaxed text-slate-700">{p.bio}</p>
              </Card>
            )}
            {(d.honours.length > 0 || stars.length > 0) && (
              <Card>
                <CardHeader title={t('Honours')} />
                <ul className="divide-y divide-slate-100 px-5">
                  {d.honours.map(h => (
                    <li key={h.id} className="flex items-start gap-3 py-3 text-sm">
                      <Award className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                      <span className="min-w-0">
                        <span className="font-semibold text-slate-900">{h.name}</span>
                        <span className="block text-slate-500">{h.seasonName}{h.note ? ` · ${h.note}` : ''}</span>
                      </span>
                    </li>
                  ))}
                  {stars.slice(0, 12).map(h => (
                    <li key={`${h.period}:${h.start}:${h.slot}`} className="flex items-start gap-3 py-3 text-sm">
                      <Star className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                      <span className="min-w-0">
                        <Link href={href(site, `/players-of-the-week${qs({ period: h.period === 'month' ? 'month' : null, season: h.seasonId })}`)} className="font-semibold text-slate-900 hover:text-brand hover:underline">
                          {t(slotTitle(h.slot, h.period))}
                        </Link>
                        <span className="block text-slate-500">{starPeriodName(l, h.period, h.start, h.end)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {stars.length > 12 && <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">{t('And {n} more weeks and months.', { n: stars.length - 12 })}</p>}
              </Card>
            )}
            {milestones.length > 0 && (
              <Card>
                <CardHeader title={t('Milestones')} />
                <MilestoneList items={milestones} playerHref={pid => href(site, `/players/${pid}`)} gameHref={gameHref} showPlayer={false} showGame />
              </Card>
            )}
            <MovementCard m={movement} teams={teamMap} listHref={slug => href(site, `/lists/${slug}`)} teamHref={teamHref}
              transactionsHref={sid => href(site, `/transactions${qs({ season: sid })}`)} />
            {d.splits.map(g => (
              <Card key={g.title}>
                <CardHeader title={t(g.title)} subtitle={d.logSeason ? logSeasonName : undefined} />
                <SplitTable rows={g.rows} goalie={d.isGoalie} stats={stats} t={t} />
              </Card>
            ))}
          </aside>
        </div>
      </Page>
    </>
  );
}

/** The season card's last two boxes for a skater: the league's stats, plus/minus first when it is kept. */
function seasonBoxes(sk: SkaterTotals, stats: PlayerStatSettings, hasPm: boolean): { label: string; value: string | number }[] {
  const all: Record<string, { label: string; value: string | number }> = {
    pm: { label: '+/-', value: plusMinus(sk.pm) }, ppg: { label: 'PP goals', value: sk.ppg }, pim: { label: 'PIM', value: sk.pim },
    gwg: { label: 'Game winners', value: sk.gwg }, sog: { label: 'Shots', value: sk.sog }, shg: { label: 'SH goals', value: sk.shg },
    hits: { label: 'Hits', value: sk.hits }, blk: { label: 'Blocks', value: sk.blk },
  };
  const order = [...(hasPm ? ['pm', 'pim', 'ppg'] : ['ppg', 'pim']), 'gwg', 'sog', 'shg', 'hits', 'blk'];
  return order.filter(k => statShown(stats, 'skater', k)).slice(0, 2).map(k => all[k]);
}

/** The season card's last four boxes for a goalie. */
function goalieBoxes(gl: GoalieTotals, stats: PlayerStatSettings): { label: string; value: string | number }[] {
  const all: Record<string, { label: string; value: string | number }> = {
    gaa: { label: 'GAA', value: fixed(gl.gaa, 2) }, svPct: { label: 'SV%', value: pct(gl.svPct) }, so: { label: 'Shutouts', value: gl.so },
    sv: { label: 'Saves', value: gl.sv }, gs: { label: 'Starts', value: gl.gs }, min: { label: 'Minutes', value: gl.min }, sa: { label: 'Shots against', value: gl.sa },
  };
  return ['gaa', 'svPct', 'so', 'sv', 'gs', 'min', 'sa'].filter(k => statShown(stats, 'goalie', k)).slice(0, 4).map(k => all[k]);
}

function CareerTable({ d, teamHref, gameLen, stats, t }: { d: PlayerPageData; teamHref: (slug: string) => string; gameLen: number; stats: PlayerStatSettings; t: Translator }) {
  const goalie = d.isGoalie;
  const groups: [string, CareerLine[]][] = [
    ['Regular season', d.career.filter(c => c.type === 'regular')],
    ['Playoffs', d.career.filter(c => c.type === 'playoff' && (c.skater || c.goalie))],
  ];
  // the league's stats, the same in both tables; GP has its own place after the team
  const skCols = visibleColumns(SKATER_COLUMNS, d.career.flatMap(c => (c.skater ? [c.skater] : [])), stats.skater).filter(c => c.key !== 'gp');
  const gCols = visibleColumns(GOALIE_COLUMNS, d.career.flatMap(c => (c.goalie ? [c.goalie] : [])), stats.goalie).filter(c => c.key !== 'gp');
  const cols: StatColumn<never>[] = (goalie ? gCols : skCols) as StatColumn<never>[];
  const line = (c: CareerLine) => (goalie ? c.goalie ?? combineGoalies([], gameLen) : c.skater ?? combineSkaters([]));
  return (
    <div className="space-y-4">
      {groups.filter(([, rows]) => rows.length).map(([title, rows]) => {
        const sum = goalie
          ? combineGoalies(rows.flatMap(c => (c.goalie ? [c.goalie] : [])), gameLen)
          : combineSkaters(rows.flatMap(c => (c.skater ? [c.skater] : [])));
        const seasonsPlayed = new Set(rows.map(r => r.seasonId)).size;
        const cells = (r: object) => cols.map((c, i) => (
          <td key={c.key} className={cx('num', c.key === 'pts' && 'font-semibold text-slate-900', i === cols.length - 1 && '!pr-4')}>{num(t.locale, cellText(c, r as never))}</td>
        ));
        return (
          <Card key={title}>
            <CardHeader title={t(title)} className="py-2.5" />
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">{t('Career, {type}', { type: t(title).toLowerCase() })}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="sticky-col !pl-4">{t('Season')}</th>
                    <th scope="col">{t('Team')}</th>
                    <th scope="col" className="num"><abbr title={t('Games played')} className="no-underline">{t('GP')}</abbr></th>
                    {cols.map((c, i) => <th key={c.key} scope="col" className={cx('num', i === cols.length - 1 && '!pr-4')}><abbr title={t(c.title)} className="no-underline">{statLabel(t, c.label)}</abbr></th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(c => (
                    <tr key={`${c.seasonId}:${c.team.id}`}>
                      <td className="sticky-col !pl-4 font-medium text-slate-900">{c.seasonName}</td>
                      <td><TeamCell team={c.team} href={teamHref(c.team.slug)} size={20} short /></td>
                      <td className="num">{line(c).gp}</td>
                      {cells(line(c))}
                    </tr>
                  ))}
                  {seasonsPlayed > 1 && (
                    <tr className="[&>td]:bg-slate-50 [&>td]:font-semibold [&>td]:text-slate-900">
                      <td className="sticky-col !pl-4">{t('Totals')}</td>
                      <td className="text-slate-500">{t.n(seasonsPlayed, '{n} season', '{n} seasons')}</td>
                      <td className="num">{sum.gp}</td>
                      {cells(sum)}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

type LogLine = PlayerPageData['log'][number];

/** A skater's game log columns: the league's stats that a single game has. */
const LOG_COLUMNS: { key: string; stat: string; label: string; title: string; text: (x: LogLine) => string; has?: (x: LogLine) => boolean; strong?: boolean }[] = [
  { key: 'g', stat: 'g', label: 'G', title: 'Goals', text: x => String(x.g) },
  { key: 'a', stat: 'a', label: 'A', title: 'Assists', text: x => String(x.a) },
  { key: 'pts', stat: 'pts', label: 'PTS', title: 'Points', text: x => String(x.pts), strong: true },
  { key: 'pm', stat: 'pm', label: '+/-', title: 'Plus/minus', text: x => plusMinus(x.pm), has: x => x.pm !== 0 },
  { key: 'pim', stat: 'pim', label: 'PIM', title: 'Penalty minutes', text: x => String(x.pim) },
  { key: 'sog', stat: 'sog', label: 'SOG', title: 'Shots on goal', text: x => (x.sog == null ? '-' : String(x.sog)), has: x => x.sog != null },
  { key: 'hits', stat: 'hits', label: 'HIT', title: 'Hits', text: x => (x.hits == null ? '-' : String(x.hits)), has: x => x.hits != null },
  { key: 'blk', stat: 'blk', label: 'BLK', title: 'Blocked shots', text: x => (x.blk == null ? '-' : String(x.blk)), has: x => x.blk != null },
  { key: 'fow', stat: 'fow', label: 'FOW', title: 'Faceoffs won', text: x => (x.fow == null ? '-' : String(x.fow)), has: x => x.fow != null },
  { key: 'fol', stat: 'fol', label: 'FOL', title: 'Faceoffs lost', text: x => (x.fol == null ? '-' : String(x.fol)), has: x => x.fol != null },
  {
    key: 'foPct', stat: 'foPct', label: 'FO%', title: 'Faceoff percentage',
    text: x => ((x.fow ?? 0) + (x.fol ?? 0) ? ((100 * (x.fow ?? 0)) / ((x.fow ?? 0) + (x.fol ?? 0))).toFixed(1) : '-'), has: x => (x.fow ?? 0) + (x.fol ?? 0) > 0,
  },
  { key: 'tk', stat: 'tk', label: 'TK', title: 'Takeaways', text: x => (x.tk == null ? '-' : String(x.tk)), has: x => x.tk != null },
  { key: 'gv', stat: 'gv', label: 'GV', title: 'Giveaways', text: x => (x.gv == null ? '-' : String(x.gv)), has: x => x.gv != null },
  { key: 'toi', stat: 'atoi', label: 'TOI', title: 'Time on ice', text: x => toi(x.toi), has: x => x.toi != null },
];

function GameLog({ d, gameHref, stats, t }: { d: PlayerPageData; gameHref: (id: number) => string; stats: PlayerStatSettings; t: Translator }) {
  const l = t.locale;
  const goalie = d.isGoalie;
  const cols = LOG_COLUMNS.filter(c => statShown(stats, 'skater', c.stat) && (!c.has || d.log.some(c.has)));
  const gSv = statShown(stats, 'goalie', 'svPct');
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">{t('Game log')}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky-col !pl-4">{t('Date')}</th>
              <th scope="col">{t('Opponent')}</th>
              <th scope="col">{t('Result')}</th>
              {goalie ? (
                <>
                  <th scope="col" title={t('Decision')}>{t('Dec')}</th><th scope="col" className="num">{t('SA')}</th><th scope="col" className="num">{t('GA')}</th>
                  {gSv && <th scope="col" className="num">{t('SV%')}</th>}<th scope="col" className="num !pr-4">{t('TOI')}</th>
                </>
              ) : cols.map((c, i) => <th key={c.key} scope="col" className={cx('num', i === cols.length - 1 && '!pr-4')}><abbr title={t(c.title)} className="no-underline">{statLabel(t, c.label)}</abbr></th>)}
            </tr>
          </thead>
          <tbody>
            {d.log.map(x => {
              const won = x.result.startsWith('W');
              const tied = x.result.startsWith('T');
              return (
                <tr key={x.game.id}>
                  <td className="sticky-col !pl-4 text-slate-600">{siteDay(l, x.game.date, 'short')}</td>
                  <td>
                    <span className="flex items-center gap-2">
                      <span className="w-5 text-xs font-semibold uppercase text-slate-400">{x.home ? t('vs|home game') : '@'}</span>
                      <TeamLogo team={x.opp} size={18} />
                      <span className="font-medium text-slate-800">{x.opp.abbr || x.opp.name}</span>
                    </span>
                  </td>
                  <td>
                    <Link href={gameHref(x.game.id)} className={cx('font-semibold hover:underline', won ? 'text-emerald-700' : tied ? 'text-slate-700' : 'text-red-700')}>{resultText(t, x.result)}</Link>
                  </td>
                  {goalie && x.goalie ? (
                    <>
                      <td>{x.goalie.decision ? t(x.goalie.decision) : ''}</td><td className="num">{x.goalie.sa}</td><td className="num">{x.goalie.ga}</td>
                      {gSv && <td className="num">{num(l, pct(x.goalie.svPct))}</td>}<td className="num !pr-4">{toi(x.goalie.toi)}</td>
                    </>
                  ) : cols.map((c, i) => <td key={c.key} className={cx('num', c.strong && 'font-semibold text-slate-900', i === cols.length - 1 && '!pr-4')}>{num(l, c.text(x))}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SplitTable({ rows, goalie, stats, t }: { rows: SplitRow[]; goalie: boolean; stats: PlayerStatSettings; t: Translator }) {
  const gaa = statShown(stats, 'goalie', 'gaa');
  const sv = statShown(stats, 'goalie', 'svPct');
  const l = t.locale;
  // the split's name: home and away, a month, an opponent ("vs Stallions"), recent games
  const splitName = (label: string) => {
    if (label === 'Home') return t('Home|record');
    if (label === 'Away') return t('Away|record');
    const m = /^([A-Z][a-z]+) (\d{4})$/.exec(label);
    const mi = m ? MONTHS_LONG.indexOf(m[1]) : -1;
    if (m && mi >= 0) return `${monthName(l, mi)} ${m[2]}`;
    if (label.startsWith('vs ')) return t('vs {team}', { team: label.slice(3) });
    return t(label);
  };
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col" className="sticky-col !pl-4"><span className="sr-only">{t('Split')}</span></th>
            <th scope="col" className="num">{t('GP')}</th>
            {goalie ? (
              <><th scope="col" className={cx('num', !gaa && !sv && '!pr-4')}>{t('W')}</th>{gaa && <th scope="col" className={cx('num', !sv && '!pr-4')}>{t('GAA')}</th>}{sv && <th scope="col" className="num !pr-4">{t('SV%')}</th>}</>
            ) : (
              <><th scope="col" className="num">{t('G|goals')}</th><th scope="col" className="num">{t('A')}</th><th scope="col" className="num !pr-4">{t('PTS')}</th></>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label}>
              <td className="sticky-col max-w-44 truncate !pl-4 font-medium text-slate-800">{splitName(r.label)}</td>
              <td className="num">{r.gp}</td>
              {goalie ? (
                <><td className={cx('num', !gaa && !sv && '!pr-4')}>{r.w}</td>{gaa && <td className={cx('num', !sv && '!pr-4')}>{num(l, fixed(r.gaa, 2))}</td>}{sv && <td className="num !pr-4">{num(l, pct(r.svPct))}</td>}</>
              ) : (
                <><td className="num">{r.g}</td><td className="num">{r.a}</td><td className="num !pr-4 font-semibold text-slate-900">{r.pts}</td></>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
