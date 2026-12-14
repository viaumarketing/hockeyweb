// One album: add photos (drag and drop), caption and order them, pick the cover, tag players,
// delete photos; its details and status; delete the album.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ExternalLink, Eye, ImageOff, Save, Star, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay } from '@/lib/dates';
import { contentOffice, idOf } from '@/lib/people/context';
import { ALBUM_MAX_PHOTOS, coverOf, photoCredit } from '@/lib/site/photo-rules';
import { officeAlbum } from '@/lib/site/photos';
import { mediaUrl } from '@/lib/storage-url';
import {
  deleteAlbum, deletePhoto, findPlayersToTag, savePhotos, setCover, tagPlayer, untagPlayer, uploadPhoto, uploadsDone,
} from '../actions';
import { AlbumForm } from '../AlbumForm';
import { PhotoTagger } from '../PhotoTagger';
import { PhotoUploader } from '../PhotoUploader';

export const metadata: Metadata = { title: 'Album' };

export default async function AlbumPage({ params }: PageProps<'/office/[league]/photos/[id]'>) {
  const { league: slug, id: raw } = await params;
  const o = await contentOffice(slug);
  const id = idOf(raw);
  const found = id ? await officeAlbum(o.league.id, id) : null;
  if (!found) notFound();
  const { album, photos } = found;
  const cover = coverOf(photos, album.coverPhotoId);
  const view = `/${o.league.slug}/photos/${album.slug}`;
  const short = album.title.length > 48 ? `${album.title.slice(0, 46)}…` : album.title;
  const credit = photoCredit(album.photographer);
  const find = findPlayersToTag.bind(null, o.league.slug, album.id);

  return (
    <>
      <PageHeader
        title={album.title}
        crumbs={[{ href: `${o.base}/photos`, label: 'Photos' }, { label: short }]}
        subtitle={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            {album.status === 'published' ? <Badge tone="green">Published</Badge> : <Badge>Draft</Badge>}
            <span className="text-slate-500">
              {[album.takenOn ? formatDay(album.takenOn, 'medium') : null, photos.length === 1 ? '1 photo' : `${photos.length} photos`, credit].filter(Boolean).join(' · ')}
            </span>
          </span>
        }
        actions={album.status === 'published'
          ? <ButtonLink href={view} target="_blank" variant="secondary" size="sm" icon={<ExternalLink className="size-4" />}>View on the website</ButtonLink>
          : <ButtonLink href={view} target="_blank" variant="secondary" size="sm" icon={<Eye className="size-4" />}>Preview</ButtonLink>}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Add photos" subtitle={photos.length >= ALBUM_MAX_PHOTOS ? `This album is full (${ALBUM_MAX_PHOTOS} photos).` : undefined} />
            <CardBody>
              <PhotoUploader upload={uploadPhoto.bind(null, o.league.slug, album.id)} done={uploadsDone.bind(null, o.league.slug, album.id)} room={ALBUM_MAX_PHOTOS - photos.length} />
            </CardBody>
          </Card>

          <section id="photos" aria-labelledby="photos-title" className="scroll-mt-24">
            {photos.length === 0 ? (
              <Card>
                <Empty className="py-12" icon={<ImageOff />} title="No photos yet">Add photos above: they show here, ready for captions.</Empty>
              </Card>
            ) : (
              <form action={savePhotos.bind(null, o.league.slug, album.id)}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h2 id="photos-title" className="font-display text-xl font-bold tracking-wide text-slate-900 uppercase">Photos</h2>
                  <SubmitButton size="sm" pendingText="Saving…" icon={<Save className="size-4" />}>Save captions and order</SubmitButton>
                </div>
                <p className="mb-4 text-sm text-slate-500">Change a photo’s number to move it (1 is first). The cover is the album’s picture on the website; without one, the first photo is used.</p>
                <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {photos.map((p, i) => {
                    const isCover = cover?.id === p.id;
                    const label = `photo ${i + 1}`;
                    return (
                      <li key={p.id} className="card overflow-hidden">
                        <div className="relative aspect-[4/3] bg-slate-100">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={mediaUrl(p.thumbKey ?? p.key)!} alt={p.caption ? `${label}: ${p.caption}` : label} loading="lazy" className="size-full object-cover" />
                          {isCover && (
                            <span className="absolute top-2 left-2">
                              <Badge tone="brand"><Star className="size-3" aria-hidden /> Cover</Badge>
                            </span>
                          )}
                        </div>
                        <div className="space-y-2.5 p-3">
                          <div>
                            <label htmlFor={`caption-${p.id}`} className="mb-1 block text-xs font-medium text-slate-700">Caption</label>
                            <textarea id={`caption-${p.id}`} name={`caption-${p.id}`} rows={2} maxLength={300} defaultValue={p.caption ?? ''}
                              className="block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm shadow-sm focus:border-brand focus:ring-2 focus:ring-brand/20 focus:outline-none" />
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <label htmlFor={`place-${p.id}`} className="text-xs font-medium text-slate-700">Number</label>
                            <input id={`place-${p.id}`} name={`place-${p.id}`} type="number" min={1} max={photos.length} defaultValue={i + 1} inputMode="numeric"
                              className="h-8 w-16 rounded-lg border border-slate-300 bg-white px-2 text-sm shadow-sm focus:border-brand focus:ring-2 focus:ring-brand/20 focus:outline-none" />
                            <span className="ml-auto flex items-center gap-1">
                              {!isCover && (
                                <SubmitButton formAction={setCover.bind(null, o.league.slug, album.id, p.id)} variant="ghost" size="xs" icon={<Star className="size-3.5" />}>
                                  Make cover<span className="sr-only"> ({label})</span>
                                </SubmitButton>
                              )}
                              <SubmitButton formAction={deletePhoto.bind(null, o.league.slug, album.id, p.id)} variant="ghost" size="xs" className="text-red-700 hover:bg-red-50"
                                icon={<Trash2 className="size-3.5" />} confirm="Delete this photo for good?">
                                Delete<span className="sr-only"> {label}</span>
                              </SubmitButton>
                            </span>
                          </div>
                          <PhotoTagger tags={p.tags} label={label} find={find}
                            tag={tagPlayer.bind(null, o.league.slug, p.id)} untag={untagPlayer.bind(null, o.league.slug, p.id)} />
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <div className="mt-4 flex justify-end">
                  <SubmitButton pendingText="Saving…" icon={<Save className="size-4" />}>Save captions and order</SubmitButton>
                </div>
              </form>
            )}
          </section>
        </div>

        <aside className="min-w-0 space-y-6">
          <AlbumForm o={o} album={album} />
          <form action={deleteAlbum.bind(null, o.league.slug, album.id)} className="rounded-xl border border-red-200 bg-red-50/60 px-4 py-3">
            <p className="text-sm text-red-900">Deleting the album deletes its photos too, for good. To take it down for now, make it a draft.</p>
            <SubmitButton variant="danger" size="sm" className="mt-3" icon={<Trash2 className="size-4" />}
              confirm={`Delete “${album.title}” and its ${photos.length === 1 ? 'photo' : `${photos.length} photos`} for good?`}>
              Delete the album
            </SubmitButton>
          </form>
        </aside>
      </div>
    </>
  );
}
