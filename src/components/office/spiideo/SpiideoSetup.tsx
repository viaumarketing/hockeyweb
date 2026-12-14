// A Spiideo camera's setup, on its office page (in place of the encoder settings): how the camera is
// doing, the steps in Spiideo Play with the values to paste (RTMP, or SRT), what to check when
// nothing arrives, and for the league's admins the season schedule to download. Spiideo itself is
// never called (it has no public API): its broadcast is sent to the camera's live input, and the
// platform does the rest, as with any camera.
import type { ReactNode } from 'react';
import { KeyRound, Link2 } from 'lucide-react';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CopyButton } from '@/components/video/CopyButton';
import type { CameraIngest } from '@/db/schema/types';
import { platformName } from '@/lib/commerce/settings';
import { formatDay, formatStamp, formatTime, relativeTime } from '@/lib/dates';
import type { League } from '@/lib/leagues';
import { streamConfigured } from '@/lib/video/cloudflare';
import { leagueVenue } from '@/lib/video/office';
import { GO_LIVE_MINUTES, goLiveLocal, outputName, parseSrtUrl } from '@/lib/video/spiideo';
import { spiideoStatus } from '@/lib/video/spiideo-office';
import type { CameraRow } from '@/lib/video/state';
import { SpiideoIngest } from './SpiideoIngest';
import { SpiideoSchedule } from './SpiideoSchedule';

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">{n}</span>
      <div className="min-w-0 flex-1 space-y-3 pt-0.5">{children}</div>
    </li>
  );
}

