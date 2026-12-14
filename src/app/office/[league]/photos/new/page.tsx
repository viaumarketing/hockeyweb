// A new album: its details first (?game=<id> picks its game), then its photos on the album's page.
import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { contentOffice, idOf } from '@/lib/people/context';
import { AlbumForm } from '../AlbumForm';

export const metadata: Metadata = { title: 'New album' };

export default async function NewAlbumPage({ params, searchParams }: PageProps<'/office/[league]/photos/new'>) {
  const o = await contentOffice((await params).league);
  const gameId = idOf((await searchParams).game);
  return (
    <>
      <PageHeader title="New album" crumbs={[{ href: `${o.base}/photos`, label: 'Photos' }, { label: 'New album' }]}
        subtitle="Pick the game (or give the album a title and date), then add its photos on the next page." />
      <div className="max-w-2xl">
        <AlbumForm o={o} album={null} gameId={gameId} />
      </div>
    </>
  );
}
