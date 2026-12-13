// The platform's Cloudflare Stream account, against a fake Stream API on localhost: setting it
// up, cameras getting their live input, signed playback links, camera checks, recordings, and
// the webhook (signed notices only).
import { generateKeyPairSync, verify } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { makeCamera, makeGameAt, makeLeague, type Fx } from './fixtures';

const up = await dbAvailable();

type Json = Record<string, unknown>;
const fake = {
  inputs: new Map<string, Json>(),
  videos: new Map<string, Json>(),
  keysMade: 0,
  webhook: null as string | null,
  calls: [] as string[],
  n: 0,
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM_B64 = Buffer.from(privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()).toString('base64');

function handle(method: string, path: string, query: URLSearchParams, body: Json | undefined): { status: number; result?: unknown } {
  const base = '/client/v4/accounts/acct-test/stream';
  if (!path.startsWith(base)) return { status: 404 };
  const p = path.slice(base.length);
  let m: RegExpExecArray | null;
  if (p === '/live_inputs' && method === 'GET') return { status: 200, result: [...fake.inputs.values()] };
  if (p === '/live_inputs' && method === 'POST') {
    const uid = `li-${++fake.n}`;
    const li = {
      uid, meta: body?.meta, recording: body?.recording, status: null,
      rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', streamKey: `sk-${fake.n}` },
      srt: { url: 'srt://live.cloudflare.com:778', streamId: `sid-${fake.n}`, passphrase: `pp-${fake.n}` },
      webRTC: { url: `https://customer-fakecode1.cloudflarestream.com/${uid}/webRTC/publish` },
    };
    fake.inputs.set(uid, li);
    return { status: 200, result: li };
  }
  if ((m = /^\/live_inputs\/([^/]+)$/.exec(p))) {
    const li = fake.inputs.get(decodeURIComponent(m[1]));
    if (!li) return { status: 404 };
    if (method === 'DELETE') fake.inputs.delete(String(li.uid));
    return { status: 200, result: method === 'DELETE' ? null : li };
  }
  if (p === '/keys' && method === 'POST') {
    fake.keysMade++;
    return { status: 200, result: { id: 'kid-test', pem: PEM_B64, jwk: 'unused' } };
  }
  if (p === '/webhook' && method === 'PUT') {
    fake.webhook = String(body?.notificationUrl);
    return { status: 200, result: { notificationUrl: fake.webhook, secret: 'whsec-test' } };
  }
  if (p === '' && method === 'GET') {
    const li = query.get('live_input_id');
    return { status: 200, result: [...fake.videos.values()].filter(v => !li || v.liveInput === li) };
  }
  if ((m = /^\/([^/]+)$/.exec(p))) {
    const v = fake.videos.get(decodeURIComponent(m[1]));
    return v ? { status: 200, result: v } : { status: 404 };
  }
  return { status: 404 };
}

describe.skipIf(!up)('with Cloudflare Stream', async () => {
  const { db } = await import('@/db');
  const { cameras, videos } = await import('@/db/schema');
  const { clearVideoSecretCache, getVideoSecret } = await import('@/lib/video/secrets');
  const { ensureStreamSetup, refreshCamera, rotateCameraKey, serviceTick, handleStreamNotice } = await import('@/lib/video/sync');
  const { liveSource, replaySource } = await import('@/lib/video/playback');
  const { streamPlayable, videoStates } = await import('@/lib/video/state');
  const { readToken, webhookSignature } = await import('@/lib/video/signing');
  const { POST: webhook } = await import('@/app/api/video/webhook/route');

  let server: http.Server;
  const saved = { ...process.env };
  let fx: Fx;

  beforeAll(async () => {
    await truncateAll();
    clearVideoSecretCache();
    server = http.createServer((req, res) => {
      let data = '';
      req.on('data', c => (data += c));
      req.on('end', () => {
        const u = new URL(req.url!, 'http://x');
        fake.calls.push(`${req.method} ${u.pathname}`);
        if (req.headers.authorization !== 'Bearer token-test') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }));
          return;
        }
        const r = handle(req.method!, u.pathname, u.searchParams, data ? JSON.parse(data) : undefined);
        res.writeHead(r.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r.status < 300
          ? { success: true, errors: [], result: r.result ?? null }
          : { success: false, errors: [{ code: 10003, message: 'Not found' }], result: null }));
      });
    });
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    process.env.CLOUDFLARE_API_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}/client/v4`;
    process.env.CLOUDFLARE_ACCOUNT_ID = 'acct-test';
    process.env.CLOUDFLARE_STREAM_TOKEN = 'token-test';
    process.env.APP_URL = 'http://localhost:3000';
    fx = await makeLeague();
  });

  afterAll(async () => {
    for (const k of ['CLOUDFLARE_API_BASE', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN', 'APP_URL']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await new Promise(ok => server.close(ok));
  });

  const post = (body: string, sig: string | null) => webhook(new Request('https://hockey.example/api/video/webhook', {
    method: 'POST', body, headers: sig ? { 'Webhook-Signature': sig } : {},
  }));

  it('turns notices away until the webhook is set up', async () => {
    expect((await post('{}', webhookSignature('{}', 'whsec-test'))).status).toBe(404);
  });

  it('sets up the account: a key to sign links; no webhook without a public https address', async () => {
    expect(await streamPlayable()).toBe(false);
    const r = await ensureStreamSetup();
    expect(r).toMatchObject({ ok: true, keyMade: true });
    expect(r.hookError).toMatch(/https/);
    expect(fake.webhook).toBeNull();
    expect(await getVideoSecret('stream.key')).toMatchObject({ id: 'kid-test', pem: PEM_B64 });
    expect(await streamPlayable()).toBe(true);
    await ensureStreamSetup();
    expect(fake.keysMade).toBe(1);
  });

  it('registers the webhook once the platform has a public address', async () => {
    process.env.APP_URL = 'https://hockey.example';
    const r = await ensureStreamSetup({ force: true });
    expect(r.ok).toBe(true);
    expect(r.hookError).toBeNull();
    expect(fake.webhook).toBe('https://hockey.example/api/video/webhook');
    expect(await getVideoSecret('stream.webhook')).toMatchObject({ secret: 'whsec-test', url: 'https://hockey.example/api/video/webhook' });
    expect(fake.keysMade).toBe(1);
  });

  it('gives a waiting camera its live input, and plays it only through a signed link', async () => {
    const cam = await makeCamera(fx, { provider: 'none' });
    const r = await ensureStreamSetup();
    expect(r.connected).toBe(1);
    const [c] = await db.select().from(cameras).where(eq(cameras.id, cam.id));
    expect(c).toMatchObject({
      provider: 'cloudflare', inputId: 'li-1', error: null,
      ingest: { rtmpsUrl: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'sk-1', srtUrl: 'srt://live.cloudflare.com:778?streamid=sid-1&passphrase=pp-1' },
    });
    expect(fake.inputs.get('li-1')?.recording).toEqual({ mode: 'automatic', requireSignedURLs: true, timeoutSeconds: 0 });
    expect(await getVideoSecret('stream.customer')).toBe('fakecode1');

    const src = (await liveSource(c, '#ff0000'))!;
    expect(src).toMatchObject({ kind: 'iframe', live: true, sample: false });
    const url = new URL(src.src);
    expect(url.host).toBe('customer-fakecode1.cloudflarestream.com');
    expect(url.searchParams.get('autoplay')).toBe('true');
    const token = url.pathname.split('/')[1];
    const [h, cl, s] = token.split('.');
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${cl}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
    expect(readToken(token)!.claims.sub).toBe('li-1');
    // the player link never carries the stream key
    expect(src.src).not.toContain('sk-1');
  });

  it('checks a camera at the rink, and saves the recording of the game it is streaming', async () => {
    const [c] = await db.select().from(cameras).where(eq(cameras.inputId, 'li-1'));
    const g = await makeGameAt(fx, 20, { status: 'live' });
    fake.inputs.get('li-1')!.status = { current: { state: 'connected' } };
    fake.videos.set('cfv-1', { uid: 'cfv-1', liveInput: 'li-1', created: new Date(Date.now() - 25 * 60_000).toISOString(), status: { state: 'live-inprogress' } });
    fake.videos.set('cfv-other', { uid: 'cfv-other', liveInput: 'li-999', created: new Date().toISOString(), status: { state: 'live-inprogress' } });
    expect(await refreshCamera(c)).toBe('on');
    const [after] = await db.select().from(cameras).where(eq(cameras.id, c.id));
    expect(after.state).toBe('on');
    const rows = await db.select().from(videos).where(eq(videos.cameraId, c.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ videoId: 'cfv-1', status: 'recording', gameId: g.id, matched: 'auto' });
    const st = (await videoStates(fx.league, [g])).get(g.id);
    expect(st).toMatchObject({ state: 'live', onAir: true });
  });

  it('takes a notice only when it is signed with the webhook’s secret', async () => {
    const body = JSON.stringify({
      uid: 'cfv-1', liveInput: 'li-1', readyToStream: true, duration: 5400.4, status: { state: 'ready' },
      created: new Date(Date.now() - 25 * 60_000).toISOString(), playback: { hls: 'https://customer-fakecode1.cloudflarestream.com/cfv-1/manifest/video.m3u8' },
    });
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, webhookSignature(body, 'whsec-wrong'))).status).toBe(401);
    expect((await post(body, webhookSignature(body, 'whsec-test', Math.floor(Date.now() / 1000) - 3600))).status).toBe(401);
    expect((await post(`${body} `, webhookSignature(body, 'whsec-test'))).status).toBe(401);
    let [v] = await db.select().from(videos).where(eq(videos.videoId, 'cfv-1'));
    expect(v.status).toBe('recording');
    const res = await post(body, webhookSignature(body, 'whsec-test'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: 'saved' });
    [v] = await db.select().from(videos).where(eq(videos.videoId, 'cfv-1'));
    expect(v).toMatchObject({ status: 'ready', durationSec: 5400 });
    expect((await post('not json', webhookSignature('not json', 'whsec-test'))).status).toBe(400);
    // the replay plays through a signed link with a still from it
    const src = (await replaySource(v))!;
    expect(src.kind).toBe('iframe');
    expect(readToken(new URL(src.src).pathname.split('/')[1])!.claims.sub).toBe('cfv-1');
    expect(src.poster).toMatch(/^https:\/\/customer-fakecode1\.cloudflarestream\.com\/[^/]+\/thumbnails\/thumbnail\.jpg\?time=600s/);
  });

  it('looks up recordings still being saved when no notice came', async () => {
    const [c] = await db.select().from(cameras).where(eq(cameras.inputId, 'li-1'));
    const base = { leagueId: fx.league.id, provider: 'cloudflare', cameraId: c.id, status: 'processing', startedAt: new Date(Date.now() - 3600_000) };
    await db.insert(videos).values([{ ...base, videoId: 'cfv-2' }, { ...base, videoId: 'cfv-gone' }]);
    fake.videos.set('cfv-2', { uid: 'cfv-2', liveInput: 'li-1', readyToStream: true, duration: 3000, status: { state: 'ready' }, created: base.startedAt.toISOString() });
    const r = await serviceTick();
    expect(r.errors).toBe(0);
    const rows = await db.select().from(videos).where(eq(videos.cameraId, c.id));
    expect(rows.find(x => x.videoId === 'cfv-2')).toMatchObject({ status: 'ready', durationSec: 3000 });
    expect(rows.find(x => x.videoId === 'cfv-gone')).toMatchObject({ status: 'error', error: 'Deleted at Cloudflare' });
  });

  it('a new stream key replaces the live input; recordings under the old key still find their camera', async () => {
    const [c] = await db.select().from(cameras).where(eq(cameras.inputId, 'li-1'));
    expect(await rotateCameraKey(c, null)).toEqual({ warning: null });
    const [after] = await db.select().from(cameras).where(eq(cameras.id, c.id));
    expect(after).toMatchObject({ inputId: 'li-2', oldInputs: ['li-1'], state: 'off', ingest: { streamKey: 'sk-2' } });
    expect(fake.inputs.has('li-1')).toBe(false);
    expect(await handleStreamNotice({ uid: 'cfv-late', liveInput: 'li-1', status: { state: 'ready' }, readyToStream: true, created: new Date().toISOString() })).toBe('saved');
    const [late] = await db.select().from(videos).where(eq(videos.videoId, 'cfv-late'));
    expect(late.cameraId).toBe(c.id);
  });

  it('a refused token shows on the setup check', async () => {
    process.env.CLOUDFLARE_STREAM_TOKEN = 'token-revoked';
    try {
      const r = await ensureStreamSetup({ force: true });
      expect(r.ok).toBe(false);
      expect(r.error).toBe('Cloudflare said: Authentication error (code 10000)');
      expect(await getVideoSecret('stream.check')).toMatchObject({ ok: false, error: r.error });
    } finally {
      process.env.CLOUDFLARE_STREAM_TOKEN = 'token-test';
    }
  });
});
