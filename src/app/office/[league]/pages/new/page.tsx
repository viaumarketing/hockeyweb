// A new page, for the league's website or a team's (?site=<team id>).
import type { Metadata } from 'next';
import { and, eq } from 'drizzle-orm';
import { PageHeader } from '@/components/ui/PageHeader';
import { db } from '@/db';
import { teams } from '@/db/schema';
import { contentOffice, idOf } from '@/lib/people/context';
import { leagueUrl, teamSiteUrls } from '@/lib/site/teamsite';
import { PageForm } from '../PageForm';

export const metadata: Metadata = { title: 'New page' };

export default async function NewPagePage({ params, searchParams }: PageProps<'/office/[league]/pages/new'>) {
  const o = await contentOffice((await params).league);
  const asked = idOf((await searchParams).site);
  const [team] = asked ? await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
    .where(and(eq(teams.id, asked), eq(teams.leagueId, o.league.id))).limit(1) : [];
  const address = team ? (await teamSiteUrls(o.league)).get(team.id)?.url ?? '' : await leagueUrl(o.league);
  const siteName = team ? `${team.city} ${team.name}`.trim() : o.league.name;
  return (
    <>
      <PageHeader
        title="New page"
        crumbs={[{ href: `${o.base}/pages${team ? `?site=${team.id}` : ''}`, label: 'Pages & menu' }, { label: 'New page' }]}
        subtitle={team ? `For the team website of the ${siteName}.` : `For the ${siteName} website.`}
      />
      <PageForm o={o} page={null} teamId={team?.id ?? null} siteName={team ? `${siteName} (team website)` : `${siteName} (league website)`} address={address} />
    </>
  );
}
