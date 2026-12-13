import { asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { teams, venues } from '@/db/schema';
import { GameForm } from '@/components/office/GameForm';
import { Card, CardBody } from '@/components/ui/Card';
import { ButtonLink } from '@/components/ui/Button';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { isIsoDay, todayIn } from '@/lib/dates';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, officeSeason, qs, toId } from '@/lib/office/context';
import { parseClock } from '@/lib/office/parse';
import { addGame } from '../actions';
import { leagueCameras } from '@/lib/video/state';

export const metadata = { title: 'Add a game' };

const safeClock = (v: string) => {
  try {
    return parseClock(v) ?? '';
  } catch {
    return '';
  }
};

export default async function NewGamePage({ params, searchParams }: PageProps<'/office/[league]/games/new'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const [season, seasons, teamRows, venueRows, cameraRows] = await Promise.all([
    officeSeason(o, sp.season),
    listSeasons(o.league.id),
    db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams)
      .where(eq(teams.leagueId, o.league.id)).orderBy(asc(teams.city), asc(teams.name)),
    db.select({ id: venues.id, name: venues.name, city: venues.city }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
    leagueCameras(o.league.id),
  ]);
  const b = o.base;
  const crumbs = [{ href: `${b}/games`, label: 'Games' }, { label: 'Add a game' }];

  if (!season || teamRows.filter(t => t.active).length < 2) {
    return (
      <>
        <PageHeader title="Add a game" crumbs={crumbs} />
        <Empty
          title={!season ? 'Create a season first' : 'Add at least two teams first'}
          action={<ButtonLink href={!season ? `${b}/seasons` : `${b}/teams/new`}>{!season ? 'Seasons' : 'Add a team'}</ButtonLink>}
        >
          A game needs a season and two teams.
        </Empty>
      </>
    );
  }

  const type = ['regular', 'playoff', 'exhibition'].includes(qs(sp.type)) ? qs(sp.type) : 'regular';
  const date = isIsoDay(qs(sp.date)) ? qs(sp.date) : todayIn(o.league.timezone);
  const home = toId(sp.home);
  const away = toId(sp.away);

  return (
    <>
      <PageHeader
        title="Add a game"
        crumbs={crumbs}
        subtitle="One game at a time. For a whole season, use the schedule builder or import a spreadsheet."
        actions={<ButtonLink href={`${b}/schedule?season=${season.id}`} variant="secondary" size="sm">Schedule builder</ButtonLink>}
      />
      <Card className="max-w-3xl">
        <CardBody>
          <GameForm
            action={addGame.bind(null, slug)}
            values={{
              seasonId: season.id, gameType: type, gameNumber: null, date, time: safeClock(qs(sp.time)),
              homeTeamId: home, awayTeamId: away, venueId: null, venueName: null, notes: null, streamUrl: null,
            }}
            seasons={seasons}
            teams={teamRows}
            venues={venueRows}
            cameras={cameraRows.map(c => ({ id: c.id, name: c.name }))}
            submitLabel="Add game"
            another
          />
        </CardBody>
      </Card>
    </>
  );
}
