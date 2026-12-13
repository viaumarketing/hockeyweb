// The Cloudflare Stream client, against a fake Stream API on localhost (never the real one).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createLiveInput, createSigningKey, customerCodeOf, deleteLiveInput, getLiveInput, ingestFrom, inputState, inputVideos,
  listLiveInputs, setWebhook, streamConfigured, toRecord, VideoServiceError, type CfVideo,
} from '@/lib/video/cloudflare';

interface Seen { method: string; path: string; query: URLSearchParams; auth: string | undefined; body: unknown }
const seen: Seen[] = [];
type Reply = { status?: number; body?: unknown; raw?: string };
let route: (r: Seen) => Reply = () => ({ body: { success: true, result: null } });
let server: http.Server;
const saved = { ...process.env };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const s: Seen = { method: req.method!, path: u.pathname, query: u.searchParams, auth: req.headers.authorization, body: data ? JSON.parse(data) : undefined };
      seen.push(s);
      const r = route(s);
      res.writeHead(r.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(r.raw ?? JSON.stringify(r.body ?? { success: true, result: null }));
    });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  process.env.CLOUDFLARE_API_BASE = `http://127.0.0.1:${port}/client/v4/`;
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acct123';
  process.env.CLOUDFLARE_STREAM_TOKEN = 'token-xyz';
});

