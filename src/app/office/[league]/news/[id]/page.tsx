import type { Metadata } from 'next';
import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { ExternalLink, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { news, users } from '@/db/schema';
import { canEditNews } from '@/lib/auth/permissions';
import { formatStamp } from '@/lib/dates';
import { idOf, newsOffice } from '@/lib/people/context';
import { newsState } from '@/lib/people/news-status';
import { deleteStory } from '../actions';
import { StoryForm } from '../StoryForm';

export const metadata: Metadata = { title: 'Edit a story' };

export default async function StoryPage({ params }: PageProps<'/office/[league]/news/[id]'>) {
  const { league: slug, id: raw } = await params;
  const o = await newsOffice(slug);
  const id = idOf(raw);
  const [story] = id ? await db.select().from(news).where(and(eq(news.id, id), eq(news.leagueId, o.league.id))).limit(1) : [];
  if (!story) notFound();
  const editable = canEditNews(o.viewer, o.league.id, story.teamId);
  const [by] = story.createdBy ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, story.createdBy)).limit(1) : [];
  const st = newsState(story);
  return (
    <>
      <PageHeader
        title={story.kind === 'recap' ? 'Edit the recap' : 'Edit the story'}
        crumbs={[{ href: `${o.base}/news`, label: 'News' }, { label: story.title.length > 48 ? `${story.title.slice(0, 46)}…` : story.title }]}
        subtitle={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            {st === 'draft' && <Badge>Draft</Badge>}
            {st === 'scheduled' && <Badge tone="amber">Goes live {formatStamp(story.publishedAt, o.league.timezone)}</Badge>}
            {st === 'published' && <Badge tone="green">Published {formatStamp(story.publishedAt, o.league.timezone)}</Badge>}
            <span className="text-slate-500">Written by {by ? by.name || by.email : 'the platform'} · changed {formatStamp(story.updatedAt, o.league.timezone)}</span>
          </span>
        }
        actions={st === 'published' ? <ButtonLink href={`/${o.league.slug}/news/${story.slug}`} target="_blank" variant="secondary" size="sm" icon={<ExternalLink className="size-4" />}>View on the site</ButtonLink> : undefined}
      />
      {editable ? (
        <>
          <StoryForm o={o} story={story} />
          <form action={deleteStory.bind(null, o.league.slug, story.id)} className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3">
            <p className="text-sm text-red-900">Deleting a story takes it off the site for good. To take it down for now, make it a draft.</p>
            <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete “${story.title}” for good?`}>Delete the story</SubmitButton>
          </form>
        </>
      ) : (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">This story belongs to the league office: only admins and editors can change it.</p>
      )}
    </>
  );
}
