'use server';
// The league office's video actions. Each one checks who is asking against the league named in
// the address, and that every camera, recording and game belongs to that league.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { CameraIngest } from '@/db/schema/types';
import { isLeagueAdmin, isPlatformAdmin } from '@/lib/auth/permissions';
import { clientIp, getViewer, requireLeagueAdmin } from '@/lib/auth/viewer';
import { f, parseForm, withFlash } from '@/lib/forms';
import { getLeagueBySlug, type League } from '@/lib/leagues';
import { streamConfigured } from '@/lib/video/cloudflare';
import {
  assignVideo, canSeeCamera, createCamera, deleteVideo, leagueCamera, leagueGame, leagueVenue, leagueVideo, makeDemoCamera,
  setVideoAccess, setVideoHidden, updateCamera, videoActor,
} from '@/lib/video/office';
import { CAMERA_SOURCES, cameraSource } from '@/lib/video/sources';
import { connectCamera, deleteCamera, ensureStreamSetup, refreshCamera, rotateCameraKey } from '@/lib/video/sync';
import { leaguePlanState, notInPlan } from '@/lib/billing/standing';
import { billingLock } from '@/lib/office/context';

async function leagueFor(slug: string): Promise<League> {
  const league = await getLeagueBySlug(slug);
  if (!league) redirect('/office');
  return league;
}

async function adminOf(slug: string) {
  const league = await leagueFor(slug);
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const plan = await leaguePlanState(league.id);
  if (!plan.has('video')) redirect(withFlash(`/office/${league.slug}/video`, { err: notInPlan('Game video', plan.plan?.name) }));
  const actor = videoActor(viewer, league.id, 'office: video', await clientIp());
  return { league, viewer, actor };
}

const base = (slug: string) => `/office/${slug}/video`;
const camPath = (slug: string, id: number) => `${base(slug)}/cameras/${id}`;
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

// ---- who can watch ----

export async function saveAccessAction(slug: string, fd: FormData): Promise<void> {
  const { league, actor } = await adminOf(slug);
  const access = String(fd.get('access') || '');
  if (access !== 'free' && access !== 'account' && access !== 'package') redirect(withFlash(base(slug), { err: 'Choose who can watch.' }));
  await setVideoAccess(actor, league.id, access);
  const ok = access === 'free'
    ? 'Everyone can watch this league’s games.'
    : access === 'account' ? 'Fans need a free account to watch.' : 'Fans need a package or a game pass to watch.';
  redirect(withFlash(base(slug), { ok }));
}

// ---- cameras ----

const cameraSchema = z.object({
  name: f.required('A name', 80),
  venue: f.optInt(1),
  // what sends the picture (src/lib/video/sources.ts); empty: not said
  source: z.union([z.literal(''), z.enum(CAMERA_SOURCES)], { error: 'Choose what sends the picture from the list.' }).optional(),
});

type CameraForm = { state: { error?: string; fieldErrors?: Record<string, string> } };
const formError = (r: CameraForm) => r.state.fieldErrors?.name || r.state.fieldErrors?.source || r.state.error;

export async function addCameraAction(slug: string, fd: FormData): Promise<void> {
  const { league, actor } = await adminOf(slug);
  const r = parseForm(cameraSchema, fd);
  if (!r.ok) redirect(withFlash(`${base(slug)}#add`, { err: formError(r) }));
  const venue = await leagueVenue(league.id, r.data.venue);
  if (r.data.venue && !venue) redirect(withFlash(`${base(slug)}#add`, { err: 'Choose one of the league’s rinks.' }));
  const source = cameraSource(r.data.source);
  const cam = await createCamera(actor, league.id, { name: r.data.name, venueId: venue?.id ?? null, source });
  if (!streamConfigured()) {
    redirect(withFlash(camPath(slug, cam.id), { ok: 'Camera added. It gets its stream key once the platform connects Cloudflare Stream.' }));
  }
  let err: string | null = null;
  try {
    await ensureStreamSetup();
    const fresh = await leagueCamera(league.id, cam.id);
    if (fresh && fresh.provider === 'none') await connectCamera(fresh, actor);
  } catch (e) {
    err = `Camera added, but Cloudflare couldn’t make its stream key: ${msg(e)}`;
  }
  const ok = source === 'spiideo'
    ? 'Camera added. Follow the Spiideo setup below to send its broadcasts here.'
    : 'Camera added. Give the address and stream key below to whoever runs the camera at the rink.';
  redirect(withFlash(camPath(slug, cam.id), err ? { err } : { ok }));
}

