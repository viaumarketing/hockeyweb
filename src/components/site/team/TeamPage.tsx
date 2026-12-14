// A team's page (also the home page of a team's own domain): a header in the team's colours, then
// tabs for the overview, the roster, the schedule and the team's stats.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { CalendarPlus, Globe, LayoutTemplate, MapPin, Ticket } from 'lucide-react';
import { FollowButton } from '@/components/account/FollowButton';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { FilterForm, qs } from '@/components/site/Filters';
import { NewsRow } from '@/components/site/NewsCard';
import { SuspTag } from '@/components/site/Discipline';
import { PlayerCell, RosterStatus, TeamCell } from '@/components/site/People';
import { ScoreCard } from '@/components/site/ScoreCard';
import { SeasonSelect, SOCIAL_LABEL } from '@/components/site/SeasonSelect';
import { SortableTable, type SortColumn, type SortRow } from '@/components/site/SortableTable';
import { Page, SectionTitle } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { StatTable } from '@/components/site/StatTable';
import { ContactCard, SponsorsCard, TicketsCard } from './TeamCards';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PillLinks, TabLinks } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { ageOn, formatDay, formatTime, MONTHS_LONG, todayIn } from '@/lib/dates';
import { fixed, pct, plusMinus, posName } from '@/lib/hockey/format';
import { standingsFor, teamStatsFor, type ScheduleGame, type TeamRow } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason, type Site } from '@/lib/leagues';
import { mapUrl } from '@/lib/site/links';
import { heightValue } from '@/lib/site/table-sort';
import { teamSiteUrls, teamSponsors } from '@/lib/site/teamsite';
import { newsList } from '@/lib/site/news';
import { type PlayerStatSettings, statShown } from '@/lib/hockey/stat-catalog';
import { GOALIE_COLUMNS, SKATER_COLUMNS, visibleColumns } from '@/lib/site/stat-columns';
import { findTeam, teamPageData, type TeamPageData } from '@/lib/site/teams';
import { cleanUrl, contrastText, ordinal, safeColor } from '@/lib/text';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const TABS = [['overview', 'Overview'], ['roster', 'Roster'], ['schedule', 'Schedule'], ['stats', 'Stats']] as const;
type Tab = (typeof TABS)[number][0];

