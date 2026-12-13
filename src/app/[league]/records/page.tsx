// The league's record book: career leaders, the best seasons and the best games, for players,
// goalies and teams, regular season or playoffs (?type=playoff).
import type { Metadata } from 'next';
import Link from 'next/link';
import { and, eq } from 'drizzle-orm';
import { Trophy } from 'lucide-react';
import { db } from '@/db';
import { games } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm } from '@/components/site/Filters';
import { MilestoneList } from '@/components/site/Milestones';
import { Page, SectionTitle } from '@/components/site/Section';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatDay } from '@/lib/dates';
import { href, type Site } from '@/lib/leagues';
import { one, siteOr404 } from '@/lib/site/params';
import { latestMilestones } from '@/lib/site/milestones';
import { recordBook, type RecordEntry, type RecordList } from '@/lib/site/records';

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/records'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const playoffs = one((await searchParams).type) === 'playoff';
  return {
    title: playoffs ? 'Playoff records' : 'Records',
    description: `The ${site.league.name} record book: career leaders and the best seasons and games by players, goalies and teams.`,
  };
}

async function hasPlayoffGames(leagueId: number): Promise<boolean> {
  const [row] = await db.select({ id: games.id }).from(games)
    .where(and(eq(games.leagueId, leagueId), eq(games.gameType, 'playoff'), eq(games.status, 'final'))).limit(1);
  return !!row;
}

export default async function RecordsPage({ params, searchParams }: PageProps<'/[league]/records'>) {
  const site = await siteOr404((await params).league);
  const { league } = site;
  const playoffsAsked = one((await searchParams).type) === 'playoff';
  const withPlayoffs = await hasPlayoffGames(league.id);
  const type = playoffsAsked && withPlayoffs ? 'playoff' : 'regular';
  const [book, milestones] = await Promise.all([recordBook(league, type), latestMilestones(league, 10)]);
  const what = type === 'playoff' ? 'Playoffs' : 'Regular season';

  return (
    <Page>
      <PageHeader
        title="Records"
        subtitle={book.games
          ? `${what} · ${book.seasons} season${book.seasons === 1 ? '' : 's'}, ${book.games} game${book.games === 1 ? '' : 's'}${book.through ? ` through ${formatDay(book.through, 'long')}` : ''}`
          : what}
        actions={withPlayoffs ? (
          <FilterForm action={href(site, '/records')}>
            <AutoSelect key={`t${type}`} label="Games" name="type" defaultValue={type === 'regular' ? '' : type}>
              <option value="">Regular season</option>
              <option value="playoff">Playoffs</option>
            </AutoSelect>
          </FilterForm>
        ) : undefined}
      />

      {!book.games ? (
        <Empty icon={<Trophy />} title="No records yet">The record book fills in as games are played.</Empty>
      ) : (
        <div className="space-y-10">
          <section aria-labelledby="career">
            <SectionTitle id="career" title="Career" />
            <Lists site={site} lists={[...book.career, ...book.careerGoalies]} />
          </section>
          <section aria-labelledby="season">
            <SectionTitle id="season" title="Single season" />
            <Lists site={site} lists={[...book.season, ...book.seasonGoalies]} />
          </section>
          {book.teamSeason.length > 0 && (
            <section aria-labelledby="teams">
              <SectionTitle id="teams" title={type === 'playoff' ? 'Teams' : 'Teams, single season'} />
              <Lists site={site} lists={book.teamSeason} />
            </section>
          )}
          <section aria-labelledby="game">
            <SectionTitle id="game" title="Single game" />
            <Lists site={site} lists={book.game} />
          </section>
          {milestones.length > 0 && (
            <section aria-labelledby="milestones">
              <SectionTitle id="milestones" title="Latest milestones" />
              <Card className="max-w-2xl">
                <MilestoneList items={milestones} playerHref={pid => href(site, `/players/${pid}`)} gameHref={gid => href(site, `/games/${gid}`)} showGame />
              </Card>
            </section>
          )}
        </div>
      )}
    </Page>
  );
}

function Lists({ site, lists }: { site: Site; lists: RecordList[] }) {
  const shown = lists.filter(l => l.entries.length);
  if (!shown.length) return <p className="text-sm text-slate-500">Nothing here yet.</p>;
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {shown.map(l => <RecordCard key={l.key + l.title} site={site} list={l} />)}
    </div>
  );
}

function RecordCard({ site, list }: { site: Site; list: RecordList }) {
  return (
    <Card className="flex flex-col">
      <div className="border-b border-slate-100 px-4 py-3">
        <h3 className="eyebrow">{list.title}</h3>
        {list.note && <p className="mt-0.5 text-xs text-slate-400">{list.note}</p>}
      </div>
      <ol className="divide-y divide-slate-100">
        {list.entries.map((e, i) => {
          const place = list.entries.findIndex(x => x.value === e.value) + 1;
          return <Row key={i} site={site} e={e} place={place} tie={place !== i + 1} />;
        })}
      </ol>
    </Card>
  );
}

function Row({ site, e, place, tie }: { site: Site; e: RecordEntry; place: number; tie: boolean }) {
  const name = e.player ? e.player.name : `${e.team.city ? `${e.team.city} ` : ''}${e.team.name}`;
  const nameHref = e.player ? href(site, `/players/${e.player.id}`) : href(site, `/teams/${e.team.slug}`);
  const sub = e.gameId
    ? (
      <Link href={href(site, `/games/${e.gameId}`)} className="hover:underline">
        {formatDay(e.date, 'medium')} vs {e.opponent?.abbr ?? 'opponent'}
      </Link>
    )
    : [e.player ? e.team.abbr : null, e.season ? `${e.season}${e.soFar ? ' (so far)' : ''}` : null, e.detail].filter(Boolean).join(' · ');
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className={`w-5 shrink-0 text-right text-xs tabular-nums ${tie ? 'text-slate-300' : 'text-slate-400'}`}>{tie ? '=' : place}</span>
      <TeamLogo team={e.team} size={22} />
      <div className="min-w-0 flex-1">
        <Link href={nameHref} className="block truncate text-sm font-semibold text-slate-900 hover:underline">{name}</Link>
        <p className="truncate text-xs text-slate-500">{sub}</p>
      </div>
      <span className="score shrink-0 text-xl text-slate-900">{e.shown}</span>
    </li>
  );
}
