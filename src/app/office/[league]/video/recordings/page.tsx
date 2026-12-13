// Every recording of the league: which game each one shows (fixed by hand when the automatic
// match got it wrong), hidden ones, failed ones.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Film, Play, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { RecordingStatus } from '@/components/video/OfficeBits';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { addDays, formatDay, formatStamp, formatTime, localParts } from '@/lib/dates';
import { getLeagueBySlug } from '@/lib/leagues';
import { gamesBetween, leagueCamera, RECORDING_FILTERS, recordingCounts, recordings, type RecordingFilter } from '@/lib/video/office';
import { videoOpAction } from '../actions';

export const metadata: Metadata = { title: 'Recordings' };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

const EMPTY: Record<RecordingFilter, { title: string; body: string }> = {
  all: { title: 'No recordings yet', body: 'Each broadcast from the league’s cameras is recorded and shows up here.' },
  unassigned: { title: 'Every recording has its game', body: 'Recordings that couldn’t be matched to a game (a practice, a broadcast far from any game) show up here.' },
  hidden: { title: 'Nothing hidden', body: 'Hidden recordings stay here, out of fans’ sight, until you show them again or delete them.' },
  failed: { title: 'No failed recordings', body: 'When the video service can’t save a broadcast, it shows up here.' },
};

