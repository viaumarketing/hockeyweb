// Facebook Pages and the Instagram professional accounts linked to them, through Meta's Graph API.
// The league's admin signs in with Facebook (Facebook Login, a code exchanged on the server); the
// long-lived user token that gives lists their Pages, and each Page's own token (which doesn't
// expire) is what the platform keeps, sealed, to post to the Page and to its Instagram account.
//
//   Page:      POST /{page-id}/photos (url, caption) or /{page-id}/feed (message, link)
//   Instagram: POST /{ig-user-id}/media (image_url: a public JPEG, caption) → container id,
//              GET /{container}?fields=status_code until FINISHED, POST /{ig-user-id}/media_publish
import 'server-only';
import { createHmac } from 'node:crypto';
import { env } from '@/lib/env';
import { call, form } from './net';
import { metaError, SocialError, textFor } from './rules';

export const GRAPH_VERSION = 'v26.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
/** What the league allows: list its Pages, post to them, and post to their Instagram accounts. */
export const META_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management', 'instagram_basic', 'instagram_content_publish',
];

export const metaReady = () => !!(env.metaAppId && env.metaAppSecret);

function app(): { id: string; secret: string } {
  const id = env.metaAppId;
  const secret = env.metaAppSecret;
  if (!id || !secret) throw new SocialError('Facebook and Instagram aren’t set up on this platform yet.');
  return { id, secret };
}

/** Proves a call with a token comes from the platform's own app. */
export const appSecretProof = (token: string, secret: string) => createHmac('sha256', secret).update(token).digest('hex');

type Fields = Record<string, string | number | null | undefined>;

async function graph(method: 'GET' | 'POST', path: string, token: string | null, fields: Fields = {}, network: 'facebook' | 'instagram' = 'facebook'): Promise<Record<string, unknown>> {
  const { secret } = app();
  const params = form({ ...fields, ...(token ? { access_token: token, appsecret_proof: appSecretProof(token, secret) } : {}) });
  const name = network === 'instagram' ? 'Instagram' : 'Facebook';
  const a = method === 'GET'
    ? await call(name, `${GRAPH}${path}?${params}`)
    : await call(name, `${GRAPH}${path}`, { method: 'POST', body: params, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  if (!a.ok) throw metaError(a.status, a.body, network);
  return (a.body ?? {}) as Record<string, unknown>;
}

// ---- signing in ----

export function metaLoginUrl(o: { redirectUri: string; state: string }): string {
  const { id } = app();
  const q = new URLSearchParams({ client_id: id, redirect_uri: o.redirectUri, state: o.state, response_type: 'code', scope: META_SCOPES.join(',') });
  return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q}`;
}

/** The code Facebook sent back, for a long-lived user token (about 60 days: long enough to pick the Page). */
export async function metaUserToken(code: string, redirectUri: string): Promise<string> {
  const { id, secret } = app();
  const short = await graph('GET', '/oauth/access_token', null, { client_id: id, client_secret: secret, redirect_uri: redirectUri, code });
  const token = typeof short.access_token === 'string' ? short.access_token : '';
  if (!token) throw new SocialError('Facebook didn’t send the connection back. Try connecting again.');
  const long = await graph('GET', '/oauth/access_token', null, { grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: token });
  return typeof long.access_token === 'string' && long.access_token ? long.access_token : token;
}

export interface MetaPage {
  id: string;
  name: string;
  /** the Page's own token: from a long-lived user token, it doesn't expire */
  token: string;
  instagram: { id: string; username: string } | null;
}

interface RawPage { id?: string; name?: string; access_token?: string; tasks?: string[]; instagram_business_account?: { id?: string; username?: string } }

/** The Pages the signed-in person can post to, each with the Instagram account linked to it. */
export async function metaPages(userToken: string): Promise<MetaPage[]> {
  const out: MetaPage[] = [];
  let after: string | undefined;
  for (let i = 0; i < 5; i++) {
    const b = await graph('GET', '/me/accounts', userToken, { fields: 'id,name,access_token,tasks,instagram_business_account{id,username}', limit: 100, after });
    for (const p of (Array.isArray(b.data) ? b.data : []) as RawPage[]) {
      if (!p?.id || !p.access_token) continue;
      const tasks = Array.isArray(p.tasks) ? p.tasks : [];
      if (tasks.length && !tasks.includes('CREATE_CONTENT') && !tasks.includes('MANAGE')) continue;
      const ig = p.instagram_business_account;
      out.push({ id: String(p.id), name: String(p.name || 'Facebook Page'), token: p.access_token, instagram: ig?.id ? { id: String(ig.id), username: String(ig.username || '') } : null });
    }
    const paging = b.paging as { next?: string; cursors?: { after?: string } } | undefined;
    after = paging?.next ? paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

// ---- posting ----

export interface MetaPost {
  text: string;
  link: string | null;
  /** a public picture address; Instagram needs a JPEG */
  imageUrl: string | null;
}

/** A post on a Page: a photo with the words (and link) under it, or words with a link preview. Answers the post's id. */
export async function postToPage(pageId: string, token: string, p: MetaPost): Promise<string> {
  if (p.imageUrl) {
    const b = await graph('POST', `/${encodeURIComponent(pageId)}/photos`, token, { url: p.imageUrl, caption: textFor('facebook', p), published: 'true' });
    return String(b.post_id ?? b.id ?? '');
  }
  const b = await graph('POST', `/${encodeURIComponent(pageId)}/feed`, token, { message: p.text, link: p.link });
  return String(b.id ?? '');
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A picture post on Instagram (words as its caption). Answers the post's id. */
export async function postToInstagram(igUserId: string, token: string, p: MetaPost & { imageUrl: string }): Promise<string> {
  const user = encodeURIComponent(igUserId);
  const made = await graph('POST', `/${user}/media`, token, { image_url: p.imageUrl, caption: textFor('instagram', p) }, 'instagram');
  const container = typeof made.id === 'string' || typeof made.id === 'number' ? String(made.id) : '';
  if (!container) throw new SocialError('Instagram didn’t take the picture. It tries again in a few minutes.', { retry: true });
  // a picture is usually ready at once; give it a few seconds when it isn't
  for (let i = 0; ; i++) {
    const s = await graph('GET', `/${encodeURIComponent(container)}`, token, { fields: 'status_code' }, 'instagram');
    const code = String(s.status_code ?? 'FINISHED');
    if (code === 'FINISHED' || code === 'PUBLISHED') break;
    if (code === 'ERROR' || code === 'EXPIRED') throw new SocialError('Instagram couldn’t use the picture. It tries again in a few minutes.', { retry: true });
    if (i >= 4) throw new SocialError('Instagram is still working on the picture. It tries again in a few minutes.', { retry: true });
    await wait(1500 * (i + 1));
  }
  const done = await graph('POST', `/${user}/media_publish`, token, { creation_id: container }, 'instagram');
  return String(done.id ?? '');
}
