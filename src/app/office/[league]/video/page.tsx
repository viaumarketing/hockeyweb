// The league office's video page: the cameras at the rinks, who can watch, the video service,
// and the latest recordings.
import { NotInPlan } from '@/components/office/NotInPlan';
import { leaguePlanState } from '@/lib/billing/standing';
import { billingLock } from '@/lib/office/context';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, Camera, Clock, ExternalLink, Film, Plus, Video } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Field, Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CameraSourceField } from '@/components/office/spiideo/CameraSourceField';
import { CameraState, ProviderBadge, RecordingStatus } from '@/components/video/OfficeBits';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { formatDay, formatStamp, formatTime, relativeTime } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { resolveSettings } from '@/lib/hockey/settings';
import { getLeagueBySlug } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { streamConfigured } from '@/lib/video/cloudflare';
import { cameraList, leagueVenues, recordingCounts, recordings, watchStats } from '@/lib/video/office';
import { getVideoSecret } from '@/lib/video/secrets';
import { sourceShort } from '@/lib/video/sources';
import { addCameraAction, recheckServiceAction, saveAccessAction } from './actions';

export const metadata: Metadata = { title: 'Cameras & video' };

const ACCESS = [
  { value: 'free', title: 'Everyone', body: 'Anyone can watch, live and replays. No account needed.' },
  { value: 'account', title: 'Fans with a free account', body: 'Viewers sign in first. Watching stays free, and your fan list grows.' },
  { value: 'package', title: 'Fans with a package or game pass', body: 'Video is part of the packages and passes on sale.' },
] as const;