export default async function RecordingsPage({ params, searchParams }: PageProps<'/office/[league]/video/recordings'>) {
  const slug = (await params).league;
  const league = await getLeagueBySlug(slug);
  if (!league) notFound();
  await requireLeagueAdmin(league.id);
  const sp = await searchParams;
  const show: RecordingFilter = (RECORDING_FILTERS as readonly string[]).includes(one(sp.show)) ? one(sp.show) as RecordingFilter : 'all';
  const cam = Number(one(sp.camera)) > 0 ? await leagueCamera(league.id, Number(one(sp.camera))) : null;
  const page = Math.max(1, Math.floor(Number(one(sp.page))) || 1);
  const [counts, data] = await Promise.all([
    recordingCounts(league.id),
    recordings(league.id, { show, cameraId: cam?.id, page, per: 25 }),
  ]);
  const days = data.list.map(v => localParts(v.startedAt ?? v.createdAt, league.timezone).date).sort();
  const choices = days.length ? await gamesBetween(league.id, addDays(days[0], -2), addDays(days[days.length - 1], 2)) : [];
  const base = `/office/${slug}/video/recordings`;
  const url = (o: { show?: RecordingFilter; page?: number; camera?: number | null }) => {
    const q = new URLSearchParams();
    const s = o.show ?? show;
    if (s !== 'all') q.set('show', s);
    const c = o.camera === undefined ? cam?.id : o.camera;
    if (c) q.set('camera', String(c));
    if (o.page && o.page > 1) q.set('page', String(o.page));
    const qs = q.toString();
    return `${base}${qs ? `?${qs}` : ''}`;
  };
  const here = url({ page });

  return (
    <>
      <PageHeader
        crumbs={[{ href: `/office/${slug}/video`, label: 'Cameras & video' }, { label: 'Recordings' }]}
        title="Recordings"
        subtitle="Each broadcast becomes the replay of the game it shows. Fix a wrong match, hide a recording from fans, or delete it."
      />
      <TabLinks
        className="mb-4"
        items={[
          { href: url({ show: 'all' }), label: 'All', count: counts.total, active: show === 'all' },
          { href: url({ show: 'unassigned' }), label: 'Without a game', count: counts.unassigned, active: show === 'unassigned' },
          { href: url({ show: 'hidden' }), label: 'Hidden', count: counts.hidden, active: show === 'hidden' },
          { href: url({ show: 'failed' }), label: 'Failed', count: counts.failed, active: show === 'failed' },
        ]}
      />
      {cam && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          From the camera
          <Link href={url({ camera: null, page: 1 })} className="inline-flex items-center gap-1 rounded-full bg-slate-200/70 px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-200" aria-label={`Show recordings from every camera (now: ${cam.name})`}>
            {cam.name} <X className="size-3.5" aria-hidden />
          </Link>
        </p>
      )}

      {data.list.length ? (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.list.map(v => {
              const day = localParts(v.startedAt ?? v.createdAt, league.timezone).date;
              const near = choices.filter(g => g.date >= addDays(day, -2) && g.date <= addDays(day, 2));
              if (v.game && !near.some(g => g.id === v.gameId)) near.unshift(v.game);
              const act = videoOpAction.bind(null, slug, v.id, here);
              return (
                <li key={v.id} className="grid gap-3 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto] lg:items-center lg:gap-5">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{formatStamp(v.startedAt ?? v.createdAt, league.timezone)}</p>
                    <p className="truncate text-sm text-slate-500">{v.cameraName ?? 'Removed camera'}{v.provider === 'demo' ? ' · sample video' : ''}</p>
                    <div className="mt-1"><RecordingStatus v={v} /></div>
                    {v.error && <p className="mt-1 text-xs text-red-600">{v.error}</p>}
                  </div>
                  <form action={act} className="flex min-w-0 flex-wrap items-center gap-2">
                    <input type="hidden" name="op" value="assign" />
                    <label htmlFor={`game-${v.id}`} className="sr-only">Game this recording shows</label>
                    <Select id={`game-${v.id}`} name="game" defaultValue={v.gameId ? String(v.gameId) : '0'} className="min-w-0 flex-1 basis-56">
                      <option value="0">No game</option>
                      {near.map(g => (
                        <option key={g.id} value={g.id}>{formatDay(g.date, 'short')} · {formatTime(g.time)} · {g.away} at {g.home}</option>
                      ))}
                    </Select>
                    <SubmitButton variant="secondary" size="sm" pendingText="Saving…">Save</SubmitButton>
                    <span className="basis-full text-xs text-slate-500">
                      {v.gameId ? (v.matched === 'office' ? 'Set by the office' : 'Matched automatically') : v.matched === 'office' ? 'Taken off its game by the office' : 'No game near when it was recorded'}
                    </span>
                  </form>
                  <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                    {v.gameId && v.status === 'ready' && !v.hidden && (
                      <a href={`/${slug}/watch/${v.gameId}`} target="_blank" rel="noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-slate-50">
                        <Play className="size-3.5" aria-hidden /> Watch
                      </a>
                    )}
                    <form action={act}>
                      <input type="hidden" name="op" value={v.hidden ? 'show' : 'hide'} />
                      <SubmitButton variant="ghost" size="sm" icon={v.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}>{v.hidden ? 'Show' : 'Hide'}</SubmitButton>
                    </form>
                    <form action={act}>
                      <input type="hidden" name="op" value="delete" />
                      <SubmitButton
                        variant="ghost" size="sm" icon={<Trash2 className="size-4" />} className="text-red-600 hover:bg-red-50"
                        confirm={v.provider === 'cloudflare' ? 'Delete this recording? It is removed from Cloudflare too, for good.' : 'Delete this recording?'}
                      >
                        Delete
                      </SubmitButton>
                    </form>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : (
        <Empty icon={<Film />} title={EMPTY[show].title}>{EMPTY[show].body}</Empty>
      )}

      {data.pages > 1 && (
        <nav aria-label="Pages" className="mt-6 flex items-center justify-center gap-2 text-sm">
          {data.page > 1
            ? <Link href={url({ page: data.page - 1 })} className="inline-flex h-9 items-center gap-1 rounded-lg px-3 font-semibold text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-white"><ChevronLeft className="size-4" aria-hidden /> Newer</Link>
            : <span className="inline-flex h-9 items-center gap-1 rounded-lg px-3 font-semibold text-slate-300 ring-1 ring-inset ring-slate-200"><ChevronLeft className="size-4" aria-hidden /> Newer</span>}
          <span className="px-2 text-slate-500">Page {data.page} of {data.pages}</span>
          {data.page < data.pages
            ? <Link href={url({ page: data.page + 1 })} className="inline-flex h-9 items-center gap-1 rounded-lg px-3 font-semibold text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-white">Older <ChevronRight className="size-4" aria-hidden /></Link>
            : <span className="inline-flex h-9 items-center gap-1 rounded-lg px-3 font-semibold text-slate-300 ring-1 ring-inset ring-slate-200">Older <ChevronRight className="size-4" aria-hidden /></span>}
        </nav>
      )}
      {show === 'all' && counts.hidden > 0 && <p className="mt-4 text-center text-xs text-slate-500"><Badge>Hidden</Badge> recordings are kept here but fans can&apos;t see them.</p>}
    </>
  );
}
