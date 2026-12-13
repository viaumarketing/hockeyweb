import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { newsOffice } from '@/lib/people/context';
import { StoryForm } from '../StoryForm';

export const metadata: Metadata = { title: 'Write a story' };

export default async function NewStoryPage({ params }: PageProps<'/office/[league]/news/new'>) {
  const o = await newsOffice((await params).league);
  return (
    <>
      <PageHeader title="Write a story" crumbs={[{ href: `${o.base}/news`, label: 'News' }, { label: 'New story' }]} />
      <StoryForm o={o} story={null} />
    </>
  );
}
