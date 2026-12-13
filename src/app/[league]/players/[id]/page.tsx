// A player's page: profile and photo, this season's numbers, career by season, a season's game log
// (?season=&type=) and its splits, and honours.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Award } from 'lucide-react';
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
import { ageOn, formatDay } from '@/lib/dates';
import { fixed, pct, plusMinus, posName, toi } from '@/lib/hockey/format';
import { leagueTeams } from '@/lib/hockey/queries';
import { href } from '@/lib/leagues';
import { publicSuspensions, versus, type GameBrief } from '@/lib/site/discipline';
import { playerMilestones } from '@/lib/site/milestones';
import { playerMovement } from '@/lib/site/movement';
import { intParam, one, siteOr404 } from '@/lib/site/params';
import { getPlayer, playerPageData, type CareerLine, type PlayerPageData } from '@/lib/site/players';
import type { SplitRow } from '@/lib/site/splits';
import { mediaUrl } from '@/lib/storage-url';
import { contrastText, safeColor } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]/players/[id]'>): Promise<Metadata> {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const p = await getPlayer(site.league.id, intParam(id, 0));
  if (!p) return {};
  const photo = mediaUrl(p.photoKey);
  return {
    title: `${p.firstName} ${p.lastName}`,
    description: `${p.firstName} ${p.lastName}, ${posName(p.position).toLowerCase()} in the ${site.league.name}: stats, game log and career.`,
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
  const p = await getPlayer(league.id, intParam(id, 0));
  if (!p) notFound();
  const askedSeason = intParam(sp.season, 0);
  const [d, discipline, movement, teamMap, milestones] = await Promise.all([
    playerPageData(league, p, { seasonId: askedSeason || null, type: one(sp.type) === 'playoff' ? 'playoff' : 'regular' }),
    publicSuspensions(league.id, { playerId: p.id }),
    playerMovement(league.id, p.id),
    leagueTeams(league.id),
    playerMilestones(league, p.id, 10),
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
              <span>{posName(p.position)}</span>
              {entry?.letter && <span title={entry.letter === 'C' ? 'Captain' : 'Alternate captain'}>· {entry.letter === 'C' ? 'Captain' : 'Alternate'}</span>}
              {entry && entry.status !== 'active' && <RosterStatus status={entry.status} />}
              {susp?.state === 'active' && <span className="rounded bg-red-600 px-2 py-0.5 text-xs font-bold tracking-wider text-white">Suspended</span>}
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
            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:flex sm:flex-wrap">
              <Fact label={p.position === 'G' ? 'Catches' : 'Shoots'} value={p.shoots === 'L' ? 'Left' : p.shoots === 'R' ? 'Right' : p.shoots} />
              <Fact label="Height" value={p.height} />
              <Fact label="Weight" value={p.weight ? `${p.weight} lb` : null} />
              <Fact label="Born" value={p.birthdate ? `${formatDay(p.birthdate, 'day')}, ${p.birthdate.slice(0, 4)}${age != null ? ` (${age})` : ''}` : null} />
              <Fact label="Hometown" value={p.hometown} />
              <Fact label="Nationality" value={p.nationality} />
            </dl>
          </div>
        </div>
      </div>

      <Page>
        {susp && <SuspensionBanner s={susp} gameHref={gameHref} vs={vs} suspensionsHref={href(site, '/suspensions')} />}
        {(sk || gl) && d.current && (
          <Card className="mb-8">
            <CardHeader title={`${d.current.seasonName} season`} subtitle="Regular season" />
            <div className="grid grid-cols-3 divide-x divide-y divide-slate-100 sm:grid-cols-6 sm:divide-y-0">
              {sk && (
                <>
                  <StatBox label="Games" value={sk.gp} />
                  <StatBox label="Goals" value={sk.g} />
                  <StatBox label="Assists" value={sk.a} />
                  <StatBox label="Points" value={sk.pts} />
                  {sk.pm !== 0 || d.career.some(c => c.skater && c.skater.pm !== 0) ? <StatBox label="+/-" value={plusMinus(sk.pm)} /> : <StatBox label="PP goals" value={sk.ppg} />}
                  <StatBox label="PIM" value={sk.pim} />
                </>
              )}
              {gl && (
                <>
                  <StatBox label="Games" value={gl.gp} />
                  <StatBox label="Record" value={`${gl.w}-${gl.l}-${gl.otl + gl.sol}`} />
                  <StatBox label="GAA" value={fixed(gl.gaa, 2)} />
                  <StatBox label="SV%" value={pct(gl.svPct)} />
                  <StatBox label="Shutouts" value={gl.so} />
                  <StatBox label="Saves" value={gl.sv} />
                </>
              )}
            </div>
          </Card>
        )}

        <div className="grid gap-8 lg:grid-cols-3">
          <div className="min-w-0 space-y-8 lg:col-span-2">
            <section aria-labelledby="career-title">
              <SectionTitle id="career-title" title="Career" />
              {d.career.length ? <CareerTable d={d} teamHref={teamHref} gameLen={league.rules.periods.count * league.rules.periods.minutes * 60} /> : <Empty title="No seasons yet">{name}'s seasons appear here once on a roster.</Empty>}
            </section>

            <section aria-labelledby="log-title">
              <SectionTitle
                id="log-title"
                title="Game log"
                action={d.seasons.length > 1 ? (
                  <FilterForm action={base} keep={{ type: d.type === 'playoff' ? 'playoff' : null }}>
                    <AutoSelect key={d.logSeason?.seasonId} label="Season" name="season" defaultValue={String(d.logSeason?.seasonId ?? '')}>
                      {d.seasons.map(s => <option key={s.seasonId} value={s.seasonId}>{s.seasonName}</option>)}
                    </AutoSelect>
                  </FilterForm>
                ) : undefined}
              />
              {d.hasPlayoffs && (
                <PillLinks
                  className="mb-3"
                  items={[
                    { href: logLink({ type: null }), label: 'Regular season', active: d.type !== 'playoff' },
                    { href: logLink({ type: 'playoff' }), label: 'Playoffs', active: d.type === 'playoff' },
                  ]}
                />
              )}
              {d.log.length ? <GameLog d={d} gameHref={gameHref} /> : <Empty title="No games yet">{d.logSeason ? `No ${d.type === 'playoff' ? 'playoff' : ''} games in ${d.logSeason.seasonName} yet.` : 'No games yet.'}</Empty>}
            </section>

            {discipline.length > 0 && (
              <DisciplineTable list={discipline} gameHref={gameHref} vs={vs} suspensionsHref={href(site, '/suspensions')}
                teamLabel={tid => { const t = teamMap.get(tid); return t ? <TeamCell team={t} href={teamHref(t.slug)} size={20} /> : '—'; }} />
            )}
          </div>

          <aside className="min-w-0 space-y-6">
            {p.bio && (
              <Card>
                <CardHeader title="Profile" />
                <p className="whitespace-pre-line p-5 text-sm leading-relaxed text-slate-700">{p.bio}</p>
              </Card>
            )}
            {d.honours.length > 0 && (
              <Card>
                <CardHeader title="Honours" />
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
                </ul>
              </Card>
            )}
            {milestones.length > 0 && (
              <Card>
                <CardHeader title="Milestones" />
                <MilestoneList items={milestones} playerHref={pid => href(site, `/players/${pid}`)} gameHref={gameHref} showPlayer={false} showGame />
              </Card>
            )}
            <MovementCard m={movement} teams={teamMap} listHref={slug => href(site, `/lists/${slug}`)} teamHref={teamHref}
              transactionsHref={sid => href(site, `/transactions${qs({ season: sid })}`)} />
            {d.splits.map(g => (
              <Card key={g.title}>
                <CardHeader title={g.title} subtitle={d.logSeason ? `${d.logSeason.seasonName}${d.type === 'playoff' ? ' playoffs' : ''}` : undefined} />
                <SplitTable rows={g.rows} goalie={d.isGoalie} />
              </Card>
            ))}
          </aside>
        </div>
      </Page>
    </>
  );
}

function CareerTable({ d, teamHref, gameLen }: { d: PlayerPageData; teamHref: (slug: string) => string; gameLen: number }) {
  const goalie = d.isGoalie;
  const hasPm = d.career.some(c => c.skater && c.skater.pm !== 0);
  const groups: [string, CareerLine[]][] = [
    ['Regular season', d.career.filter(c => c.type === 'regular')],
    ['Playoffs', d.career.filter(c => c.type === 'playoff' && (c.skater || c.goalie))],
  ];
  return (
    <div className="space-y-4">
      {groups.filter(([, rows]) => rows.length).map(([title, rows]) => {
        const sum = { gp: 0, g: 0, a: 0, pts: 0, pim: 0, pm: 0, w: 0, l: 0, otl: 0, sa: 0, ga: 0, so: 0, toi: 0 };
        for (const c of rows) {
          if (c.skater) Object.assign(sum, { gp: sum.gp + c.skater.gp, g: sum.g + c.skater.g, a: sum.a + c.skater.a, pts: sum.pts + c.skater.pts, pim: sum.pim + c.skater.pim, pm: sum.pm + c.skater.pm });
          if (c.goalie) Object.assign(sum, { gp: sum.gp + c.goalie.gp, w: sum.w + c.goalie.w, l: sum.l + c.goalie.l, otl: sum.otl + c.goalie.otl + c.goalie.sol, sa: sum.sa + c.goalie.sa, ga: sum.ga + c.goalie.ga, so: sum.so + c.goalie.so, toi: sum.toi + c.goalie.toi });
        }
        const seasonsPlayed = new Set(rows.map(r => r.seasonId)).size;
        return (
          <Card key={title}>
            <CardHeader title={title} className="py-2.5" />
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Career, {title.toLowerCase()}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="sticky-col !pl-4">Season</th>
                    <th scope="col">Team</th>
                    <th scope="col" className="num">GP</th>
                    {goalie ? (
                      <>
                        <th scope="col" className="num">W</th><th scope="col" className="num">L</th><th scope="col" className="num" title="Overtime and shootout losses">OTL</th>
                        <th scope="col" className="num">GAA</th><th scope="col" className="num">SV%</th><th scope="col" className="num !pr-4">SO</th>
                      </>
                    ) : (
                      <>
                        <th scope="col" className="num">G</th><th scope="col" className="num">A</th><th scope="col" className="num">PTS</th>
                        {hasPm && <th scope="col" className="num">+/-</th>}<th scope="col" className="num !pr-4">PIM</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(c => (
                    <tr key={`${c.seasonId}:${c.team.id}`}>
                      <td className="sticky-col !pl-4 font-medium text-slate-900">{c.seasonName}</td>
                      <td><TeamCell team={c.team} href={teamHref(c.team.slug)} size={20} /></td>
                      {goalie ? (
                        <>
                          <td className="num">{c.goalie?.gp ?? 0}</td><td className="num">{c.goalie?.w ?? 0}</td><td className="num">{c.goalie?.l ?? 0}</td>
                          <td className="num">{c.goalie ? c.goalie.otl + c.goalie.sol : 0}</td><td className="num">{c.goalie ? fixed(c.goalie.gaa, 2) : '-'}</td>
                          <td className="num">{c.goalie ? pct(c.goalie.svPct) : '-'}</td><td className="num !pr-4">{c.goalie?.so ?? 0}</td>
                        </>
                      ) : (
                        <>
                          <td className="num">{c.skater?.gp ?? 0}</td><td className="num">{c.skater?.g ?? 0}</td><td className="num">{c.skater?.a ?? 0}</td>
                          <td className="num font-semibold text-slate-900">{c.skater?.pts ?? 0}</td>{hasPm && <td className="num">{plusMinus(c.skater?.pm ?? 0)}</td>}<td className="num !pr-4">{c.skater?.pim ?? 0}</td>
                        </>
                      )}
                    </tr>
                  ))}
                  {seasonsPlayed > 1 && (
                    <tr className="[&>td]:bg-slate-50 [&>td]:font-semibold [&>td]:text-slate-900">
                      <td className="sticky-col !pl-4">Totals</td>
                      <td className="text-slate-500">{seasonsPlayed} seasons</td>
                      <td className="num">{sum.gp}</td>
                      {goalie ? (
                        <>
                          <td className="num">{sum.w}</td><td className="num">{sum.l}</td><td className="num">{sum.otl}</td>
                          <td className="num">{sum.toi ? fixed((sum.ga * gameLen) / sum.toi, 2) : '-'}</td><td className="num">{sum.sa ? pct((sum.sa - sum.ga) / sum.sa) : '-'}</td><td className="num !pr-4">{sum.so}</td>
                        </>
                      ) : (
                        <>
                          <td className="num">{sum.g}</td><td className="num">{sum.a}</td><td className="num">{sum.pts}</td>{hasPm && <td className="num">{plusMinus(sum.pm)}</td>}<td className="num !pr-4">{sum.pim}</td>
                        </>
                      )}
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

function GameLog({ d, gameHref }: { d: PlayerPageData; gameHref: (id: number) => string }) {
  const goalie = d.isGoalie;
  const hasSog = d.log.some(x => x.sog != null);
  const hasPm = d.log.some(x => x.pm !== 0);
  const hasToi = d.log.some(x => x.toi != null);
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">Game log</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky-col !pl-4">Date</th>
              <th scope="col">Opponent</th>
              <th scope="col">Result</th>
              {goalie ? (
                <>
                  <th scope="col" title="Decision">Dec</th><th scope="col" className="num">SA</th><th scope="col" className="num">GA</th>
                  <th scope="col" className="num">SV%</th><th scope="col" className="num !pr-4">TOI</th>
                </>
              ) : (
                <>
                  <th scope="col" className="num">G</th><th scope="col" className="num">A</th><th scope="col" className="num">PTS</th>
                  {hasPm && <th scope="col" className="num">+/-</th>}<th scope="col" className={cx('num', !hasSog && !hasToi && '!pr-4')}>PIM</th>
                  {hasSog && <th scope="col" className={cx('num', !hasToi && '!pr-4')}>SOG</th>}
                  {hasToi && <th scope="col" className="num !pr-4">TOI</th>}
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {d.log.map(x => {
              const won = x.result.startsWith('W');
              const tied = x.result.startsWith('T');
              return (
                <tr key={x.game.id}>
                  <td className="sticky-col !pl-4 text-slate-600">{formatDay(x.game.date, 'short')}</td>
                  <td>
                    <span className="flex items-center gap-2">
                      <span className="w-5 text-xs font-semibold uppercase text-slate-400">{x.home ? 'vs' : '@'}</span>
                      <TeamLogo team={x.opp} size={18} />
                      <span className="font-medium text-slate-800">{x.opp.abbr || x.opp.name}</span>
                    </span>
                  </td>
                  <td>
                    <Link href={gameHref(x.game.id)} className={cx('font-semibold hover:underline', won ? 'text-emerald-700' : tied ? 'text-slate-700' : 'text-red-700')}>{x.result.replace(/^(OTL|SOL) /, 'L ')}</Link>
                  </td>
                  {goalie && x.goalie ? (
                    <>
                      <td>{x.goalie.decision ?? ''}</td><td className="num">{x.goalie.sa}</td><td className="num">{x.goalie.ga}</td>
                      <td className="num">{pct(x.goalie.svPct)}</td><td className="num !pr-4">{toi(x.goalie.toi)}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">{x.g}</td><td className="num">{x.a}</td><td className="num font-semibold text-slate-900">{x.pts}</td>
                      {hasPm && <td className="num">{plusMinus(x.pm)}</td>}<td className={cx('num', !hasSog && !hasToi && '!pr-4')}>{x.pim}</td>
                      {hasSog && <td className={cx('num', !hasToi && '!pr-4')}>{x.sog ?? '-'}</td>}
                      {hasToi && <td className="num !pr-4">{toi(x.toi)}</td>}
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SplitTable({ rows, goalie }: { rows: SplitRow[]; goalie: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col" className="sticky-col !pl-4"><span className="sr-only">Split</span></th>
            <th scope="col" className="num">GP</th>
            {goalie ? (
              <><th scope="col" className="num">W</th><th scope="col" className="num">GAA</th><th scope="col" className="num !pr-4">SV%</th></>
            ) : (
              <><th scope="col" className="num">G</th><th scope="col" className="num">A</th><th scope="col" className="num !pr-4">PTS</th></>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label}>
              <td className="sticky-col max-w-44 truncate !pl-4 font-medium text-slate-800">{r.label}</td>
              <td className="num">{r.gp}</td>
              {goalie ? (
                <><td className="num">{r.w}</td><td className="num">{fixed(r.gaa, 2)}</td><td className="num !pr-4">{pct(r.svPct)}</td></>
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
