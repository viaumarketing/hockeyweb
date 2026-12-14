// Edit a page: its text, French version, address, status and place in the menu; or delete it.
import type { Metadata } from 'next';
import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { ExternalLink, Eye, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { teams, users } from '@/db/schema';
import { formatStamp } from '@/lib/dates';
import { contentOffice, idOf } from '@/lib/people/context';
import { officePage } from '@/lib/site/pages';
import { leagueUrl, teamSiteUrls } from '@/lib/site/teamsite';
import { deletePage } from '../actions';
import { PageForm } from '../PageForm';

export const metadata: Metadata = { title: 'Edit a page' };

export default async function EditPagePage({ params }: PageProps<'/office/[league]/pages/[id]'>) {
  const { league: slug, id: raw } = await params;
  const o = await contentOffice(slug);
  const id = idOf(raw);
  const page = id ? await officePage(o.league.id, id) : null;
  if (!page) notFound();
  const [team] = page.teamId ? await db.select({ id: teams.id, slug: teams.slug, city: teams.city, name: teams.name }).from(teams)
    .where(and(eq(teams.id, page.teamId), eq(teams.leagueId, o.league.id))).limit(1) : [];
  const [by] = page.updatedBy ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, page.updatedBy)).limit(1) : [];
  const address = team ? (await teamSiteUrls(o.league)).get(team.id)?.url ?? '' : await leagueUrl(o.league);
  const siteName = team ? `${team.city} ${team.name}`.trim() : o.league.name;
  // on the platform's own address, where the office is signed in (a draft shows as a preview)
  const view = `${team ? `/${o.league.slug}/sites/${team.slug}` : `/${o.league.slug}`}/p/${page.slug}`;
  const short = page.title.length > 48 ? `${page.title.slice(0, 46)}…` : page.title;
  return (
    <>
      <PageHeader
        title="Edit the page"
        crumbs={[{ href: `${o.base}/pages${team ? `?site=${team.id}` : ''}`, label: 'Pages & menu' }, { label: short }]}
        subtitle={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            {page.status === 'published' ? <Badge tone="green">Published</Badge> : <Badge>Draft</Badge>}
            <span className="text-slate-500">
              {siteName} · changed {formatStamp(page.updatedAt, o.league.timezone)}{by ? ` by ${by.name || by.email}` : ''}
            </span>
          </span>
        }
        actions={page.status === 'published'
          ? <ButtonLink href={view} target="_blank" variant="secondary" size="sm" icon={<ExternalLink className="size-4" />}>View on the website</ButtonLink>
          : <ButtonLink href={view} target="_blank" variant="secondary" size="sm" icon={<Eye className="size-4" />}>Preview</ButtonLink>}
      />
      <PageForm o={o} page={page} teamId={page.teamId} siteName={team ? `${siteName} (team website)` : `${siteName} (league website)`} address={address} />
      <form action={deletePage.bind(null, o.league.slug, page.id)} className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3">
        <p className="text-sm text-red-900">Deleting a page takes it off the website and its menu for good. To take it down for now, make it a draft.</p>
        <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete the page “${page.title}” for good?`}>Delete the page</SubmitButton>
      </form>
    </>
  );
}