export async function SpiideoSetup({ league, cam, admin, op, reveal }: {
  league: League;
  cam: CameraRow;
  /** a league admin: changes the camera and downloads the schedule */
  admin: boolean;
  /** the camera's actions (connect, new stream key) */
  op: (fd: FormData) => Promise<void>;
  /** the camera's settings, stream key among them, fetched when asked for */
  reveal: () => Promise<CameraIngest | null>;
}) {
  const [venue, platform, status] = await Promise.all([leagueVenue(league.id, cam.venueId), platformName(), spiideoStatus(league, cam)]);
  const tz = league.timezone;
  const configured = streamConfigured();
  const connected = cam.provider === 'cloudflare' && !!cam.inputId;
  const onAir = connected && cam.state === 'on';
  const output = outputName(platform, venue?.name, cam.name);
  const srt = connected ? parseSrtUrl(cam.ingest?.srtUrl) : null;
  const { last, next } = status;
  const nextLive = next?.time && next.status === 'scheduled' ? goLiveLocal(next, tz) : null;

  return (
    <>
      <Card>
        <CardHeader
          title="Spiideo setup"
          subtitle={`Send this camera’s broadcasts from Spiideo Play to ${platform}.`}
          action={onAir ? <Badge tone="red"><LiveDot /> Live now</Badge> : undefined}
        />
        <CardBody className="space-y-6 text-sm text-slate-700">
          {cam.provider === 'none' && (
            <Notice tone="warning" title="First, connect the camera to the video service">
              {!configured
                ? 'The platform hasn’t connected its video service yet. This camera gets its server address and stream key as soon as it does: then follow the steps below.'
                : admin
                  ? 'It has no server address or stream key for Spiideo yet. Connect it (at the bottom of this box), then follow the steps below.'
                  : 'It has no server address or stream key for Spiideo yet. Ask the league office to connect it.'}
            </Notice>
          )}
          {cam.provider === 'demo' && (
            <Notice tone="info" title="A demo camera">
              It plays a sample video during its games, so there is nothing to paste into Spiideo yet.
              {configured ? ' Connect it to Cloudflare Stream to get a real server address and stream key.' : ' Once the platform connects its video service, it can get a real server address and stream key.'}
            </Notice>
          )}

          {connected && (
            <dl className="grid gap-x-6 gap-y-3 rounded-lg bg-slate-50 p-4 ring-1 ring-inset ring-slate-200 sm:grid-cols-2">
              <div>
                <dt className="eyebrow">Now</dt>
                <dd className="mt-0.5">
                  {onAir
                    ? <span className="font-semibold text-red-600">Receiving the broadcast{cam.stateAt ? ` · started ${relativeTime(cam.stateAt)}` : ''}</span>
                    : 'Nothing coming in'}
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Last stream</dt>
                <dd className="mt-0.5">
                  {last
                    ? `${formatStamp(last.startedAt ?? last.createdAt, tz)}${last.game ? ` · ${last.game}` : ' · no game matched'}`
                    : <span className="text-slate-500">Nothing received from Spiideo yet</span>}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="eyebrow">Next broadcast</dt>
                <dd className="mt-0.5">
                  {!next
                    ? <span className="text-slate-500">No games coming up at this rink</span>
                    : next.status === 'live'
                      ? `${next.title}, on now`
                      : nextLive
                        ? `${next.title}, ${formatDay(next.date, 'short')}: goes live at ${formatTime(nextLive.time)}${nextLive.date !== next.date ? ` on ${formatDay(nextLive.date, 'short')}` : ''}, ${GO_LIVE_MINUTES} minutes before the ${formatTime(next.time)} start`
                        : `${next.title}, ${formatDay(next.date, 'short')}: its start time isn’t set yet`}
                </dd>
              </div>
              {cam.error && (
                <div className="sm:col-span-2">
                  <dt className="eyebrow">Last error</dt>
                  <dd className="mt-0.5 text-red-700">
                    {cam.error}
                    {cam.checkedAt && <span className="text-slate-500"> · {relativeTime(cam.checkedAt)}</span>}
                  </dd>
                </div>
              )}
            </dl>
          )}

          <div>
            <p className="font-semibold text-slate-900">In Spiideo Play</p>
            <ol className="mt-3 space-y-4">
              <Step n={1}>
                <p>Open the <strong>Broadcasts</strong> tab and choose <strong>Add output</strong>.</p>
              </Step>
              <Step n={2}>
                <p>Choose a standard RTMP live stream and give the output this name:</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[0.8125rem] text-slate-800" title={output}>{output}</code>
                  <CopyButton value={output} />
                </div>
              </Step>
              <Step n={3}>
                <p>Paste the server address and the stream key:</p>
                {connected
                  ? <SpiideoIngest part="rtmp" rtmpsUrl={cam.ingest?.rtmpsUrl ?? null} reveal={reveal} />
                  : <p className="text-slate-500">They show here once the camera is connected.</p>}
              </Step>
              <Step n={4}>
                <p>
                  Schedule a broadcast for each game with this output, set to go live {GO_LIVE_MINUTES} minutes before the start.
                  It takes the Admin or Scheduler role in Spiideo Play.{admin ? ' The season schedule below lists every game.' : ''}
                </p>
              </Step>
              <Step n={5}>
                <p>
                  Nothing more to do: {platform} picks the stream up by itself when the broadcast goes live, plays it on the game’s page
                  and keeps the recording as the game’s replay.
                </p>
              </Step>
            </ol>
          </div>

          <details className="group rounded-lg ring-1 ring-inset ring-slate-200">
            <summary className="cursor-pointer rounded-lg px-4 py-3 font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand">
              Sending over SRT instead
            </summary>
            <div className="space-y-3 border-t border-slate-200 px-4 py-4">
              <p>With SRT, Spiideo is the caller and {platform} the listener. Use these for the SRT destination in Spiideo Play:</p>
              {connected && srt
                ? <SpiideoIngest part="srt" srt={{ host: srt.host, port: srt.port }} reveal={reveal} />
                : <p className="text-slate-500">{connected ? 'This camera has no SRT address: use RTMP, above.' : 'The address, port, stream ID and passphrase show here once the camera is connected.'}</p>}
            </div>
          </details>

          <div>
            <p className="font-semibold text-slate-900">Nothing arriving? Check that:</p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>the output “{output}” is attached to the game’s broadcast in Spiideo Play;</li>
              <li>the stream key in the output is the one on this page (a new stream key made here replaces it);</li>
              <li>the game’s broadcast is live in Spiideo Play: check its date, its start time and how many minutes before the start it goes live;</li>
              <li>
                {venue
                  ? `the game is at ${venue.name} here, or set to this camera: a game at another rink comes in on that rink’s camera (the rink is under Details).`
                  : 'the game is set to this camera here: it has no rink, so it only streams the games set to it (under Details).'}
              </li>
            </ul>
            <p className="mt-2">Still nothing? Ask your Spiideo account manager to check the output.</p>
          </div>
        </CardBody>
        {admin && (connected || configured) && (
          <CardFooter className="flex flex-wrap items-center gap-2">
            {connected ? (
              <>
                <form action={op}>
                  <input type="hidden" name="op" value="rotate" />
                  <SubmitButton
                    variant="secondary" size="sm" icon={<KeyRound className="size-4" />} pendingText="Making a new key…"
                    confirm="Make a new stream key? The old one stops working, so the output in Spiideo Play must be given the new one."
                  >
                    New stream key
                  </SubmitButton>
                </form>
                <span className="text-xs text-slate-500">If the key got out, or someone who had it shouldn’t anymore.</span>
              </>
            ) : (
              <form action={op}>
                <input type="hidden" name="op" value="connect" />
                <SubmitButton size="sm" icon={<Link2 className="size-4" />} pendingText="Connecting…">Connect to Cloudflare Stream</SubmitButton>
              </form>
            )}
          </CardFooter>
        )}
      </Card>

      {admin && (
        <SpiideoSchedule
          href={`/office/${league.slug}/video/cameras/${cam.id}/spiideo-schedule.csv`}
          range={status.range}
          toSeasonEnd={status.toSeasonEnd}
          upcoming={status.upcoming}
          untimed={status.untimed}
          venue={venue?.name ?? null}
          connected={connected}
          today={status.today}
        />
      )}
    </>
  );
}
