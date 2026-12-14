// One camera: what to put in the encoder (the stream key shows only when asked for), whether it
// is on air, the games it streams and its recordings. League admins change it; the managers of
// the teams whose home rink it is can see its settings and check it.
import type { Metadata } from 'next';
import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { KeyRound, Link2, RefreshCw, Save, Trash2, Wand2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { Field, Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CameraSourceField } from '@/components/office/spiideo/CameraSourceField';
import { SpiideoSetup } from '@/components/office/spiideo/SpiideoSetup';
import { IngestSettings } from '@/components/video/IngestSettings';
import { CameraState, ProviderBadge, RecordingStatus } from '@/components/video/OfficeBits';
import { cameraOverlayAddress } from '@/components/video/score-bar/data';
import { ScoreBarBox } from '@/components/video/score-bar/ScoreBarBox';
import { isLeagueAdmin } from '@/lib/auth/permissions';
import { requireLeagueStaff } from '@/lib/auth/viewer';
import { addDays, formatDay, formatStamp, formatTime, relativeTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { getLeagueBySlug } from '@/lib/leagues';
import { streamConfigured } from '@/lib/video/cloudflare';
import { canSeeCamera, leagueCamera, leagueVenues, recordings } from '@/lib/video/office';
import { cameraGames } from '@/lib/video/state';
import { cameraOpAction, revealIngestAction, updateCameraAction } from '../../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/video/cameras/[id]'>): Promise<Metadata> {
  const p = await params;
  const league = await getLeagueBySlug(p.league);
  const cam = league ? await leagueCamera(league.id, Number(p.id)) : null;
  return { title: cam ? `Camera: ${cam.name}` : 'Camera' };
}

const OBS_STEPS = [
  'In OBS, open Settings → Stream and choose Service: Custom.',
  'Paste the server address and the stream key from this page.',
  'In Settings → Output, use a video bitrate of 4,500–6,000 Kbps and a keyframe interval of 2 seconds.',
  'In Settings → Video, send 1920×1080 (or 1280×720 on a slower connection) at 30 frames per second.',
  'Start streaming 15–20 minutes before puck drop: fans see the warm-up, then the game.',
];

export default async function CameraPage({ params }: PageProps<'/office/[league]/video/cameras/[id]'>) {
  const p = await params;
  const league = await getLeagueBySlug(p.league);
  if (!league) notFound();
  const viewer = await requireLeagueStaff(league.id);
  const cam = await leagueCamera(league.id, Number(p.id));
  if (!cam) notFound();
  if (!(await canSeeCamera(viewer, cam))) forbidden();
  const admin = isLeagueAdmin(viewer, league.id);
  const today = todayIn(league.timezone);
  const [venueList, games, recs, tm] = await Promise.all([
    leagueVenues(league.id),
    cameraGames(cam, today, addDays(today, 45)),
    recordings(league.id, { cameraId: cam.id, per: 8 }),
    leagueTeams(league.id),
  ]);
  const upcoming = games.filter(g => g.status === 'live' || g.status === 'scheduled').slice(0, 6);
  const venue = venueList.find(v => v.id === cam.venueId) ?? null;
  const configured = streamConfigured();
  const base = `/office/${league.slug}/video`;
  const op = cameraOpAction.bind(null, league.slug, cam.id);
  const team = (id: number) => tm.get(id)?.abbr || tm.get(id)?.name || '?';

  return (
    <>
      <PageHeader
        crumbs={admin ? [{ href: base, label: 'Cameras & video' }, { label: cam.name }] : [{ label: 'Camera' }]}
        title={cam.name}
        subtitle={venue ? `Streams the games at ${venue.name}.` : 'No rink: it streams only the games set to it.'}
        actions={<ProviderBadge provider={cam.provider} />}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* a Spiideo camera gets its own setup (and season schedule) in place of the encoder settings */}
          {cam.source === 'spiideo' ? (
            <SpiideoSetup league={league} cam={cam} admin={admin} op={op} reveal={revealIngestAction.bind(null, league.slug, cam.id)} />
          ) : (
          <Card>
            <CardHeader title="Encoder settings" subtitle={cam.provider === 'cloudflare' ? 'What to enter in OBS or the camera’s streaming app.' : undefined} />
            <CardBody>
              {cam.provider === 'cloudflare' ? (
                <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]">
                  <IngestSettings rtmpsUrl={cam.ingest?.rtmpsUrl ?? null} reveal={revealIngestAction.bind(null, league.slug, cam.id)} />
                  <div className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600 ring-1 ring-inset ring-slate-200">
                    <p className="font-semibold text-slate-900">Setting up OBS</p>
                    <ol className="mt-2 list-decimal space-y-1.5 pl-4">
                      {OBS_STEPS.map(s => <li key={s}>{s}</li>)}
                    </ol>
                    <p className="mt-3 text-xs text-slate-500">Each broadcast is recorded and becomes the replay of the game it shows. If the camera drops out, the next part picks up where it left off.</p>
                  </div>
                </div>
              ) : cam.provider === 'demo' ? (
                <Notice tone="info" title="A demo camera">
                  It plays a sample video whenever one of its games is live, so you can try the watch pages before a real camera is set up.
                  {configured ? ' Connect it to Cloudflare Stream to get a stream key and broadcast for real.' : ' Once the platform connects Cloudflare Stream, it can get a real stream key.'}
                </Notice>
              ) : (
                <Notice tone="warning" title="Waiting for Cloudflare Stream">
                  {configured
                    ? 'This camera doesn’t have a stream key yet. Connect it to get one.'
                    : 'The platform hasn’t connected Cloudflare Stream yet. This camera gets its stream key as soon as it does: nothing to do here.'}
                </Notice>
              )}
            </CardBody>
            {admin && (cam.provider === 'cloudflare' || configured) && (
              <CardFooter className="flex flex-wrap items-center gap-2">
                {cam.provider === 'cloudflare' ? (
                  <form action={op}>
                    <input type="hidden" name="op" value="rotate" />
                    <SubmitButton
                      variant="secondary" size="sm" icon={<KeyRound className="size-4" />} pendingText="Making a new key…"
                      confirm="Make a new stream key? The old one stops working, so the encoder at the rink must be updated."
                    >
                      New stream key
                    </SubmitButton>
                  </form>
                ) : (
                  <form action={op}>
                    <input type="hidden" name="op" value="connect" />
                    <SubmitButton size="sm" icon={<Link2 className="size-4" />} pendingText="Connecting…">Connect to Cloudflare Stream</SubmitButton>
                  </form>
                )}
                {cam.provider === 'cloudflare' && <span className="text-xs text-slate-500">If the key got out, or someone who had it shouldn’t anymore.</span>}
              </CardFooter>
            )}
          </Card>
          )}

          <Card>
            <CardHeader
              title="Recordings"
              subtitle={`${recs.total} from this camera`}
              action={admin && recs.total > 0 ? <Link href={`${base}/recordings?camera=${cam.id}`} className="link text-sm">Manage</Link> : undefined}
            />
            {recs.list.length ? (
              <ul className="divide-y divide-slate-100">
                {recs.list.map(v => (
                  <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-medium text-slate-900">
                        {v.game ? `${v.game.away} at ${v.game.home} · ${formatDay(v.game.date, 'short')}` : <span className="text-amber-700">No game yet</span>}
                      </p>
                      <p className="text-slate-500">{v.startedAt ? formatStamp(v.startedAt, league.timezone) : relativeTime(v.createdAt)}</p>
                    </div>
                    <RecordingStatus v={v} />
                  </li>
                ))}
              </ul>
            ) : (
              <CardBody><p className="text-sm text-slate-500">Nothing recorded yet. Each broadcast from this camera shows up here.</p></CardBody>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Status" />
            <CardBody className="space-y-2 text-sm">
              <CameraState cam={cam} />
              {cam.provider === 'cloudflare' && <p className="text-slate-500">{cam.checkedAt ? `Checked ${relativeTime(cam.checkedAt)}.` : 'Not checked yet.'}</p>}
              {cam.error && <Notice tone="danger">{cam.error}</Notice>}
            </CardBody>
            {cam.provider === 'cloudflare' && (
              <CardFooter>
                <form action={op}>
                  <input type="hidden" name="op" value="check" />
                  <SubmitButton variant="secondary" size="sm" icon={<RefreshCw className="size-4" />} pendingText="Checking…">Check now</SubmitButton>
                </form>
              </CardFooter>
            )}
          </Card>

          <Card>
            <CardHeader title="Games it streams" />
            {upcoming.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {upcoming.map(g => (
                  <li key={g.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <span className="font-medium text-slate-900">{team(g.awayTeamId)} at {team(g.homeTeamId)}</span>
                    {g.status === 'live'
                      ? <Badge tone="red">Live</Badge>
                      : <span className="text-slate-500">{g.date === today ? 'Today' : formatDay(g.date, 'short')} · {formatTime(g.time)}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <CardBody><p className="text-sm text-slate-500">{venue ? `No games at ${venue.name} in the next 45 days.` : 'No games are set to this camera.'}</p></CardBody>
            )}
          </Card>

          {/* the overlay for the stream, following this camera's games (src/components/video/score-bar) */}
          <ScoreBarBox address={cameraOverlayAddress(league.slug, cam.id)} subtitle="It follows this camera’s games: the one on now, or the next one." />

          {admin && (
            <Card>
              <CardHeader title="Details" />
              <CardBody>
                <form action={updateCameraAction.bind(null, league.slug, cam.id)} className="space-y-3">
                  <Field label="Name" htmlFor="cam-name">
                    <Input id="cam-name" name="name" required maxLength={80} defaultValue={cam.name} />
                  </Field>
                  <Field label="Rink" htmlFor="cam-venue" hint="It streams every game at this rink, unless a game is set to another camera.">
                    <Select id="cam-venue" name="venue" defaultValue={cam.venueId ? String(cam.venueId) : ''}>
                      <option value="">No rink: games set to it</option>
                      {venueList.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </Select>
                  </Field>
                  <CameraSourceField id="cam-source" value={cam.source} hint="A Spiideo camera gets its own setup steps on this page." />
                  <SubmitButton size="sm" icon={<Save className="size-4" />} pendingText="Saving…">Save</SubmitButton>
                </form>
              </CardBody>
            </Card>
          )}

          {admin && (
            <Card>
              <CardHeader title="More" />
              <CardBody className="space-y-3 text-sm text-slate-600">
                {cam.provider === 'none' && (
                  <form action={op} className="space-y-2">
                    <input type="hidden" name="op" value="demo" />
                    <p>Try the watch pages now: a demo camera plays a sample video during its games.</p>
                    <SubmitButton variant="secondary" size="sm" icon={<Wand2 className="size-4" />} pendingText="Switching…">Use the sample video</SubmitButton>
                  </form>
                )}
                <form action={op} className="space-y-2">
                  <input type="hidden" name="op" value="delete" />
                  <p>Removing the camera keeps its replays on their games.</p>
                  <SubmitButton
                    variant="danger" size="sm" icon={<Trash2 className="size-4" />} pendingText="Removing…"
                    confirm={`Remove “${cam.name}”?${cam.provider === 'cloudflare' ? ' Its stream key stops working.' : ''} Its replays stay.`}
                  >
                    Remove camera
                  </SubmitButton>
                </form>
              </CardBody>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
