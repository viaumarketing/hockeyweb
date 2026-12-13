// Signed links for Cloudflare Stream, and the check on its webhook notices. Pure functions on
// keys and strings, so they are easy to test.
//
// A signed link carries a token (a JWT signed with the platform's RS256 key) in place of the
// video's id; Cloudflare checks the signature and the expiry. Tokens expire on fixed two-hour
// steps, and RSA signatures (PKCS#1 v1.5) are deterministic, so every app instance makes the
// same token for a video in the same step: a page refreshed by live updates keeps its player.
import { createHmac, createPrivateKey, sign, timingSafeEqual, type KeyObject } from 'node:crypto';

export interface SigningKey {
  id: string;
  /** PEM, or base64 of the PEM (as Cloudflare sends it) */
  pem: string;
}

const STEP_MS = 2 * 3_600_000;
/** A token is good for at least this long after it is made (between 6 and 8 hours). */
const MIN_LIFE_MS = 6 * 3_600_000;

const b64u = (x: unknown) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

const keys = new Map<string, KeyObject>();
function privateKeyOf(k: SigningKey): KeyObject {
  const cacheKey = `${k.id}:${k.pem.length}`;
  let key = keys.get(cacheKey);
  if (!key) {
    const pem = /-----BEGIN/.test(k.pem) ? k.pem : Buffer.from(k.pem, 'base64').toString('utf8');
    key = createPrivateKey(pem);
    keys.set(cacheKey, key);
  }
  return key;
}

/** When a token made now expires (seconds since the epoch). */
export function tokenExpiry(now = Date.now()): number {
  const stepEnd = Math.floor(now / STEP_MS) * STEP_MS + STEP_MS;
  return Math.floor((stepEnd + MIN_LIFE_MS) / 1000);
}

const tokens = new Map<string, string>();

/** A playback token for one video (or live input): `sub` is its id at Cloudflare. */
export function signStreamToken(sub: string, key: SigningKey, now = Date.now()): string {
  const exp = tokenExpiry(now);
  const memoKey = `${key.id}|${sub}|${exp}`;
  const hit = tokens.get(memoKey);
  if (hit) return hit;
  const data = `${b64u({ alg: 'RS256', kid: key.id })}.${b64u({ sub, kid: key.id, exp })}`;
  const token = `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKeyOf(key)).toString('base64url')}`;
  if (tokens.size > 5000) tokens.clear();
  tokens.set(memoKey, token);
  return token;
}

/** The claims inside a token (no check of the signature): for tests and diagnostics. */
export function readToken(token: string): { header: Record<string, unknown>; claims: Record<string, unknown> } | null {
  const [h, c] = token.split('.');
  try {
    return { header: JSON.parse(Buffer.from(h, 'base64url').toString('utf8')), claims: JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) };
  } catch {
    return null;
  }
}

/**
 * A notice from Cloudflare Stream is genuine when its Webhook-Signature header,
 * "time=<unix seconds>,sig1=<hex HMAC-SHA256 of "<time>.<body>">", matches the webhook's secret
 * and the time is within ten minutes.
 */
export function verifyWebhookSignature(raw: string, header: string | null | undefined, secret: string | null | undefined, nowMs = Date.now()): boolean {
  if (!secret || !header) return false;
  const parts: Record<string, string> = {};
  for (const p of String(header).split(',')) {
    const i = p.indexOf('=');
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  if (!/^\d{1,12}$/.test(parts.time || '') || !/^[a-f0-9]{64}$/i.test(parts.sig1 || '')) return false;
  if (Math.abs(nowMs / 1000 - Number(parts.time)) > 600) return false;
  const want = createHmac('sha256', secret).update(`${parts.time}.${raw}`).digest();
  const got = Buffer.from(parts.sig1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Sign a body the way Cloudflare does (tests, and a local check of the webhook). */
export function webhookSignature(raw: string, secret: string, timeSec = Math.floor(Date.now() / 1000)): string {
  return `time=${timeSec},sig1=${createHmac('sha256', secret).update(`${timeSec}.${raw}`).digest('hex')}`;
}