export async function TeamPage({ site, teamKey, searchParams, home }: { site: Site; teamKey: string; searchParams: SP; home?: boolean }) {
  const { league } = site;
  const team = await findTeam(league.id, teamKey);
  if (!team) notFound();
  const [seasonList, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, searchParams.season)]);
  const tabParam = one(searchParams.tab);
  const tab: Tab = TABS.some(([k]) => k === tabParam) ? (tabParam as Tab) : 'overview';
  const today = todayIn(league.timezone);
  const [data, sd, allStats, news, siteUrls, partners] = await Promise.all([
    season ? teamPageData(league, season.id, team, today) : null,
    season ? standingsFor(league, season.id) : null,
    season ? teamStatsFor(league, season.id) : [],
    tab === 'overview' ? newsList(league.id, { teamId: team.id, limit: 5 }) : [],
    teamSiteUrls(league),
    tab === 'overview' ? teamSponsors(league.id, team.id) : [],
  ]);
  const base = home ? href(site, '/') : href(site, `/teams/${team.slug}`);
  const seasonParam = season && !season.isCurrent ? season.id : null;
  const link = (t: Tab, extra: Record<string, string | number | null> = {}) => `${base}${qs({ tab: t === 'overview' ? null : t, season: seasonParam, ...extra })}`;
  const regulation = league.rules.periods.count;
  const gameHref = (id: number) => href(site, `/games/${id}`);
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const division = sd?.byDivision.find(d => d.rows.some(r => r.team.id === team.id));

  return (
    <>
      {data?.live && <LiveRefresh topics={[`team:${team.id}`, `game:${data.live.id}`]} fallbackSec={45} />}
      <TeamHeader site={site} team={team} data={data} siteUrl={site.teamId === team.id ? null : siteUrls.get(team.id)?.url ?? null} />
      <div className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col-reverse gap-2 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <TabLinks className="border-b-0" items={TABS.map(([k, label]) => ({ href: link(k), label, active: k === tab }))} />
          <FilterForm action={base} keep={{ tab: tab === 'overview' ? null : tab }} className="pt-3 sm:pt-0">
            <SeasonSelect seasons={seasonList} value={season?.id} />
          </FilterForm>
        </div>
      </div>
      <Page>
        {!data || !season ? (
          <Empty title="No season yet">This team's schedule, roster and stats appear here once the league sets up a season.</Empty>
        ) : tab === 'roster' ? (
          <RosterTab data={data} playerHref={playerHref} seasonName={season.name} />
        ) : tab === 'schedule' ? (
          <ScheduleTab site={site} team={team} data={data} base={base} seasonParam={seasonParam} typeParam={one(searchParams.type)} gameHref={gameHref} />
        ) : tab === 'stats' ? (
          <StatsTab data={data} playerHref={playerHref} seasonName={season.name} stats={league.rules.playerStats} />
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="min-w-0 space-y-8 lg:col-span-2">
              {data.live && (
                <section aria-labelledby="live-title" aria-live="polite">
                  <SectionTitle id="live-title" title="Live now" />
                  <ScoreCard g={data.live} gameHref={gameHref(data.live.id)} watchHref={`${gameHref(data.live.id)}#video`} regulation={regulation} />
                </section>
              )}
              {data.next && (
                <section aria-labelledby="next-title">
                  <SectionTitle id="next-title" title="Next game" action={<Link href={link('schedule')} className="link">Full schedule</Link>} />
                  <ScoreCard g={data.next} gameHref={gameHref(data.next.id)} regulation={regulation} showDate />
                </section>
              )}
              {data.recent.length > 0 && (
                <section aria-labelledby="recent-title">
                  <SectionTitle id="recent-title" title="Recent results" action={!data.next ? <Link href={link('schedule')} className="link">Full schedule</Link> : undefined} />
                  <div className="grid gap-4 sm:grid-cols-2">
                    {data.recent.slice(0, 4).map(g => (
                      <ScoreCard key={g.id} g={g} gameHref={gameHref(g.id)} watchHref={`${gameHref(g.id)}#video`} regulation={regulation} showDate />
                    ))}
                  </div>
                </section>
              )}
              {data.upcoming.length > 0 && (
                <section aria-labelledby="upcoming-title">
                  <SectionTitle id="upcoming-title" title="Coming up" />
                  <Card>
                    <ul className="divide-y divide-slate-100">
                      {data.upcoming.map(g => <UpcomingRow key={g.id} g={g} teamId={team.id} href={gameHref(g.id)} />)}
                    </ul>
                  </Card>
                </section>
              )}
              {news.length > 0 && (
                <section aria-labelledby="news-title">
                  <SectionTitle id="news-title" title="News" action={<Link href={href(site, `/news?team=${team.slug}`)} className="link">More news</Link>} />
                  <Card className="px-4">
                    <div className="divide-y divide-slate-100">
                      {news.map(n => <NewsRow key={n.id} item={n} href={href(site, `/news/${n.slug}`)} />)}
                    </div>
                  </Card>
                </section>
              )}
              {!data.live && !data.next && !data.recent.length && (
                <Empty title="No games yet">{team.city} {team.name} games for {season.name} appear here once they are scheduled.</Empty>
              )}
              {team.about && (
                <section aria-labelledby="about-title">
                  <SectionTitle id="about-title" title={`About the ${team.name}`} />
                  <Card className="p-5">
                    <p className="whitespace-pre-line text-slate-700">{team.about}</p>
                    {team.founded && <p className="mt-3 text-sm text-slate-500">Founded {team.founded}</p>}
                  </Card>
                </section>
              )}
            </div>

            <aside className="min-w-0 space-y-6">
              {division && (
                <Card>
                  <CardHeader title={sd && sd.byDivision.length > 1 ? division.name : 'Standings'} action={<Link href={href(site, `/standings${seasonParam ? `?season=${seasonParam}` : ''}`)} className="link text-sm">Standings</Link>} />
                  <StandingsTable site={site} rows={division.rows} variant="compact" highlight={team.id} caption={`${division.name} standings`} short />
                </Card>
              )}
              <LeadersCard data={data} playerHref={playerHref} stats={league.rules.playerStats} />
              <TeamStatsCard data={data} all={allStats} />
              {data.venue && (
                <Card>
                  <CardHeader title="Home arena" />
                  <div className="flex items-start gap-3 p-5">
                    <MapPin className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{data.venue.name}</p>
                      {(data.venue.address || data.venue.city) && <p className="text-sm text-slate-600">{[data.venue.address, data.venue.city].filter(Boolean).join(', ')}</p>}
                      <a
                        className="link mt-1 inline-block text-sm"
                        target="_blank"
                        rel="noopener noreferrer"
                        href={mapUrl(data.venue.name, data.venue.address, data.venue.city)}
                      >
                        Map and directions
                      </a>
                    </div>
                  </div>
                </Card>
              )}
              <TicketsCard team={team} />
              <ContactCard team={team} showWebsite={false} />
              <SponsorsCard sponsors={partners} />
              {data.staff.length > 0 && (
                <Card>
                  <CardHeader title="Staff" />
                  <ul className="divide-y divide-slate-100 px-5">
                    {data.staff.map(s => (s.photoKey || s.bio ? (
                      <li key={s.id} className="flex items-start gap-3 py-3 text-sm">
                        <Avatar name={s.name} photoKey={s.photoKey} size={44} />
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900">{s.name}</p>
                          <p className="text-slate-500">{s.role}</p>
                          {s.bio && <p className="mt-1 leading-relaxed whitespace-pre-line text-slate-600">{s.bio}</p>}
                        </div>
                      </li>
                    ) : (
                      <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                        <span className="font-medium text-slate-900">{s.name}</span>
                        <span className="text-right text-slate-500">{s.role}</span>
                      </li>
                    )))}
                  </ul>
                </Card>
              )}
            </aside>
          </div>
        )}
      </Page>
    </>
  );
}

