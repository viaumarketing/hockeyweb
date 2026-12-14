// A new ballot: its title, address, groups and rules. Players for a listed ballot are chosen once
// it's saved.
import type { Metadata } from 'next';
import { Card, CardBody } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { listSeasons } from '@/lib/leagues';
import { contentOffice } from '@/lib/people/context';
import { leagueDivisions } from '@/lib/site/ballots';
import { createBallot } from '../actions';
import { BallotForm } from '../BallotForm';

export const metadata: Metadata = { title: 'New ballot' };

export default async function NewBallotPage({ params }: PageProps<'/office/[league]/voting/new'>) {
  const o = await contentOffice((await params).league);
  const [seasons, divisions] = await Promise.all([listSeasons(o.league.id), leagueDivisions(o.league.id)]);
  return (
    <>
      <PageHeader title="New ballot" crumbs={[{ href: `${o.base}/voting`, label: 'Fan voting' }, { label: 'New ballot' }]}
        subtitle="Groups of players fans pick from: an all-star team starts with 3 forwards, 2 defence and a goalie." />
      <Card className="max-w-3xl">
        <CardBody>
          <BallotForm action={createBallot.bind(null, o.league.slug)} ballot={null} seasons={seasons.map(s => ({ id: s.id, name: s.name, isCurrent: s.isCurrent }))}
            divisions={divisions} prefix={`/${o.league.slug}/vote/`} locked={false} submit="Create the ballot" tzName={o.league.timezone} />
        </CardBody>
      </Card>
    </>
  );
}
