// Signed playback tokens for Cloudflare Stream, and the check on its webhook notices.
import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readToken, signStreamToken, tokenExpiry, verifyWebhookSignature, webhookSignature } from '@/lib/video/signing';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const key = { id: 'kid-1', pem };
const HOUR = 3_600_000;

describe('playback tokens', () => {
  const now = Date.UTC(2026, 11, 13, 19, 5);

  it('are RS256 tokens signed with the platform key, for one video', () => {
    const t = signStreamToken('video-uid-1', key, now);
    const [h, c, s] = t.split('.');
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
    const r = readToken(t)!;
    expect(r.header).toEqual({ alg: 'RS256', kid: 'kid-1' });
    expect(r.claims).toEqual({ sub: 'video-uid-1', kid: 'kid-1', exp: tokenExpiry(now) });
  });

  it('expire 6 to 8 hours after they are made, on fixed two-hour steps', () => {
    for (let m = 0; m < 24 * 60; m += 17) {
      const at = now + m * 60_000;
      const life = tokenExpiry(at) * 1000 - at;
      expect(life).toBeGreaterThanOrEqual(6 * HOUR);
      expect(life).toBeLessThanOrEqual(8 * HOUR);
      expect((tokenExpiry(at) * 1000) % (2 * HOUR)).toBe(0);
    }
  });

  it('are the same everywhere within a step, so a refreshed page keeps its player', () => {
    const stepStart = Math.floor(now / (2 * HOUR)) * 2 * HOUR;
    const a = signStreamToken('video-uid-2', key, stepStart + 60_000);
    const b = signStreamToken('video-uid-2', { id: 'kid-1', pem: Buffer.from(pem).toString('base64') }, stepStart + 2 * HOUR - 60_000);
    expect(b).toBe(a);
    expect(signStreamToken('video-uid-2', key, stepStart + 2 * HOUR + 60_000)).not.toBe(a);
  });

  it('differ for each video (a token never opens another video)', () => {
    expect(signStreamToken('video-a', key, now)).not.toBe(signStreamToken('video-b', key, now));
    expect(readToken(signStreamToken('live-input-x', key, now))!.claims.sub).toBe('live-input-x');
  });

  it('take the key as Cloudflare sends it (base64 of the PEM)', () => {
    const t = signStreamToken('video-c', { id: 'kid-2', pem: Buffer.from(pem).toString('base64') }, now);
    const [h, c, s] = t.split('.');
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
  });
});

describe('webhook signatures', () => {
  const secret = 'whsec_0123456789abcdef';
  const body = JSON.stringify({ uid: 'abc123', liveInput: 'li-1', readyToStream: true, status: { state: 'ready' } });
  const now = Date.UTC(2026, 11, 13, 21, 0, 0);
  const t = Math.floor(now / 1000);

  it('accepts a genuine notice', () => {
    const header = webhookSignature(body, secret, t);
    expect(header).toMatch(/^time=\d+,sig1=[a-f0-9]{64}$/);
    expect(verifyWebhookSignature(body, header, secret, now)).toBe(true);
    // spaces after the comma, as some proxies rewrite headers
    expect(verifyWebhookSignature(body, header.replace(',', ', '), secret, now)).toBe(true);
  });

  it('rejects a body that was changed', () => {
    const header = webhookSignature(body, secret, t);
    expect(verifyWebhookSignature(body.replace('abc123', 'abc124'), header, secret, now)).toBe(false);
    expect(verifyWebhookSignature(`${body} `, header, secret, now)).toBe(false);
  });

  it('rejects the wrong secret, or none', () => {
    const header = webhookSignature(body, secret, t);
    expect(verifyWebhookSignature(body, header, 'whsec_other', now)).toBe(false);
    expect(verifyWebhookSignature(body, header, '', now)).toBe(false);
    expect(verifyWebhookSignature(body, header, null, now)).toBe(false);
  });

  it('rejects old or future notices (a replay)', () => {
    expect(verifyWebhookSignature(body, webhookSignature(body, secret, t - 599), secret, now)).toBe(true);
    expect(verifyWebhookSignature(body, webhookSignature(body, secret, t - 601), secret, now)).toBe(false);
    expect(verifyWebhookSignature(body, webhookSignature(body, secret, t + 601), secret, now)).toBe(false);
  });

  it('rejects a time changed after signing', () => {
    const header = webhookSignature(body, secret, t);
    expect(verifyWebhookSignature(body, header.replace(`time=${t}`, `time=${t + 1}`), secret, now)).toBe(false);
  });

  it('rejects malformed headers', () => {
    const sig = webhookSignature(body, secret, t).split('sig1=')[1];
    for (const h of [null, undefined, '', 'garbage', `sig1=${sig}`, `time=${t}`, `time=abc,sig1=${sig}`, `time=${t},sig1=xyz`, `time=${t},sig1=${sig.slice(2)}`, `time=${t},sig2=${sig}`]) {
      expect(verifyWebhookSignature(body, h, secret, now)).toBe(false);
    }
  });
});