function TeamHeader({ site, team, data, siteUrl }: { site: Site; team: TeamRow; data: TeamPageData | null; siteUrl: string | null }) {
  const primary = safeColor(team.primaryColor, '#0b2346');
  const secondary = safeColor(team.secondaryColor, '#f2c14e');
  const fg = contrastText(primary);
  const p = data?.place;
  const website = cleanUrl(team.website);
  const tickets = cleanUrl(team.ticketsUrl);
  const social = Object.entries(team.social || {}).map(([k, v]) => [k, cleanUrl(v as string)] as const).filter(([, v]) => !!v);
  const facts: { label: string; value: string }[] = p
    ? [
      { label: 'Record', value: `${p.row.w}-${p.row.l}-${p.row.otl + p.row.sol}${p.row.t ? `-${p.row.t}` : ''}` },
      { label: 'Points', value: String(p.row.pts) },
      ...(p.divRank ? [{ label: p.divName ? `In ${p.divName}` : 'Place', value: ordinal(p.divRank) }] : []),
      ...(p.row.streak ? [{ label: 'Streak', value: p.row.streak }] : []),
    ]
    : [];
  return (
    <div className="relative overflow-hidden" style={{ backgroundColor: primary, color: fg }}>
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-1.5" style={{ backgroundColor: secondary }} />
      <div className="relative mx-auto flex max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 lg:flex-row lg:items-end lg:py-10">
        <div className="flex min-w-0 flex-1 items-center gap-5 sm:gap-7">
          <span className="flex size-24 shrink-0 items-center justify-center rounded-full bg-white shadow-[0_8px_28px_-8px_rgb(0_0_0/0.5)] sm:size-32">
            <TeamLogo team={team} size={72} className="sm:hidden" />
            <TeamLogo team={team} size={96} className="hidden sm:block" />
          </span>
          <div className="min-w-0">
            <p className="text-base font-medium opacity-85 sm:text-lg">{team.city}</p>
            <h1 className="font-display text-4xl leading-[0.9] font-extrabold uppercase sm:text-6xl">{team.name}</h1>
            {p?.clinched && <p className="mt-2 inline-block rounded-sm bg-white/20 px-2 py-0.5 text-xs font-bold" title={p.clinched.title}>{p.clinched.title}</p>}
          </div>
        </div>
        {facts.length > 0 && (
          <dl className="flex flex-wrap gap-x-8 gap-y-3 lg:pb-1">
            {facts.map(f => (
              <div key={f.label}>
                <dt className="text-xs font-semibold opacity-75">{f.label}</dt>
                <dd className="score text-3xl sm:text-4xl">{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="relative mx-auto max-w-7xl px-4 pb-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <FollowButton site={site} teamId={team.id} />
          {tickets && (
            <a href={tickets} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded bg-accent px-3 text-sm font-semibold text-accent-contrast shadow-sm hover:brightness-110">
              <Ticket className="size-4" aria-hidden /> Tickets
            </a>
          )}
          {siteUrl && !sameHost(siteUrl, website) && (
            <a href={siteUrl} className="inline-flex h-9 items-center gap-1.5 rounded bg-white/15 px-3 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/25">
              <LayoutTemplate className="size-4" aria-hidden /> Team site
            </a>
          )}
          {website && (
            <a href={website} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded bg-white/15 px-3 text-sm font-semibold ring-1 ring-inset ring-white/25 hover:bg-white/25">
              <Globe className="size-4" aria-hidden /> Website
            </a>
          )}
          {social.map(([k, v]) => (
            <a key={k} href={v!} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded px-2.5 text-sm font-semibold opacity-85 hover:bg-white/15 hover:opacity-100">
              {SOCIAL_LABEL[k] || k}
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}

function sameHost(a: string, b: string | null): boolean {
  if (!b) return false;
  try {
    return new URL(a).host.replace(/^www\./, '') === new URL(b).host.replace(/^www\./, '');
  } catch {
    return false;
  }
}

export function UpcomingRow({ g, teamId, href: link }: { g: ScheduleGame; teamId: number; href: string }) {
  const homeSide = g.homeTeamId === teamId;
  const opp = homeSide ? g.away : g.home;
  return (
    <li>
      <Link href={link} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
        <span className="w-24 shrink-0 text-sm text-slate-500">{formatDay(g.date, 'short')}</span>
        <span className="w-6 shrink-0 text-xs font-semibold uppercase text-slate-400">{homeSide ? 'vs' : '@'}</span>
        <TeamLogo team={opp} size={24} />
        <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{opp.city} {opp.name}</span>
        <span className="shrink-0 text-sm text-slate-600">{g.status === 'scheduled' ? formatTime(g.time) : g.status}</span>
      </Link>
    </li>
  );
}

function LeaderLine({ label, name, photoKey, href: link, value, sub }: { label: string; name: string; photoKey: string | null; href: string; value: string; sub?: string }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <Avatar name={name} photoKey={photoKey} size={36} />
      <div className="min-w-0 flex-1">
        <p className="eyebrow">{label}</p>
        <Link href={link} className="block truncate font-medium text-slate-900 hover:text-brand hover:underline">{name}</Link>
        {sub && <p className="text-xs text-slate-500">{sub}</p>}
      </div>
      <span className="score text-2xl text-slate-900">{value}</span>
    </li>
  );
}

export function LeadersCard({ data, playerHref, stats }: { data: TeamPageData; playerHref: (id: number) => string; stats: PlayerStatSettings }) {
  const { points, goals, assists, goalie } = data.leaders;
  const pm = statShown(stats, 'skater', 'pm') ? data.leaders.plusMinus : null;
  const gaa = statShown(stats, 'goalie', 'gaa');
  const sv = statShown(stats, 'goalie', 'svPct');
  if (!points && !goalie) return null;
  return (
    <Card>
      <CardHeader title="Team leaders" />
      <ul className="divide-y divide-slate-100 px-5">
        {points && <LeaderLine label="Points" name={points.player.name} photoKey={points.player.photoKey} href={playerHref(points.playerId)} value={String(points.pts)} sub={`${points.g} G · ${points.a} A · ${points.gp} GP`} />}
        {goals && <LeaderLine label="Goals" name={goals.player.name} photoKey={goals.player.photoKey} href={playerHref(goals.playerId)} value={String(goals.g)} />}
        {assists && <LeaderLine label="Assists" name={assists.player.name} photoKey={assists.player.photoKey} href={playerHref(assists.playerId)} value={String(assists.a)} />}
        {pm && <LeaderLine label="Plus/minus" name={pm.player.name} photoKey={pm.player.photoKey} href={playerHref(pm.playerId)} value={plusMinus(pm.pm)} />}
        {goalie && (
          <LeaderLine
            label="Goaltending"
            name={goalie.player.name}
            photoKey={goalie.player.photoKey}
            href={playerHref(goalie.playerId)}
            value={gaa ? fixed(goalie.gaa, 2) : String(goalie.w)}
            sub={`${goalie.w}-${goalie.l}-${goalie.otl + goalie.sol}${sv ? ` · ${pct(goalie.svPct)} SV%` : ''} · ${gaa ? 'GAA' : 'wins'}`}
          />
        )}
      </ul>
    </Card>
  );
}

function TeamStatsCard({ data, all }: { data: TeamPageData; all: Awaited<ReturnType<typeof teamStatsFor>> }) {
  const t = data.teamStats;
  if (!t || !t.gp) return null;
  const rank = (val: (r: (typeof all)[number]) => number | null, low = false) => {
    const mine = val(t);
    if (mine == null) return null;
    return 1 + all.filter(r => r.gp > 0 && val(r) != null && (low ? val(r)! < mine : val(r)! > mine)).length;
  };
  const items: { label: string; value: string; rank: number | null }[] = [
    { label: 'Goals for / game', value: fixed(t.gfpg, 2), rank: rank(r => r.gfpg) },
    { label: 'Goals against / game', value: fixed(t.gapg, 2), rank: rank(r => r.gapg, true) },
    { label: 'Power play', value: t.ppPct == null ? '-' : `${(t.ppPct * 100).toFixed(1)}%`, rank: rank(r => r.ppPct) },
    { label: 'Penalty kill', value: t.pkPct == null ? '-' : `${(t.pkPct * 100).toFixed(1)}%`, rank: rank(r => r.pkPct) },
    ...(t.sf > 0 ? [{ label: 'Shots / game', value: fixed(t.sfpg, 1), rank: rank(r => (r.sf > 0 ? r.sfpg : null)) }] : []),
    { label: 'Penalty minutes / game', value: fixed(t.pimpg, 1), rank: rank(r => r.pimpg, true) },
  ];
  const teams = all.filter(r => r.gp > 0).length;
  return (
    <Card>
      <CardHeader title="Team stats" subtitle={`League rank of ${teams}`} />
      <dl className="grid grid-cols-2 gap-px bg-slate-100">
        {items.map(i => (
          <div key={i.label} className="bg-white px-4 py-3">
            <dt className="text-xs text-slate-500">{i.label}</dt>
            <dd className="mt-0.5 flex items-baseline justify-between gap-2">
              <span className="score text-xl text-slate-900">{i.value}</span>
              {i.rank != null && <span className="text-xs font-semibold text-slate-500">{ordinal(i.rank)}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

const GROUPS = [
  { key: 'F', title: 'Forwards', test: (p: string) => p !== 'D' && p !== 'G' },
  { key: 'D', title: 'Defence', test: (p: string) => p === 'D' },
  { key: 'G', title: 'Goalies', test: (p: string) => p === 'G' },
];

export function RosterTab({ data, playerHref, seasonName }: { data: TeamPageData; playerHref: (id: number) => string; seasonName: string }) {
  if (!data.roster.length) return <Empty title="No roster yet">The {seasonName} roster appears here once the team submits it.</Empty>;
  return (
    <div className="space-y-6">
      {GROUPS.map(grp => {
        const list = data.roster.filter(r => grp.test(r.player.position));
        if (!list.length) return null;
        const goalies = grp.key === 'G';
        const columns: SortColumn[] = [
          { key: 'player', label: <><span className="inline-block w-9">#</span>Player</>, title: 'Name', num: false, sticky: true },
          { key: 'pos', label: 'Pos', title: 'Position', num: false },
          { key: 'hand', label: goalies ? 'C' : 'S', title: goalies ? 'Catches' : 'Shoots', num: false },
          { key: 'ht', label: 'Ht', title: 'Height', num: false },
          { key: 'wt', label: 'Wt', title: 'Weight' },
          { key: 'age', label: 'Age', title: 'Age', lowFirst: true },
          { key: 'home', label: 'Hometown', title: 'Hometown', num: false, className: 'max-w-48 truncate' },
          { key: 'gp', label: 'GP', title: 'Games played' },
          ...(goalies
            ? [
              { key: 'w', label: 'W', title: 'Wins' },
              { key: 'gaa', label: 'GAA', title: 'Goals-against average', lowFirst: true },
              { key: 'sv', label: 'SV%', title: 'Save percentage' },
            ]
            : [
              { key: 'g', label: 'G', title: 'Goals' },
              { key: 'a', label: 'A', title: 'Assists' },
              { key: 'pts', label: 'PTS', title: 'Points' },
              { key: 'pm', label: '+/-', title: 'Plus/minus' },
              { key: 'pim', label: 'PIM', title: 'Penalty minutes' },
            ]),
        ];
        const rows: SortRow[] = list.map(r => {
          const p = r.player;
          const sk = data.skaterById.get(p.id);
          const gs = data.goalieById.get(p.id);
          const age = ageOn(p.birthdate);
          const born = p.birthdate ? Date.parse(p.birthdate) : Number.NaN;
          return {
            key: r.rosterId,
            cells: [
              <span key="p" className="flex items-center">
                <span className="w-9 shrink-0 font-display text-lg font-bold tabular-nums text-slate-400">{r.number ?? ''}</span>
                <PlayerCell player={p} href={playerHref(p.id)} letter={r.letter} rookie={r.rookie} />
                <RosterStatus status={r.status} />
                {data.suspended.has(p.id) && <SuspTag className="ml-1.5" />}
              </span>,
              <span key="pos" title={posName(p.position)}>{p.position}</span>,
              p.shoots ?? '',
              p.height ?? '',
              p.weight ?? '',
              <span key="age" title={p.birthdate ? `Born ${formatDay(p.birthdate, 'long')}` : undefined}>{age ?? ''}</span>,
              p.hometown ?? '',
              goalies ? gs?.gp ?? 0 : sk?.gp ?? 0,
              ...(goalies
                ? [gs?.w ?? 0, gs ? fixed(gs.gaa, 2) : '-', gs ? pct(gs.svPct) : '-']
                : [sk?.g ?? 0, sk?.a ?? 0, <span key="pts" className="font-semibold text-slate-900">{sk?.pts ?? 0}</span>, sk ? plusMinus(sk.pm) : 0, sk?.pim ?? 0]),
            ],
            values: [
              `${p.lastName} ${p.firstName}`,
              p.position,
              p.shoots,
              heightValue(p.height),
              p.weight,
              // younger first: a later birthday sorts lower
              Number.isNaN(born) ? null : -born,
              p.hometown,
              goalies ? gs?.gp ?? 0 : sk?.gp ?? 0,
              ...(goalies
                ? [gs?.w ?? 0, gs?.gaa ?? null, gs?.svPct ?? null]
                : [sk?.g ?? 0, sk?.a ?? 0, sk?.pts ?? 0, sk?.pm ?? 0, sk?.pim ?? 0]),
            ],
          };
        });
        return (
          <Card key={grp.key}>
            <CardHeader title={grp.title} subtitle={`${list.length} ${list.length === 1 ? 'player' : 'players'}`} />
            <SortableTable columns={columns} rows={rows} caption={`${grp.title}, ${seasonName}`} />
          </Card>
        );
      })}
      <p className="text-xs text-slate-500">
        <span className="font-semibold text-accent">C</span> captain · <span className="font-semibold text-accent">A</span> assistant captain · <span className="font-semibold">R</span> rookie · <span className="font-semibold">AP</span> affiliate player. Stats are for the {seasonName} regular season. Click a heading to sort.
      </p>
    </div>
  );
}

export function ScheduleTab({ site, team, data, base, seasonParam, typeParam, gameHref, teamHref, onTeamSite }: {
  site: Site; team: TeamRow; data: TeamPageData; base: string; seasonParam: number | null; typeParam: string; gameHref: (id: number) => string;
  /** where an opponent's name goes (the team's page on the league's site) */
  teamHref?: (slug: string) => string;
  /** on the team's own site: its schedule page takes no ?tab= */
  onTeamSite?: boolean;
}) {
  const types = [...new Set(data.schedule.map(g => g.gameType))];
  const type = types.includes(typeParam) ? typeParam : '';
  const list = type ? data.schedule.filter(g => g.gameType === type) : data.schedule;
  const label: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };
  const pill = (t: string) => `${base}${qs({ tab: onTeamSite ? null : 'schedule', season: seasonParam, type: t || null })}`;
  const oppHref = teamHref ?? ((slug: string) => href(site, `/teams/${slug}`));
  const ics = `/api/v2/leagues/${site.league.slug}/calendar.ics${qs({ team: team.slug })}`;
  // the running record, for regular-season games
  const rec = { w: 0, l: 0, o: 0, t: 0 };
  let month = '';
  const rows: ReactNode[] = [];
  for (const g of list) {
    const m = g.date.slice(0, 7);
    if (m !== month) {
      month = m;
      rows.push(
        <tr key={`m${m}`}>
          <td colSpan={6} className="sticky-col !bg-slate-50 !py-1.5 font-display text-sm font-bold uppercase tracking-wide text-slate-600">
            {MONTHS_LONG[Number(m.slice(5, 7)) - 1]} {m.slice(0, 4)}
          </td>
        </tr>,
      );
    }
    const homeSide = g.homeTeamId === team.id;
    const opp = homeSide ? g.away : g.home;
    const us = homeSide ? g.homeScore : g.awayScore;
    const them = homeSide ? g.awayScore : g.homeScore;
    let result: ReactNode;
    let record = '';
    if (g.status === 'final') {
      const out = us > them ? 'W' : us < them ? 'L' : 'T';
      if (g.gameType === 'regular') {
        if (out === 'W') rec.w++;
        else if (out === 'T') rec.t++;
        else if (g.finalType === 'OT' || g.finalType === 'SO') rec.o++;
        else rec.l++;
        record = `${rec.w}-${rec.l}-${rec.o}${rec.t ? `-${rec.t}` : ''}`;
      }
      result = (
        <span className="inline-flex items-center gap-1.5">
          <span className={cx('inline-flex w-5 justify-center rounded text-xs font-bold', out === 'W' ? 'bg-emerald-100 text-emerald-800' : out === 'L' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700')}>{out}</span>
          <span className="font-semibold tabular-nums text-slate-900">{us}–{them}</span>
          {(g.finalType === 'OT' || g.finalType === 'SO') && <span className="text-xs text-slate-500">{g.finalType}</span>}
        </span>
      );
    } else if (g.status === 'live') {
      result = <span className="font-semibold text-live">Live · {us}–{them}</span>;
    } else if (g.status === 'postponed' || g.status === 'cancelled') {
      result = <span className="font-medium text-amber-700">{g.status === 'postponed' ? 'Postponed' : 'Cancelled'}</span>;
    } else {
      result = <span className="text-slate-700">{formatTime(g.time)}{g.ifNecessary ? ' · if necessary' : ''}</span>;
    }
    rows.push(
      <tr key={g.id}>
        <td className="sticky-col !pl-4 text-slate-600">{formatDay(g.date, 'short')}</td>
        <td>
          <span className="flex items-center gap-2">
            <span className="w-5 text-xs font-semibold uppercase text-slate-400">{homeSide ? 'vs' : '@'}</span>
            <TeamCell team={opp} href={oppHref(opp.slug)} />
          </span>
        </td>
        <td><Link href={gameHref(g.id)} className="hover:underline">{result}</Link></td>
        <td className="num text-slate-500">{record}</td>
        <td className="hidden text-slate-500 md:table-cell">{g.venueName ?? ''}</td>
        <td className="text-xs">
          {g.gameType === 'playoff' && <Badge tone="accent">Playoffs</Badge>}
          {g.gameType === 'exhibition' && <Badge>Exhibition</Badge>}
        </td>
      </tr>,
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {types.length > 1 ? (
          <PillLinks items={[{ href: pill(''), label: 'All games', active: !type }, ...types.map(t => ({ href: pill(t), label: label[t] || t, active: type === t }))]} />
        ) : <span />}
        <a href={ics} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
          <CalendarPlus className="size-4" aria-hidden /> Add to calendar
        </a>
      </div>
      {list.length ? (
        <Card>
          <div className="overflow-x-auto">
            <table className="data-table">
              <caption className="sr-only">{team.city} {team.name} schedule and results</caption>
              <thead>
                <tr>
                  <th scope="col" className="sticky-col !pl-4">Date</th>
                  <th scope="col">Opponent</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="num" title="Record after the game (regular season)">Record</th>
                  <th scope="col" className="hidden md:table-cell">Arena</th>
                  <th scope="col"><span className="sr-only">Type</span></th>
                </tr>
              </thead>
              <tbody>{rows}</tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Empty title="No games scheduled">The schedule appears here once the league publishes it.</Empty>
      )}
    </div>
  );
}

export function StatsTab({ data, playerHref, seasonName, stats }: { data: TeamPageData; playerHref: (id: number) => string; seasonName: string; stats: PlayerStatSettings }) {
  if (!data.skaters.length && !data.goalies.length) {
    return <Empty title="No stats yet">Player stats for {seasonName} appear here after the team's first game.</Empty>;
  }
  return (
    <div className="space-y-6">
      {data.skaters.length > 0 && (
        <Card>
          <CardHeader title="Skaters" subtitle={`${seasonName} regular season`} />
          <StatTable
            rows={data.skaters}
            columns={visibleColumns(SKATER_COLUMNS, data.skaters, stats.skater)}
            rowKey={r => r.playerId}
            caption="Skater stats"
            clientSort
            first={{ label: 'Player', className: 'min-w-52', sortValue: r => r.lastName, cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} letter={r.letter} rookie={r.rookie} sub={`${r.number ? `#${r.number} · ` : ''}${r.position}`} /> }}
          />
        </Card>
      )}
      {data.goalies.length > 0 && (
        <Card>
          <CardHeader title="Goalies" subtitle={`${seasonName} regular season`} />
          <StatTable
            rows={data.goalies}
            columns={visibleColumns(GOALIE_COLUMNS, data.goalies, stats.goalie)}
            rowKey={r => r.playerId}
            caption="Goalie stats"
            clientSort
            first={{ label: 'Player', className: 'min-w-52', sortValue: r => r.lastName, cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} sub={r.number ? `#${r.number}` : undefined} /> }}
          />
        </Card>
      )}
    </div>
  );
}
