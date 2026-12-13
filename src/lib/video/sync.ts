// Keeping cameras and recordings in step with the video service:
//  - ensureStreamSetup: the platform's Cloudflare account gets a signing key and a webhook, and
//    cameras that were waiting get their live input.
//  - serviceTick: cameras with a game near are asked whether they are sending video, and
//    recordings still being saved are asked whether they are ready (the webhook is the fast path).
//  - demoTick: demo cameras record their live games and turn finished ones into sample replays.
// (no 'server-only' guard: the job runner, scripts/worker.ts, loads this outside Next)
import { and, asc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { cameras, games, leagues, videos } from '@/db/schema';
import { addDays, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { leagueTeams } from '@/lib/hockey/queries';
import * as cfApi from './cloudflare';
import { DAY, gameEnd, HOUR, MIN, puckDrop } from './match';
import { getVideoSecret, setVideoSecret, type StreamCheck } from './secrets';
import {
  announceCamera, announceVideo, cameraGames, leagueCameras, resolveCamera, saveVideo, type CameraRow, type LeagueTz, type VideoRow,
} from './state';

/** Where Cloudflare sends its notices. */
export const webhookUrl = () => `${env.appUrl}/api/video/webhook`;

/** Run a write as a person (recorded in the change history) or as the platform. */
async function write<T>(actor: Actor | null, fn: (tx: Tx | typeof db) => Promise<T>): Promise<T> {
  return actor ? withActor(actor, tx => fn(tx)) : fn(db);
}

async function leagueTz(leagueId: number): Promise<LeagueTz & { name: string; abbreviation: string }> {
  const [l] = await db.select({ id: leagues.id, timezone: leagues.timezone, name: leagues.name, abbreviation: leagues.abbreviation })
    .from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!l) throw new Error(`League ${leagueId} not found`);
  return l;
}

/** Remember the account's video address when Cloudflare mentions it. */
export async function learnCustomer(o: unknown): Promise<void> {
  const code = cfApi.customerCodeOf(o);
  if (code && (await getVideoSecret('stream.customer')) !== code) await setVideoSecret('stream.customer', code);
}

// ---------------------------------------------------------------------------------------------
// The platform's account
// ---------------------------------------------------------------------------------------------

export interface SetupResult {
  ok: boolean;
  error?: string;
  hookError?: string | null;
  keyMade?: boolean;
  connected: number;
  failed: string[];
}

/**
 * Get the platform's Cloudflare account ready to play videos: check the token, make the key that
 * signs links, register the webhook, then give waiting cameras their live input. Once done it
 * only does what is missing (a webhook that failed is tried again hourly), unless `force`.
 */
export async function ensureStreamSetup(opts: { force?: boolean } = {}): Promise<SetupResult> {
  const out: SetupResult = { ok: false, hookError: null, keyMade: false, connected: 0, failed: [] };
  if (!cfApi.streamConfigured()) return { ...out, error: 'Cloudflare Stream is not set up (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN).' };
  const [check, key, hook] = await Promise.all([getVideoSecret('stream.check'), getVideoSecret('stream.key'), getVideoSecret('stream.webhook')]);
  const wantHook = webhookUrl();
  const hookOk = !!hook?.secret && hook.url === wantHook;
  const recent = !!check && Date.now() - check.at < HOUR;
  if (!opts.force && check?.ok && key && (hookOk || recent)) {
    const c = await connectWaitingCameras();
    return { ...out, ok: true, hookError: check.hookError ?? null, connected: c.connected, failed: c.failed };
  }
  try {
    await cfApi.listLiveInputs();
    if (!key) {
      const k = await cfApi.createSigningKey();
      if (!k?.id || !k?.pem) throw new cfApi.VideoServiceError('Cloudflare did not send back a signing key');
      await setVideoSecret('stream.key', { id: k.id, pem: k.pem, at: Date.now() });
      out.keyMade = true;
    }
  } catch (e) {
    const error = (e as Error).message;
    await setVideoSecret('stream.check', { ok: false, at: Date.now(), error } satisfies StreamCheck);
    return { ...out, error };
  }
  if (!hookOk) {
    if (!/^https:\/\//i.test(wantHook) || /localhost|127\.0\.0\.1/.test(wantHook)) {
      out.hookError = 'The platform has no public https address (APP_URL) for Cloudflare to send notices to, so recordings are checked every few minutes instead.';
    } else {
      try {
        const w = await cfApi.setWebhook(wantHook);
        if (w?.secret) await setVideoSecret('stream.webhook', { secret: w.secret, url: w.notificationUrl || wantHook, at: Date.now() });
        else out.hookError = 'Cloudflare did not send back a webhook secret';
      } catch (e) {
        out.hookError = (e as Error).message;
      }
    }
  }
  await setVideoSecret('stream.check', { ok: true, at: Date.now(), hookError: out.hookError } satisfies StreamCheck);
  const c = await connectWaitingCameras();
  return { ...out, ok: true, connected: c.connected, failed: c.failed };
}

/** Cameras added before Cloudflare was set up get their live input. */
async function connectWaitingCameras(): Promise<{ connected: number; failed: string[] }> {
  const waiting = await db.select().from(cameras).where(eq(cameras.provider, 'none')).orderBy(asc(cameras.id)).limit(50);
  const out = { connected: 0, failed: [] as string[] };
  for (const c of waiting) {
    try {
      await connectCamera(c, null);
      out.connected++;
    } catch (e) {
      out.failed.push(`${c.name}: ${(e as Error).message}`);
      await db.update(cameras).set({ error: (e as Error).message.slice(0, 300), checkedAt: new Date() }).where(eq(cameras.id, c.id));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Cameras
// ---------------------------------------------------------------------------------------------

async function newInput(c: CameraRow): Promise<cfApi.CfLiveInput> {
  const l = await leagueTz(c.leagueId);
  const li = await cfApi.createLiveInput(`${l.abbreviation} · ${c.name}`);
  if (!li?.uid) throw new cfApi.VideoServiceError('Cloudflare did not send back a live input');
  await learnCustomer(li);
  return li;
}

/** Give a camera its live input at Cloudflare (a waiting camera, or a demo one going real). */
export async function connectCamera(c: CameraRow, actor: Actor | null): Promise<void> {
  const li = await newInput(c);
  await write(actor, ex => ex.update(cameras).set({
    provider: 'cloudflare', inputId: String(li.uid), ingest: cfApi.ingestFrom(li), state: cfApi.inputState(li),
    stateAt: new Date(), checkedAt: new Date(), error: null,
  }).where(eq(cameras.id, c.id)));
}

/** A new stream key: a new live input, then the old one is removed (its recordings stay). */
export async function rotateCameraKey(c: CameraRow, actor: Actor | null): Promise<{ warning: string | null }> {
  if (c.provider !== 'cloudflare' || !c.inputId) {
    await connectCamera(c, actor);
    return { warning: null };
  }
  const li = await newInput(c);
  const old = c.inputId;
  await write(actor, ex => ex.update(cameras).set({
    inputId: String(li.uid), ingest: cfApi.ingestFrom(li), state: 'off', stateAt: new Date(), error: null,
    oldInputs: [...(c.oldInputs || []), old].slice(-20),
  }).where(eq(cameras.id, c.id)));
  try {
    await cfApi.deleteLiveInput(old);
  } catch (e) {
    if ((e as cfApi.VideoServiceError).status !== 404) {
      const warning = `The old stream key may still work: ${(e as Error).message}`.slice(0, 300);
      await db.update(cameras).set({ error: warning }).where(eq(cameras.id, c.id));
      return { warning };
    }
  }
  return { warning: null };
}

/** Remove a camera (and its live input). Its recordings stay on their games. */
export async function deleteCamera(c: CameraRow, actor: Actor | null): Promise<void> {
  if (c.provider === 'cloudflare' && c.inputId) {
    try {
      await cfApi.deleteLiveInput(c.inputId);
    } catch (e) {
      if ((e as cfApi.VideoServiceError).status !== 404) throw e;
    }
  }
  await write(actor, ex => ex.delete(cameras).where(eq(cameras.id, c.id)));
  await announceVideo(c.leagueId, [], { menu: true });
}

/** Ask Cloudflare about one camera now: is it sending video, and its recordings. */
export async function refreshCamera(c: CameraRow, opts: { videos?: boolean } = {}): Promise<'on' | 'off'> {
  if (c.provider !== 'cloudflare' || !c.inputId) throw new cfApi.VideoServiceError('Only cameras connected to Cloudflare Stream can be checked.');
  const now = new Date();
  const league = await leagueTz(c.leagueId);
  try {
    const li = await cfApi.getLiveInput(c.inputId);
    await learnCustomer(li);
    const state = cfApi.inputState(li);
    if (state !== c.state) {
      await db.update(cameras).set({ state, stateAt: now, checkedAt: now, error: null }).where(eq(cameras.id, c.id));
      await announceCamera({ ...c, state }, league.timezone);
    } else {
      await db.update(cameras).set({ checkedAt: now, error: null }).where(eq(cameras.id, c.id));
    }
    if (opts.videos !== false) {
      for (const v of await cfApi.inputVideos(c.inputId, now.getTime() - 12 * HOUR)) await saveFromService(v, c, league);
    }
    return state;
  } catch (e) {
    await db.update(cameras).set({ checkedAt: now, error: (e as Error).message.slice(0, 300) }).where(eq(cameras.id, c.id));
    throw e;
  }
}

/** A Cloudflare video, saved as a recording here; the pages showing its game hear of it. */
export async function saveFromService(v: cfApi.CfVideo, cam: CameraRow, league: LeagueTz): Promise<void> {
  await learnCustomer(v);
  const r = await saveVideo(league, cfApi.toRecord(v, cam.id), cam);
  if (r.changed) await announceVideo(league.id, [r.gameId], { menu: r.created });
}

/** The camera a live input belongs to (now, or before its key was changed). */
export async function cameraByInput(uid: string): Promise<CameraRow | null> {
  const [c] = await db.select().from(cameras).where(and(
    eq(cameras.provider, 'cloudflare'),
    or(eq(cameras.inputId, uid), sql`${uid} = any(${cameras.oldInputs})`),
  )).limit(1);
  return c ?? null;
}

/** A notice from Cloudflare (already checked): a recording started, is ready, or failed. */
export async function handleStreamNotice(body: unknown): Promise<'saved' | 'ignored'> {
  const b = (body ?? {}) as { uid?: string; video?: cfApi.CfVideo; result?: cfApi.CfVideo };
  const v = (b.uid ? b : b.video || b.result) as cfApi.CfVideo | undefined;
  if (!v?.uid || !v.liveInput) return 'ignored';
  const cam = await cameraByInput(String(v.liveInput));
  if (!cam) return 'ignored';
  await saveFromService(v, cam, await leagueTz(cam.leagueId));
  return 'saved';
}

// ---------------------------------------------------------------------------------------------
// Every few minutes
// ---------------------------------------------------------------------------------------------

/** Cameras with a game near, and recordings Cloudflare is still saving. */
export async function serviceTick(now = Date.now()): Promise<{ cameras: number; videos: number; errors: number }> {
  const out = { cameras: 0, videos: 0, errors: 0 };
  const cams = await db.select().from(cameras).where(and(eq(cameras.provider, 'cloudflare'), isNotNull(cameras.inputId)));
  const tzs = new Map<number, string>();
  for (const c of cams) {
    let tz = tzs.get(c.leagueId);
    if (!tz) {
      tz = (await leagueTz(c.leagueId)).timezone;
      tzs.set(c.leagueId, tz);
    }
    const today = todayIn(tz, now);
    const list = await cameraGames(c, addDays(today, -1), addDays(today, 1));
    const near = list.some(g => g.status === 'live' || (now >= puckDrop(g, tz) - 90 * MIN && now <= gameEnd(g, tz) + HOUR));
    if (!near && c.state !== 'on') continue;
    try {
      await refreshCamera(c);
      out.cameras++;
    } catch {
      out.errors++; // kept on the camera; the office shows it
    }
  }
  // recordings still being saved, when no notice came
  const saving = await db.select().from(videos).where(and(
    eq(videos.provider, 'cloudflare'), inArray(videos.status, ['recording', 'processing']),
    gte(videos.createdAt, new Date(now - 2 * DAY)),
  )).limit(100);
  for (const v of saving) {
    try {
      const r = await cfApi.getVideo(v.videoId);
      if (!r?.uid) continue;
      const cam = cams.find(c => c.id === v.cameraId) ?? null;
      const league = await leagueTz(v.leagueId);
      if (cam) await saveFromService(r, cam, league);
      else {
        await learnCustomer(r);
        const s = await saveVideo(league, cfApi.toRecord(r, v.cameraId), null);
        if (s.changed) await announceVideo(league.id, [s.gameId]);
      }
      out.videos++;
    } catch (e) {
      if ((e as cfApi.VideoServiceError).status === 404) {
        await db.update(videos).set({ status: 'error', error: 'Deleted at Cloudflare' }).where(eq(videos.id, v.id));
        await announceVideo(v.leagueId, [v.gameId]);
      } else out.errors++;
    }
  }
  return out;
}

/**
 * Demo cameras: a live game is being recorded, and a finished one gets its sample replay (games
 * from the last few days, or only `gameIds`). Returns the games whose video changed.
 */
export async function demoTick(opts: { gameIds?: number[]; now?: number } = {}): Promise<number[]> {
  const now = opts.now ?? Date.now();
  const demoLeagues = await db.selectDistinct({ leagueId: cameras.leagueId }).from(cameras).where(eq(cameras.provider, 'demo'));
  const changed: number[] = [];
  for (const { leagueId } of demoLeagues) {
    const league = await leagueTz(leagueId);
    const cams = await leagueCameras(leagueId);
    const tm = await leagueTeams(leagueId);
    const home = new Map([...tm.values()].map(t => [t.id, t.homeVenueId ?? null]));
    const since = addDays(todayIn(league.timezone, now), -3);
    const list = await db.select().from(games).where(and(
      eq(games.leagueId, leagueId),
      opts.gameIds?.length ? inArray(games.id, opts.gameIds) : or(eq(games.status, 'live'), and(eq(games.status, 'final'), gte(games.date, since))),
    ));
    const mine = list.map(g => ({ g, cam: resolveCamera(g, cams, home) })).filter(x => x.cam?.provider === 'demo' && (x.g.status === 'live' || x.g.status === 'final'));
    if (!mine.length) continue;
    const have = await db.select().from(videos).where(and(eq(videos.provider, 'demo'), inArray(videos.gameId, mine.map(x => x.g.id))));
    const byGame = new Map<number, VideoRow[]>();
    for (const v of have) byGame.set(v.gameId!, [...(byGame.get(v.gameId!) || []), v]);
    let menu = false;
    for (const { g, cam } of mine) {
      const vids = byGame.get(g.id) || [];
      if (g.status === 'live') {
        if (vids.some(v => v.status === 'recording')) continue;
        if (vids.length) continue; // already recorded (a game reopened after its replay was made)
        const r = await db.insert(videos).values({
          leagueId, provider: 'demo', videoId: `live-${g.id}`, cameraId: cam!.id, gameId: g.id, matched: 'auto', status: 'recording',
          startedAt: new Date(Math.min(now, puckDrop(g, league.timezone)) - 15 * MIN),
        }).onConflictDoNothing().returning({ id: videos.id });
        if (r.length) {
          changed.push(g.id);
          menu = true;
        }
        continue;
      }
      // final
      const recording = vids.filter(v => v.status === 'recording' || v.status === 'processing');
      if (recording.length) {
        for (const v of recording) {
          const start = v.startedAt?.getTime() ?? puckDrop(g, league.timezone);
          const end = Math.max(start + 30 * MIN, Math.min(now, gameEnd(g, league.timezone)));
          await db.update(videos).set({ status: 'ready', readyAt: new Date(now), durationSec: Math.round((end - start) / 1000) }).where(eq(videos.id, v.id));
        }
        changed.push(g.id);
      } else if (!vids.length && (opts.gameIds?.length || now - gameEnd(g, league.timezone) < 12 * HOUR)) {
        // only games that just ended: one the office deleted stays deleted
        const start = puckDrop(g, league.timezone) - 15 * MIN;
        const r = await db.insert(videos).values({
          leagueId, provider: 'demo', videoId: `sample-${g.id}`, cameraId: cam!.id, gameId: g.id, matched: 'auto', status: 'ready',
          startedAt: new Date(start), readyAt: new Date(now), durationSec: Math.round((gameEnd(g, league.timezone) - start) / 1000),
        }).onConflictDoNothing().returning({ id: videos.id });
        if (r.length) {
          changed.push(g.id);
          menu = true;
        }
      }
    }
    if (changed.length) await announceVideo(leagueId, changed.filter(id => list.some(g => g.id === id)), { menu });
  }
  return changed;
}

/** One pass of the sync job. */
export async function syncVideo(): Promise<void> {
  await demoTick();
  if (!cfApi.streamConfigured()) return;
  const setup = await ensureStreamSetup();
  if (!setup.ok) return;
  await serviceTick();
}