export async function updateCameraAction(slug: string, cameraId: number, fd: FormData): Promise<void> {
  const { league, actor } = await adminOf(slug);
  const cam = await leagueCamera(league.id, cameraId);
  if (!cam) redirect(withFlash(base(slug), { err: 'That camera is gone.' }));
  const r = parseForm(cameraSchema, fd);
  if (!r.ok) redirect(withFlash(camPath(slug, cam.id), { err: formError(r) }));
  const venue = await leagueVenue(league.id, r.data.venue);
  if (r.data.venue && !venue) redirect(withFlash(camPath(slug, cam.id), { err: 'Choose one of the league’s rinks.' }));
  // a form without the field (an older page) leaves what sends the picture as it is
  const source = fd.has('source') ? cameraSource(r.data.source) : undefined;
  await updateCamera(actor, cam, { name: r.data.name, venueId: venue?.id ?? null, source });
  const where = venue ? `It streams the games at ${venue.name}.` : 'Without a rink it only streams games set to it.';
  const next = source === 'spiideo' && cam.source !== 'spiideo' ? ' Follow the Spiideo setup to send its broadcasts here.' : '';
  redirect(withFlash(camPath(slug, cam.id), { ok: `Saved. ${where}${next}` }));
}

export async function cameraOpAction(slug: string, cameraId: number, fd: FormData): Promise<void> {
  const op = String(fd.get('op') || '');
  const league = await leagueFor(slug);
  const viewer = await getViewer();
  const cam = await leagueCamera(league.id, cameraId);
  if (!cam) redirect(withFlash(base(slug), { err: 'That camera is gone.' }));
  // checking the camera is open to whoever may see it (a team manager at their rink); the rest is the office's
  if (op === 'check') {
    if (!(await canSeeCamera(viewer, cam))) redirect(withFlash(camPath(slug, cam.id), { err: 'Only the league office can do that.' }));
    let res: { ok?: string; err?: string };
    try {
      const s = await refreshCamera(cam);
      res = { ok: s === 'on' ? 'The camera is sending video now.' : 'The camera isn’t sending video right now.' };
    } catch (e) {
      res = { err: msg(e) };
    }
    redirect(withFlash(camPath(slug, cam.id), res));
  }
  const { actor } = await adminOf(slug);
  let res: { ok?: string; err?: string } = { err: 'Nothing to do.' };
  let to = camPath(slug, cam.id);
  try {
    if (op === 'connect') {
      if (!streamConfigured()) res = { err: 'The platform hasn’t connected Cloudflare Stream yet.' };
      else {
        const setup = await ensureStreamSetup();
        if (!setup.ok) throw new Error(setup.error || 'Cloudflare Stream isn’t ready');
        const fresh = (await leagueCamera(league.id, cam.id)) ?? cam;
        if (fresh.provider !== 'cloudflare') await connectCamera(fresh, actor);
        res = {
          ok: cam.source === 'spiideo'
            ? 'Connected to Cloudflare Stream. Follow the Spiideo setup below to send its broadcasts here.'
            : 'Connected to Cloudflare Stream. Give the address and stream key below to whoever runs the camera.',
        };
      }
    } else if (op === 'rotate') {
      if (!streamConfigured()) res = { err: 'The platform hasn’t connected Cloudflare Stream yet.' };
      else {
        const r = await rotateCameraKey(cam, actor);
        const update = cam.source === 'spiideo' ? 'give the new one to the output in Spiideo Play' : 'update the encoder at the rink';
        res = r.warning ? { err: `New stream key made. ${r.warning}` } : { ok: `New stream key made. The old one no longer works: ${update}.` };
      }
    } else if (op === 'demo') {
      await makeDemoCamera(actor, cam);
      res = { ok: 'The camera now plays a sample video during its games, so you can try the watch pages.' };
    } else if (op === 'delete') {
      await deleteCamera(cam, actor);
      res = { ok: `Camera “${cam.name}” removed. Its replays stay on their games.` };
      to = base(slug);
    }
  } catch (e) {
    res = { err: msg(e) };
  }
  redirect(withFlash(to, res));
}

