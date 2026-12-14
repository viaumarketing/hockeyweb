// A team's roster on its own website, as photo cards or a table with stats. Only team sites have
// this page; a league's rosters are on each team's page.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { TeamSiteRoster } from '@/components/site/teamsite/TeamSitePages';
import { siteT } from '@/lib/i18n/server';
import { siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/roster'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: (await siteT(site.league))('Roster') };
}

export default async function RosterPage({ params, searchParams }: PageProps<'/[league]/roster'>) {
  const site = await siteOr404((await params).league);
  if (!site.teamId) notFound();
  return <TeamSiteRoster site={site} sp={await searchParams} />;
}
