// A team's roster on its own website, as photo cards or a table with stats. Only team sites have
// this page; a league's rosters are on each team's page.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { TeamSiteRoster } from '@/components/site/teamsite/TeamSitePages';
import { siteOr404 } from '@/lib/site/params';

export const metadata: Metadata = { title: 'Roster' };

export default async function RosterPage({ params, searchParams }: PageProps<'/[league]/roster'>) {
  const site = await siteOr404((await params).league);
  if (!site.teamId) notFound();
  return <TeamSiteRoster site={site} sp={await searchParams} />;
}