afterAll(async () => {
  for (const k of ['CLOUDFLARE_API_BASE', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await new Promise(ok => server.close(ok));
});

beforeEach(() => {
  seen.length = 0;
  route = () => ({ body: { success: true, result: null } });
});

const ok = (result: unknown): Reply => ({ body: { success: true, errors: [], result } });
const BASE = '/client/v4/accounts/acct123/stream';

describe('the Stream API client', () => {
  it('calls the account’s Stream API with its token', async () => {
    route = () => ok([{ uid: 'li-1' }]);
    expect(streamConfigured()).toBe(true);
    expect(await listLiveInputs()).toEqual([{ uid: 'li-1' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].path).toBe(`${BASE}/live_inputs`);
    expect(seen[0].auth).toBe('Bearer token-xyz');
  });

  it('makes a live input that records every broadcast, playable only with a signed link', async () => {
    route = () => ok({ uid: 'li-new', rtmps: { url: 'rtmps://live.example:443/live/', streamKey: 'key-1' } });
    const li = await createLiveInput('GLJHL · Centre ice');
    expect(li.uid).toBe('li-new');
    expect(seen[0].method).toBe('POST');
    expect(seen[0].path).toBe(`${BASE}/live_inputs`);
    expect(seen[0].body).toEqual({
      meta: { name: 'GLJHL · Centre ice' },
      recording: { mode: 'automatic', requireSignedURLs: true, timeoutSeconds: 0 },
    });
  });

  it('turns Cloudflare’s errors into a message the office can show', async () => {
    route = () => ({ status: 404, body: { success: false, errors: [{ code: 10003, message: 'Live input not found' }], result: null } });
    const err = await getLiveInput('nope').catch(e => e);
    expect(err).toBeInstanceOf(VideoServiceError);
    expect(err.message).toBe('Cloudflare said: Live input not found (code 10003)');
    expect(err.status).toBe(404);
    expect(err.code).toBe(10003);
  });

  it('an answer that isn’t JSON, or says it failed, is an error too', async () => {
    route = () => ({ status: 502, raw: '<html>Bad gateway</html>' });
    await expect(listLiveInputs()).rejects.toThrow('Cloudflare said: HTTP 502');
    route = () => ({ status: 200, body: { success: false, errors: [{ message: 'Authentication error', code: 10000 }] } });
    await expect(listLiveInputs()).rejects.toThrow('Authentication error (code 10000)');
  });

  it('escapes ids in paths', async () => {
    await deleteLiveInput('a/b?c');
    expect(seen[0].method).toBe('DELETE');
    expect(seen[0].path).toBe(`${BASE}/live_inputs/a%2Fb%3Fc`);
  });

  it('makes the signing key and registers the webhook', async () => {
    route = r => (r.path.endsWith('/keys') ? ok({ id: 'kid', pem: 'LS0t', jwk: 'x' }) : ok({ notificationUrl: (r.body as { notificationUrl: string }).notificationUrl, secret: 'whsec' }));
    expect(await createSigningKey()).toMatchObject({ id: 'kid', pem: 'LS0t' });
    expect(seen[0]).toMatchObject({ method: 'POST', path: `${BASE}/keys` });
    expect(await setWebhook('https://hockey.example/api/video/webhook')).toEqual({ notificationUrl: 'https://hockey.example/api/video/webhook', secret: 'whsec' });
    expect(seen[1]).toMatchObject({ method: 'PUT', path: `${BASE}/webhook`, body: { notificationUrl: 'https://hockey.example/api/video/webhook' } });
  });

  it('without an account or token, nothing is sent', async () => {
    const token = process.env.CLOUDFLARE_STREAM_TOKEN;
    delete process.env.CLOUDFLARE_STREAM_TOKEN;
    try {
      expect(streamConfigured()).toBe(false);
      await expect(listLiveInputs()).rejects.toThrow(/not set up/);
      expect(seen).toHaveLength(0);
    } finally {
      process.env.CLOUDFLARE_STREAM_TOKEN = token;
    }
  });
});

describe('recordings of a camera', () => {
  const since = Date.parse('2026-12-12T12:00:00Z');
  const v = (uid: string, liveInput: string | undefined, created = '2026-12-12T23:00:00Z'): CfVideo => ({ uid, liveInput, created });

  it('only the ones from this camera’s live input', async () => {
    route = () => ok([v('v1', 'li-1'), v('v2', 'li-2'), v('v3', undefined), v('v4', 'li-1', '2026-12-10T10:00:00Z')]);
    const list = await inputVideos('li-1', since);
    expect(list.map(x => x.uid)).toEqual(['v1']);
    expect(seen[0].path).toBe(BASE);
    expect(seen[0].query.get('live_input_id')).toBe('li-1');
  });

  it('falls back to the live input’s own list when the filter isn’t understood', async () => {
    route = r => (r.path === BASE ? { status: 400, body: { success: false, errors: [{ code: 10005, message: 'Bad filter' }] } } : ok({ videos: [v('v1', 'li-1'), v('v2', undefined)] }));
    const list = await inputVideos('li-1', since);
    expect(list.map(x => x.uid)).toEqual(['v1', 'v2']);
    expect(seen[1].path).toBe(`${BASE}/live_inputs/li-1/videos`);
  });

  it('a refused token is not papered over', async () => {
    route = () => ({ status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] } });
    await expect(inputVideos('li-1', since)).rejects.toThrow('Authentication error');
    expect(seen).toHaveLength(1);
  });
});

describe('reading Cloudflare’s answers', () => {
  it('a camera is on air while its input is connected', () => {
    expect(inputState({ uid: 'x', status: { current: { state: 'connected' } } })).toBe('on');
    expect(inputState({ uid: 'x', status: { current: { reason: 'reconnecting' } } })).toBe('on');
    expect(inputState({ uid: 'x', status: { current: { state: 'disconnected' } } })).toBe('off');
    expect(inputState({ uid: 'x', status: null })).toBe('off');
    expect(inputState(null)).toBe('off');
  });

  it('the encoder settings, with SRT in one address', () => {
    expect(ingestFrom({
      uid: 'x',
      rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'secret-key' },
      srt: { url: 'srt://live.cloudflare.com:778', streamId: 'sid', passphrase: 'pass' },
      webRTC: { url: 'https://customer-abc.cloudflarestream.com/xyz/webRTC/publish' },
    })).toEqual({
      rtmpsUrl: 'rtmps://live.cloudflare.com:443/live/',
      streamKey: 'secret-key',
      srtUrl: 'srt://live.cloudflare.com:778?streamid=sid&passphrase=pass',
      webRtcUrl: 'https://customer-abc.cloudflarestream.com/xyz/webRTC/publish',
    });
  });

  it('a video’s state as a recording’s status', () => {
    const base = { uid: 'v1', created: '2026-12-12T23:45:10Z', duration: 7261.6 } as CfVideo;
    expect(toRecord({ ...base, status: { state: 'live-inprogress' } }, 3)).toMatchObject({ status: 'recording', cameraId: 3, provider: 'cloudflare', videoId: 'v1' });
    expect(toRecord({ ...base, status: { state: 'inprogress' } }, 3).status).toBe('processing');
    expect(toRecord({ ...base, readyToStream: true, status: { state: 'ready' } }, 3)).toMatchObject({ status: 'ready', durationSec: 7262, error: null });
    expect(toRecord({ ...base, status: { state: 'error', errorReasonText: 'Input too short' } }, 3)).toMatchObject({ status: 'error', error: 'Input too short' });
    expect(toRecord({ ...base, duration: -1 }, null).durationSec).toBeNull();
    expect(toRecord(base, null).startedAt?.toISOString()).toBe('2026-12-12T23:45:10.000Z');
  });

  it('the account’s video address, from any link Cloudflare sends', () => {
    expect(customerCodeOf({ customerCode: 'f33zs165nr7gyfy4' })).toBe('f33zs165nr7gyfy4');
    expect(customerCodeOf({ playback: { hls: 'https://customer-m033z5x00ks6nunl.cloudflarestream.com/abc/manifest/video.m3u8' } })).toBe('m033z5x00ks6nunl');
    expect(customerCodeOf({ preview: 'https://evil.example/customer-abc/x' })).toBeNull();
    expect(customerCodeOf({ customerCode: 'bad code!' })).toBeNull();
    expect(customerCodeOf(null)).toBeNull();
  });
});
