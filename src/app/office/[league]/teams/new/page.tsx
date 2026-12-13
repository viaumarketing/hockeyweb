import { asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { venues } from '@/db/schema';
import { TeamForm } from '@/components/office/TeamForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { officeAdmin } from '@/lib/office/context';
import { createTeam } from '../actions';

export const metadata = { title: 'New team' };

export default async function NewTeamPage({ params }: PageProps<'/office/[league]/teams/new'>) {
  const slug = (await params).league;
  const o = await officeAdmin(slug);
  const venueRows = await db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name));
  return (
    <>
      <PageHeader crumbs={[{ href: `${o.base}/teams`, label: 'Teams' }, { label: 'New team' }]} title="New team" />
      <TeamForm action={createTeam.bind(null, slug)} venues={venueRows} isAdmin submitLabel="Add the team" />
    </>
  );
}
