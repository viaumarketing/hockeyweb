// X accounts, through the X API v2. The league's admin signs in with X (OAuth 2.0 with PKCE, the
// platform's X app being a confidential client); X gives an access token good for two hours and a
// refresh token (offline.access) that is replaced each time it is used. Both are kept, sealed.
//
//   picture: POST /2/media/upload (media as base64, media_category tweet_image) → media id
//   post:    POST /2/tweets { text, media: { media_ids } }
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { env } from '@/lib/env';
import { call, form } from './net';
import { SocialError, textFor, xError } from './rules';

const API = 'https://api.x.com/2';
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'];

export const xReady = () => !!(env.xClientId && env.xClientSecret);

function app(): { id: string; secret: string } {
  const id = env.xClientId;
  const secret = env.xClientSecret;
  if (!id || !secret) throw new SocialError('X isn’t set up on this platform yet.');
  return { id, secret };
}

/** The secret the sign-in starts with, and its hash for X (PKCE, S256). */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function xLoginUrl(o: { redirectUri: string; state: string; challenge: string }): string {
  const { id } = app();
  const q = new URLSearchParams({
    response_type: 'code', client_id: id, redirect_uri: o.redirectUri, scope: X_SCOPES.join(' '), state: o.state,
    code_challenge: o.challenge, code_challenge_method: 'S256',
  });
  return `https://x.com/i/oauth2/authorize?${q}`;
}

export interface XTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

async function tokens(fields: Record<string, string>, refreshing: boolean): Promise<XTokens> {
  const { id, secret } = app();
  const basic = Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');
  const a = await call('X', `${API}/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form(fields),
  });
  if (!a.ok) {
    if (refreshing && (a.status === 400 || a.status === 401)) {
      throw new SocialError('X stopped accepting the league’s connection. Connect the account again.', { reconnect: true });
    }
    throw xError(a.status, a.body);
  }
  const b = (a.body ?? {}) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!b.access_token) throw new SocialError('X didn’t send the connection back. Try connecting again.');
  return { accessToken: b.access_token, refreshToken: b.refresh_token ?? null, expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null };
}

/** The code X sent back, for the account's tokens. */
export function xTokensFromCode(code: string, redirectUri: string, verifier: string): Promise<XTokens> {
  const { id } = app();
  return tokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, client_id: id }, false);
}

/** New tokens for old: the refresh token is replaced each time. */
export function xRefresh(refreshToken: string): Promise<XTokens> {
  const { id } = app();
  return tokens({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: id }, true);
}

/** Lets go of a token (on disconnect); X failing to answer changes nothing here. */
export async function xRevoke(token: string): Promise<void> {
  const { id, secret } = app();
  const basic = Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');
  await call('X', `${API}/oauth2/revoke`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ token, token_type_hint: 'access_token', client_id: id }),
  }, 10_000).catch(() => null);
}

/** Who signed in. */
export async function xMe(accessToken: string): Promise<{ id: string; name: string; username: string }> {
  const a = await call('X', `${API}/users/me`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!a.ok) throw xError(a.status, a.body);
  const d = (a.body as { data?: { id?: string; name?: string; username?: string } } | null)?.data;
  if (!d?.id) throw new SocialError('X didn’t say which account signed in. Try connecting again.');
  return { id: String(d.id), name: String(d.name || d.username || 'X account'), username: String(d.username || '') };
}

/** A picture for a post (up to 5 MB). Answers its media id. */
export async function xUpload(accessToken: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > 5 * 1024 * 1024) throw new SocialError('The picture is over X’s 5 MB limit.');
  const a = await call('X', `${API}/media/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ media: Buffer.from(bytes).toString('base64'), media_category: 'tweet_image' }),
  }, 60_000);
  if (!a.ok) throw xError(a.status, a.body);
  const b = (a.body ?? {}) as { data?: { id?: string | number; media_id_string?: string }; media_id_string?: string };
  const id = b.data?.id ?? b.data?.media_id_string ?? b.media_id_string;
  if (id == null || id === '') throw new SocialError('X didn’t take the picture. It tries again in a few minutes.', { retry: true });
  return String(id);
}

/** A post, with its picture when there is one. Answers the post's id. */
export async function xPost(accessToken: string, p: { text: string; link: string | null; mediaId?: string | null }): Promise<string> {
  const a = await call('X', `${API}/tweets`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text: textFor('x', p), ...(p.mediaId ? { media: { media_ids: [p.mediaId] } } : {}) }),
  });
  if (!a.ok) throw xError(a.status, a.body);
  const id = (a.body as { data?: { id?: string } } | null)?.data?.id;
  if (!id) throw new SocialError('X didn’t confirm the post. It tries again in a few minutes.', { retry: true });
  return String(id);
}
