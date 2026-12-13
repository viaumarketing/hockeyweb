// Cloudflare Stream: the video service behind real cameras.
//
//  - A camera is a "live input": an address and a stream key the encoder at the rink (OBS, a phone
//    app, a hardware encoder) sends to. The input records every broadcast automatically.
//  - Each broadcast becomes a video at Cloudflare, which the platform turns into a game's replay.
//  - Videos are only played through links the platform signs (signing.ts), so who may watch is
//    decided here, not by whoever holds a link.
//
// Everything here talks to the Cloudflare API (CLOUDFLARE_API_BASE can point it elsewhere, for
// tests). Without CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN nothing is called.
import type { CameraIngest } from '@/db/schema/types';
import { env } from '@/lib/env';

export class VideoServiceError extends Error {
  status?: number;
  code?: number;
  constructor(message: string, opts: { status?: number; code?: number } = {}) {
    super(message);
    this.name = 'VideoServiceError';
    this.status = opts.status;
    this.code = opts.code;
  }
}

export interface CfLiveInput {
  uid: string;
  rtmps?: { url?: string; streamKey?: string } | null;
  srt?: { url?: string; streamId?: string; passphrase?: string } | null;
  webRTC?: { url?: string } | null;
  status?: string | { current?: { state?: string; reason?: string } | null } | null;
  meta?: Record<string, unknown> | null;
  created?: string;
}

export interface CfVideo {
  uid: string;
  liveInput?: string | null;
  status?: { state?: string; errorReasonCode?: string; errorReasonText?: string } | null;
  readyToStream?: boolean;
  duration?: number;
  created?: string;
  preview?: string;
  thumbnail?: string;
  playback?: { hls?: string; dash?: string } | null;
  customerCode?: string;
}

export interface CfSigningKey {
  id: string;
  pem: string;
  jwk?: string;
  created?: string;
}

export interface CfWebhook {
  notificationUrl?: string;
  secret?: string;
  modified?: string;
}

/** A recording, as the platform keeps it (the videos table). */
export interface VideoRecord {
  provider: string;
  videoId: string;
  cameraId: number | null;
  status: 'recording' | 'processing' | 'ready' | 'error';
  durationSec: number | null;
  startedAt: Date | null;
  error: string | null;
}

export function streamConfigured(): boolean {
  return !!(env.cloudflareAccountId && env.cloudflareStreamToken);
}

const apiBase = () => env.cloudflareApiBase.replace(/\/+$/, '');

/** One call to the Stream API; the result's `result`, or a VideoServiceError. */
export async function cf<T = unknown>(method: string, path: string, body?: unknown, query?: Record<string, string>): Promise<T> {
  const account = env.cloudflareAccountId;
  const token = env.cloudflareStreamToken;
  if (!account || !token) throw new VideoServiceError('Cloudflare Stream is not set up (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN).');
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/accounts/${encodeURIComponent(account)}/stream${path}${qs}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    });
  } catch (e) {
    const err = e as Error;
    throw new VideoServiceError(`Couldn't reach Cloudflare: ${err.name === 'TimeoutError' ? 'no answer in 15 seconds' : err.message}`);
  }
  const text = await res.text().catch(() => '');
  let j: { success?: boolean; result?: unknown; errors?: { code?: number; message?: string }[] } | null = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    j = null;
  }
  if (!res.ok || (j && j.success === false)) {
    const er = j && Array.isArray(j.errors) ? j.errors[0] : null;
    const what = er?.message ? `${er.message}${er.code ? ` (code ${er.code})` : ''}` : `HTTP ${res.status}`;
    throw new VideoServiceError(`Cloudflare said: ${what}`, { status: res.status, code: er?.code });
  }
  return (j ? j.result : null) as T;
}

// ---- live inputs (cameras) ----

export const listLiveInputs = () => cf<CfLiveInput[] | { liveInputs?: CfLiveInput[] }>('GET', '/live_inputs');

export function createLiveInput(name: string): Promise<CfLiveInput> {
  return cf<CfLiveInput>('POST', '/live_inputs', {
    meta: { name: name.slice(0, 120) },
    // every broadcast is recorded; its videos only play with a signed link
    recording: { mode: 'automatic', requireSignedURLs: true, timeoutSeconds: 0 },
  });
}

export const getLiveInput = (uid: string) => cf<CfLiveInput>('GET', `/live_inputs/${encodeURIComponent(uid)}`);
export const deleteLiveInput = (uid: string) => cf<null>('DELETE', `/live_inputs/${encodeURIComponent(uid)}`);