/** The encoder settings (stream key among them), only when asked for, to someone who may see them. */
export async function revealIngestAction(slug: string, cameraId: number): Promise<CameraIngest | null> {
  const league = await getLeagueBySlug(slug);
  if (!league) return null;
  const viewer = await getViewer();
  const cam = await leagueCamera(league.id, cameraId);
  if (!cam || !(await canSeeCamera(viewer, cam))) return null;
  return cam.ingest ?? null;
}

// ---- recordings ----

export async function videoOpAction(slug: string, videoId: number, back: string, fd: FormData): Promise<void> {
  const { league, actor } = await adminOf(slug);
  const to = back.startsWith(`/office/${slug}/video`) ? back : `${base(slug)}/recordings`;
  const v = await leagueVideo(league.id, videoId);
  if (!v) redirect(withFlash(to, { err: 'That recording is gone.' }));
  const op = String(fd.get('op') || '');
  let res: { ok?: string; err?: string } = { err: 'Nothing to do.' };
  try {
    if (op === 'assign') {
      const gameId = Number(fd.get('game') || 0);
      if (!gameId) {
        await assignVideo(actor, v, null);
        res = { ok: 'The recording no longer shows a game.' };
      } else {
        const g = await leagueGame(league.id, gameId);
        if (!g) res = { err: 'Choose one of the league’s games.' };
        else {
          await assignVideo(actor, v, g.id);
          res = { ok: 'Moved: it is now that game’s replay.' };
        }
      }
    } else if (op === 'hide' || op === 'show') {
      await setVideoHidden(actor, v, op === 'hide');
      res = { ok: op === 'hide' ? 'Hidden from fans.' : 'Fans can watch it again.' };
    } else if (op === 'delete') {
      await deleteVideo(actor, v);
      res = { ok: 'Recording deleted.' };
    }
  } catch (e) {
    res = { err: msg(e) };
  }
  redirect(withFlash(to, res));
}

// ---- the platform's video service (platform admins) ----

export async function recheckServiceAction(slug: string): Promise<void> {
  const league = await leagueFor(slug);
  const viewer = await getViewer();
  if (!isPlatformAdmin(viewer) || !isLeagueAdmin(viewer, league.id)) redirect(withFlash(base(slug), { err: 'Only the platform’s admins can do that.' }));
  if (!streamConfigured()) redirect(withFlash(base(slug), { err: 'Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN on the platform first.' }));
  const r = await ensureStreamSetup({ force: true });
  if (!r.ok) redirect(withFlash(base(slug), { err: `Couldn’t connect: ${r.error}` }));
  const bits = ['Cloudflare Stream is connected'];
  if (r.connected) bits.push(`${r.connected} waiting camera${r.connected === 1 ? '' : 's'} got a stream key`);
  if (r.failed.length) bits.push(`couldn’t connect ${r.failed.join('; ')}`);
  if (r.hookError) bits.push(`but notices from Cloudflare are off (${r.hookError})`);
  redirect(withFlash(base(slug), r.failed.length ? { err: `${bits.join(', ')}.` } : { ok: `${bits.join(', ')}.` }));
}
