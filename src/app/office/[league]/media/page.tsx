import type { Metadata } from 'next';
import Link from 'next/link';
import { ImageIcon, Search, Trash2 } from 'lucide-react';
import { CopyButton } from '@/components/people/CopyButton';
import { StateForm, TextField } from '@/components/people/form';
import { MediaUploader } from '@/components/people/MediaUploader';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { relativeTime } from '@/lib/dates';
import { contentOffice } from '@/lib/people/context';
import { formatBytes, listMedia, MAX_IMAGE_BYTES, mediaUsage, type MediaSource } from '@/lib/people/media';
import { mediaUrl } from '@/lib/storage-url';
import { deleteMedia, saveMediaInfo, uploadMedia, uploadsDone } from './actions';

export const metadata: Metadata = { title: 'Media library' };

const SOURCES: { key: MediaSource | 'all'; label: string }[] = [
  { key: 'all', label: 'Everything' },
  { key: 'library', label: 'Uploaded here' },
  { key: 'news', label: 'Story pictures' },
  { key: 'sponsor', label: 'Sponsor logos' },
  { key: 'logo', label: 'League logos' },
];

export default async function MediaPage({ params, searchParams }: PageProps<'/office/[league]/media'>) {
  const o = await contentOffice((await params).league);
  const sp = await searchParams;
  const source = SOURCES.some(s => s.key === sp.source) ? (sp.source as MediaSource | 'all') : 'all';
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 80) : '';
  const [items, usage] = await Promise.all([
    listMedia(o.league.id, { source: source === 'all' ? null : source, q: q || null }),
    mediaUsage(o.league.id),
  ]);
  const href = (s: string) => {
    const u = new URLSearchParams();
    if (s !== 'all') u.set('source', s);
    if (q) u.set('q', q);
    return `${o.base}/media${u.size ? `?${u}` : ''}`;
  };
  const slug = o.league.slug;

  return (
    <>
      <PageHeader title="Media library" subtitle="Every image the office uploaded: for stories, sponsors and pages. Copy an image’s Markdown to place it in a story." />
      <div className="mb-6">
        <MediaUploader upload={uploadMedia.bind(null, slug)} done={uploadsDone.bind(null, slug)} maxMb={MAX_IMAGE_BYTES / 1024 / 1024} />
      </div>
      <SectionTabs tabs={SOURCES.map(s => ({ key: s.key, label: s.label, href: href(s.key) }))} active={source} />
      <form className="mb-4 flex flex-wrap gap-2" action={`${o.base}/media`}>
        {source !== 'all' && <input type="hidden" name="source" value={source} />}
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search names and descriptions" aria-label="Search images" className="pl-9" />
        </div>
        <Button type="submit" variant="secondary">Search</Button>
        {q && <Link href={href(source)} className="self-center text-sm font-medium text-slate-500 hover:text-slate-800">Clear</Link>}
      </form>

      {items.length === 0 ? (
        <Card>
          <Empty className="py-14" icon={<ImageIcon />} title={q || source !== 'all' ? 'No images match' : 'The library is empty'}>
            {q || source !== 'all' ? 'Try another search or tab.' : 'Upload images above, or add pictures to stories and sponsors: they are kept here too.'}
          </Empty>
        </Card>
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {items.map(m => {
            const url = mediaUrl(m.key)!;
            const used = usage.get(m.key) || [];
            return (
              <li key={m.id} className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                <a href={url} target="_blank" rel="noopener noreferrer" className="block aspect-square bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#fff_0%_50%)] bg-[length:16px_16px]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={m.alt || ''} loading="lazy" className="size-full object-contain" />
                </a>
                <div className="flex flex-1 flex-col gap-2 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900" title={m.name}>{m.name}</p>
                    <p className="text-xs text-slate-500">{formatBytes(m.size)} · {relativeTime(m.createdAt)}</p>
                  </div>
                  {used.length > 0
                    ? <p className="text-xs text-slate-600" title={used.join('\n')}><Badge tone="green" className="mr-1">In use</Badge>{used[0]}{used.length > 1 ? ` +${used.length - 1}` : ''}</p>
                    : <p className="text-xs text-slate-400">Not used yet</p>}
                  <div className="-mx-2 mt-auto flex flex-wrap">
                    <CopyButton text={url} label="Link" />
                    <CopyButton text={`![${(m.alt || m.name).replace(/[[\]]/g, '')}](${url})`} label="Markdown" />
                  </div>
                  <details className="group border-t border-slate-100 pt-2">
                    <summary className="cursor-pointer list-none text-xs font-medium text-brand [&::-webkit-details-marker]:hidden">
                      <span className="group-open:hidden">Name & description</span><span className="hidden text-slate-500 group-open:inline">Close</span>
                    </summary>
                    <StateForm action={saveMediaInfo.bind(null, slug, m.id)} fieldPrefix={`m${m.id}-`} className="mt-2 space-y-2">
                      <TextField name="name" label="Name" value={m.name} maxLength={200} className="[&_input]:h-9" />
                      <TextField name="alt" label="Description" value={m.alt} maxLength={300} hint="Read aloud to people who can’t see it." className="[&_input]:h-9" />
                      <SubmitButton size="sm" variant="secondary" className="w-full" pendingText="Saving…">Save</SubmitButton>
                    </StateForm>
                    {used.length === 0 && (
                      <form action={deleteMedia.bind(null, slug, m.id)} className="mt-2">
                        <SubmitButton size="sm" variant="ghost" className="w-full text-red-600 hover:bg-red-50" icon={<Trash2 className="size-4" />} confirm={`Delete “${m.name}” for good?`}>Delete</SubmitButton>
                      </form>
                    )}
                  </details>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