/** Whether a camera is sending video now: 'on' while its live input is connected. */
export function inputState(li: CfLiveInput | null | undefined): 'on' | 'off' {
  const s = li?.status;
  const v = typeof s === 'string' ? s : s?.current ? s.current.state || s.current.reason : null;
  return v && ['connected', 'reconnected', 'reconnecting', 'new_configuration_accepted'].includes(v) ? 'on' : 'off';
}

/** Where the encoder sends its video. SRT settings go in one address, as encoders take them. */
export function ingestFrom(li: CfLiveInput): CameraIngest {
  const out: CameraIngest = {};
  if (li.rtmps?.url) {
    out.rtmpsUrl = li.rtmps.url;
    out.streamKey = li.rtmps.streamKey || '';
  }
  if (li.srt?.url) {
    const q = new URLSearchParams();
    if (li.srt.streamId) q.set('streamid', li.srt.streamId);
    if (li.srt.passphrase) q.set('passphrase', li.srt.passphrase);
    const qs = q.toString();
    out.srtUrl = qs ? `${li.srt.url}?${qs}` : li.srt.url;
  }
  if (li.webRTC?.url) out.webRtcUrl = li.webRTC.url;
  return out;
}

// ---- videos (recordings) ----

const HOUR = 3_600_000;

/**
 * Recordings of a live input since a time. Asked of the video list (filtered by live input); a
 * video only counts when it says it came from this input. Older API versions only answer the
 * input's own video list, which is used then.
 */
export async function inputVideos(uid: string, sinceMs: number): Promise<CfVideo[]> {
  let list: unknown;
  let strict = true;
  try {
    list = await cf('GET', '', undefined, { live_input_id: uid, start: new Date(sinceMs).toISOString() });
  } catch (e) {
    const err = e as VideoServiceError;
    if (!(err.status && err.status >= 400 && err.status < 500) || err.status === 401 || err.status === 403) throw e;
    list = await cf('GET', `/live_inputs/${encodeURIComponent(uid)}/videos`);
    strict = false;
  }
  const arr: CfVideo[] = Array.isArray(list) ? list : list && Array.isArray((list as { videos?: CfVideo[] }).videos) ? (list as { videos: CfVideo[] }).videos : [];
  return arr.filter(v => v && v.uid
    && (strict ? v.liveInput === uid : !v.liveInput || v.liveInput === uid)
    && !(Date.parse(v.created || '') < sinceMs - HOUR));
}

export const getVideo = (uid: string) => cf<CfVideo>('GET', `/${encodeURIComponent(uid)}`);
export const deleteVideoAt = (uid: string) => cf<null>('DELETE', `/${encodeURIComponent(uid)}`);

/** A Cloudflare video as a recording here. */
export function toRecord(v: CfVideo, cameraId: number | null): VideoRecord {
  const state = v.status?.state;
  const status: VideoRecord['status'] = state === 'live-inprogress'
    ? 'recording'
    : state === 'error'
      ? 'error'
      : v.readyToStream || state === 'ready' ? 'ready' : 'processing';
  const created = Date.parse(v.created || '');
  return {
    provider: 'cloudflare',
    videoId: String(v.uid),
    cameraId,
    status,
    durationSec: Number(v.duration) > 0 ? Math.round(Number(v.duration)) : null,
    startedAt: Number.isFinite(created) ? new Date(created) : null,
    error: status === 'error'
      ? String(v.status?.errorReasonText || v.status?.errorReasonCode || "Cloudflare couldn't process this recording").slice(0, 300)
      : null,
  };
}

/** The account's video address (customer-<code>.cloudflarestream.com), from any video or input. */
export function customerCodeOf(o: unknown): string | null {
  if (!o || typeof o !== 'object') return null;
  const x = o as CfVideo & { webRTC?: { url?: string } | null; webRTCPlayback?: { url?: string } | null };
  let code = x.customerCode;
  if (!code) {
    // a video's links, or a live input's WebRTC addresses (so a new account learns it before its first video)
    for (const u of [x.playback?.hls, x.playback?.dash, x.preview, x.thumbnail, x.webRTC?.url, x.webRTCPlayback?.url]) {
      const m = /^https:\/\/customer-([a-z0-9]+)\.cloudflarestream\.com\//i.exec(u || '');
      if (m) {
        code = m[1];
        break;
      }
    }
  }
  return code && /^[a-z0-9]{4,64}$/i.test(code) ? code : null;
}

// ---- account setup ----

export const createSigningKey = () => cf<CfSigningKey>('POST', '/keys');
export const setWebhook = (notificationUrl: string) => cf<CfWebhook>('PUT', '/webhook', { notificationUrl });