export default async function VideoOfficePage({ params }: PageProps<'/office/[league]/video'>) {
  const slug = (await params).league;
  const league = await getLeagueBySlug(slug);
  if (!league) notFound();
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const plan = await leaguePlanState(league.id);
  if (!plan.has('video')) {
    return <NotInPlan title="Cameras & video" what="Game video" planName={plan.plan?.name} slug={league.slug}
      detail="Stream your games live from the rink with a phone or camera, keep the replays, and let fans watch with a pass or a package." />;
  }
  const [cams, counts, stats, recent, venueList, check, key, tm] = await Promise.all([
    cameraList(league.id, league.timezone),
    recordingCounts(league.id),
    watchStats(league.id, 30),
    recordings(league.id, { per: 6 }),
    leagueVenues(league.id),
    getVideoSecret('stream.check'),
    getVideoSecret('stream.key'),
    leagueTeams(league.id),
  ]);
  const video = resolveSettings(league.settings).video;
  const configured = streamConfigured();
  const platformAdmin = isPlatformAdmin(viewer);
  // a real camera is on air while it sends video; a demo camera while one of its games is live
  const onAir = cams.filter(c => (c.provider === 'cloudflare' ? c.state === 'on' : c.provider === 'demo' && c.next?.status === 'live')).length;
  const abbr = (id: number) => tm.get(id)?.abbr || tm.get(id)?.name || '?';
  const base = `/office/${slug}/video`;
  const pass = video.gamePass.enabled && video.gamePass.amount > 0 ? formatMoney(video.gamePass.amount, video.gamePass.currency) : null;

  return (
    <>
      <PageHeader
        title="Cameras & video"
        subtitle="Stream games live from the rinks, keep every replay, and choose who can watch."
        actions={(
          <>
            <ButtonLink href={`${base}/recordings`} variant="secondary" icon={<Film className="size-4" />}>Recordings</ButtonLink>
            <a href={`/${league.slug}/watch`} target="_blank" rel="noopener" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast shadow-sm hover:brightness-110">
              Watch page <ExternalLink className="size-4" aria-hidden />
            </a>
          </>
        )}
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Cameras" value={cams.length} hint={onAir ? `${onAir} on air now` : cams.length ? 'None on air right now' : 'Add one below'} icon={<Camera />} />
        <Stat label="Replays" value={counts.ready} hint={counts.saving ? `${counts.saving} being saved` : 'Ready for fans'} icon={<Film />} />
        <Stat
          label="Without a game"
          value={counts.unassigned}
          hint={counts.unassigned ? <Link href={`${base}/recordings?show=unassigned`} className="link">Choose their games</Link> : 'Every recording has its game'}
          icon={<Video />}
        />
        <Stat label="Watch time" value={`${stats.hours} h`} hint={`${stats.viewers} ${stats.viewers === 1 ? 'viewer' : 'viewers'} · last 30 days`} icon={<Clock />} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Cameras" subtitle="Each camera streams the games at its rink, and records them." />
            {cams.length ? (
              <ul className="divide-y divide-slate-100">
                {cams.map(c => (
                  <li key={c.id}>
                    <Link href={`${base}/cameras/${c.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 hover:bg-slate-50">
                      <div className="min-w-0 flex-1 basis-60">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">{c.name}</span>
                          <ProviderBadge provider={c.provider} />
                        </p>
                        <p className="mt-0.5 truncate text-sm text-slate-500">
                          {sourceShort(c.source) && `${sourceShort(c.source)} · `}
                          {c.venueName ?? 'No rink: it streams only games set to it'} · {c.recordings} {c.recordings === 1 ? 'recording' : 'recordings'}
                        </p>
                        <CameraState cam={c} className="mt-1" />
                        {c.error && <p className="mt-1 text-xs font-medium text-red-600">{c.error}</p>}
                      </div>
                      <div className="text-sm text-slate-600 sm:text-right">
                        {c.next ? (
                          <>
                            <p className="font-medium text-slate-800">{c.next.status === 'live' ? 'Live now' : 'Next game'}: {abbr(c.next.awayTeamId)} at {abbr(c.next.homeTeamId)}</p>
                            <p className="text-slate-500">{formatDay(c.next.date, 'short')} · {formatTime(c.next.time)}</p>
                          </>
                        ) : <p className="text-slate-500">No games coming up</p>}
                      </div>
                      <ArrowRight className="hidden size-4 text-slate-400 sm:block" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <CardBody>
                <Empty icon={<Camera />} title="No cameras yet">
                  Add a camera for each rink that streams. It gets an address and a stream key for its encoder (or its output in Spiideo Play), and every game at its rink plays live on the league site.
                </Empty>
              </CardBody>
            )}
            <CardFooter className="bg-slate-50/60">
              <form id="add" action={addCameraAction.bind(null, slug)} className="grid gap-3 py-2 sm:grid-cols-2 sm:items-end">
                <Field label="New camera" htmlFor="cam-name">
                  <Input id="cam-name" name="name" required maxLength={80} placeholder="Centre ice, main rink" autoComplete="off" />
                </Field>
                <Field label="At the rink" htmlFor="cam-venue">
                  <Select id="cam-venue" name="venue" defaultValue="">
                    <option value="">No rink: games set to it</option>
                    {venueList.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </Select>
                </Field>
                <CameraSourceField id="cam-source" />
                <div>
                  <SubmitButton icon={<Plus className="size-4" />} pendingText="Adding…">Add camera</SubmitButton>
                </div>
              </form>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader
              title="Latest recordings"
              subtitle="Each broadcast becomes the replay of the game it shows."
              action={<Link href={`${base}/recordings`} className="link text-sm">All recordings</Link>}
            />
            {recent.list.length ? (
              <ul className="divide-y divide-slate-100">
                {recent.list.map(v => (
                  <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-medium text-slate-900">
                        {v.game ? `${v.game.away} at ${v.game.home} · ${formatDay(v.game.date, 'short')}` : <span className="text-amber-700">No game yet</span>}
                      </p>
                      <p className="truncate text-slate-500">{v.cameraName ?? 'Removed camera'} · {v.startedAt ? formatStamp(v.startedAt, league.timezone) : relativeTime(v.createdAt)}</p>
                    </div>
                    <RecordingStatus v={v} />
                  </li>
                ))}
              </ul>
            ) : (
              <CardBody><p className="text-sm text-slate-500">Recordings show up here as soon as a camera starts sending video.</p></CardBody>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Who can watch" />
            <CardBody>
              <form action={saveAccessAction.bind(null, slug)} className="space-y-3">
                <fieldset className="space-y-2">
                  <legend className="sr-only">Who can watch the league&apos;s video</legend>
                  {ACCESS.map(a => (
                    <label key={a.value} className="flex cursor-pointer gap-3 rounded-lg border border-slate-200 p-3 hover:bg-slate-50 has-[:checked]:border-brand has-[:checked]:bg-brand-soft">
                      <input type="radio" name="access" value={a.value} defaultChecked={video.access === a.value} className="mt-1 size-4 accent-[var(--brand)]" />
                      <span>
                        <span className="block text-sm font-semibold text-slate-900">{a.title}</span>
                        <span className="block text-sm text-slate-600">
                          {a.body}
                          {a.value === 'package' && pass ? ` Single games: ${pass}.` : ''}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/office/${slug}/store`} className="link text-sm">Packages &amp; game passes</Link>
                  <SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton>
                </div>
              </form>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Video service"
              action={!configured ? <Badge tone="amber">Not connected</Badge> : check?.ok && key ? <Badge tone="green">Connected</Badge> : check && !check.ok ? <Badge tone="red">Not working</Badge> : <Badge tone="amber">Connecting</Badge>}
            />
            <CardBody className="space-y-3 text-sm text-slate-600">
              {!configured ? (
                <>
                  <p>The platform hasn&apos;t connected Cloudflare Stream yet. Cameras you add now get their stream key as soon as it does.</p>
                  <p>Until then, a demo camera plays a sample video during its games, so you can see how the watch pages look.</p>
                  {platformAdmin && <Notice tone="info">Set <code>CLOUDFLARE_ACCOUNT_ID</code> and <code>CLOUDFLARE_STREAM_TOKEN</code> on the platform, then check again.</Notice>}
                </>
              ) : check?.ok ? (
                <>
                  <p>Cloudflare Stream takes the cameras&apos; video, plays it to fans and keeps each broadcast as a replay.</p>
                  {check.hookError && <Notice tone="warning">{check.hookError}</Notice>}
                  <p className="text-xs text-slate-500">Checked {relativeTime(check.at)}.</p>
                </>
              ) : (
                <>
                  <p>{check?.error ? `Cloudflare said: ${check.error.replace(/^Cloudflare said:\s*/i, '')}` : 'The platform is connecting to Cloudflare Stream. This takes a minute or two.'}</p>
                  {check && <p className="text-xs text-slate-500">Last try {relativeTime(check.at)}.</p>}
                </>
              )}
              {platformAdmin && configured && (
                <form action={recheckServiceAction.bind(null, slug)}>
                  <SubmitButton variant="secondary" size="sm" pendingText="Checking…">Check the connection again</SubmitButton>
                </form>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
