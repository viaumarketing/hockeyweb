// Posts: queued for each of the league's accounts that posts the kind, then sent one at a time by a
// job (src/server/tasks/social.ts), with up to four tries a few minutes apart when a network is busy
// or down. Each thing goes out once per account (the unique index on account, kind and ref), and
// each try is claimed first, so a job that runs twice still sends once.
import 'server-only';
import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import { db } from '@/db';
import { socialAccounts, socialPosts } from '@/db/schema';
import { enqueue } from '@/lib/jobs';
import { getLeagueById, leagueAbsoluteUrl } from '@/lib/leagues';
import type { Office } from '@/lib/people/context';
import { accountRefreshToken, accountToken, saveTokens, type Account } from './accounts';
import type { PostContent } from './content';
import { postToInstagram, postToPage } from './meta';
import { MAX_ATTEMPTS, NO_PICTURE, postsKind, refs, retryDelaySec, SocialError, type AutoKind, type PostKind } from './rules';
import { sendWebhook } from './webhook';
import { xPost, xRefresh, xUpload } from './x';

export type Post = typeof socialPosts.$inferSelect;
export const SEND_JOB = 'social.send';

async function schedule(postId: number, attempt: number, delaySec = 0): Promise<void> {
  try {
    await enqueue(SEND_JOB, { postId, attempt }, { delaySec, singletonKey: `social-send:${postId}:${attempt}` });
  } catch (err) {
    // the post stays queued: the sweep (every few minutes) sends it
    console.warn(`[social] couldn’t queue post ${postId}:`, (err as Error).message);
  }
}

/** A post on each of the league's accounts that posts this kind by itself. Answers how many were queued. */
export async function queuePosts(leagueId: number, kind: AutoKind, ref: string, content: PostContent): Promise<number> {
  const accounts = await db.select({ id: socialAccounts.id, network: socialAccounts.network, posts: socialAccounts.posts }).from(socialAccounts)
    .where(and(eq(socialAccounts.leagueId, leagueId), eq(socialAccounts.status, 'active'), isNull(socialAccounts.teamId)));
  let queued = 0;
  for (const a of accounts) {
    if (!postsKind(a.posts, kind)) continue;
    const skip = a.network === 'instagram' && !content.imageUrl ? NO_PICTURE : null;
    const [row] = await db.insert(socialPosts).values({
      leagueId, accountId: a.id, kind, ref, text: content.text, imageUrl: content.imageUrl, link: content.link,
      status: skip ? 'skipped' : 'queued', error: skip,
    }).onConflictDoNothing().returning({ id: socialPosts.id });
    if (!row || skip) continue;
    await schedule(row.id, 1);
    queued++;
  }
  return queued;
}

export type SendOutcome = 'sent' | 'skipped' | 'failed' | 'retrying' | 'nothing';

/**
 * One try at sending a post (attempt counts from 1). A try that fails for a reason that passes
 * (the network busy or down) is tried again later, up to MAX_ATTEMPTS; one the network refused
 * fails, and one that shows the connection stopped working also marks the account to reconnect.
 */
export async function sendPost(postId: number, attempt = 1): Promise<SendOutcome> {
  const [post] = await db.update(socialPosts).set({ attempts: attempt, updatedAt: new Date() })
    .where(and(eq(socialPosts.id, postId), eq(socialPosts.status, 'queued'), eq(socialPosts.attempts, attempt - 1)))
    .returning();
  if (!post) return 'nothing';
  const [account] = await db.select().from(socialAccounts).where(eq(socialAccounts.id, post.accountId)).limit(1);
  if (!account) return 'nothing';
  const done = (status: 'sent' | 'skipped' | 'failed', fields: Partial<Post> = {}) =>
    db.update(socialPosts).set({ status, updatedAt: new Date(), ...fields }).where(eq(socialPosts.id, post.id));
  if (account.status === 'off') {
    await done('skipped', { error: 'The account is turned off.' });
    return 'skipped';
  }
  try {
    const externalId = await deliver(account, post);
    await done('sent', { externalId: externalId || null, error: null, postedAt: new Date() });
    if (account.status !== 'active' || account.lastError) {
      await db.update(socialAccounts).set({ status: 'active', lastError: null, updatedAt: new Date() }).where(eq(socialAccounts.id, account.id));
    }
    return 'sent';
  } catch (err) {
    const e = err instanceof SocialError ? err : new SocialError('Something went wrong sending the post. It tries again in a few minutes.', { retry: true });
    if (!(err instanceof SocialError)) console.error(`[social] post ${post.id} failed:`, err);
    if (e.skip) {
      await done('skipped', { error: e.message });
      return 'skipped';
    }
    const wait = e.retry ? retryDelaySec(attempt) : null;
    if (wait != null) {
      await db.update(socialPosts).set({ error: e.message, updatedAt: new Date() }).where(eq(socialPosts.id, post.id));
      await schedule(post.id, attempt + 1, wait);
      return 'retrying';
    }
    await done('failed', { error: e.message });
    await db.update(socialAccounts).set({ ...(e.reconnect ? { status: 'error' } : {}), lastError: e.message, updatedAt: new Date() })
      .where(eq(socialAccounts.id, account.id));
    return 'failed';
  }
}

async function deliver(account: Account, post: Post): Promise<string | null> {
  const c = { text: post.text, link: post.link, imageUrl: post.imageUrl };
  switch (account.network) {
    case 'facebook':
      return postToPage(account.externalId, await accountToken(account), c);
    case 'instagram':
      if (!c.imageUrl) throw new SocialError(NO_PICTURE, { skip: true });
      return postToInstagram(account.externalId, await accountToken(account), { ...c, imageUrl: c.imageUrl });
    case 'x':
      return postToX(account, c);
    case 'webhook': {
      const league = await getLeagueById(post.leagueId);
      if (!league) throw new SocialError('The league is gone.', { skip: true });
      return sendWebhook(account.externalId, await accountToken(account), {
        id: post.id, kind: post.kind, ref: post.ref, test: post.kind === 'manual',
        league: { id: league.id, slug: league.slug, name: league.name, url: await leagueAbsoluteUrl(league) },
        ...c,
      });
    }
    default:
      throw new SocialError('This kind of account can’t post.');
  }
}

// ---- X: a token good for two hours, refreshed when it runs out ----

const fresh = (a: Pick<Account, 'expiresAt'>) => !a.expiresAt || a.expiresAt.getTime() > Date.now() + 2 * 60_000;

/** The account's access token, refreshed when it is about to run out (or force: X turned it down). */
async function xAccessToken(account: Account, force = false): Promise<string> {
  if (!force && fresh(account)) return accountToken(account);
  // one refresh at a time: X replaces the refresh token each time it's used
  return db.transaction(async tx => {
    const [row] = await tx.select().from(socialAccounts).where(eq(socialAccounts.id, account.id)).for('update');
    if (!row) throw new SocialError('The account was disconnected.', { skip: true });
    if (fresh(row) && (!force || row.token !== account.token)) return accountToken(row);
    const refresh = await accountRefreshToken(row);
    const t = await xRefresh(refresh);
    await saveTokens(row.id, { token: t.accessToken, refreshToken: t.refreshToken ?? refresh, expiresAt: t.expiresAt }, tx);
    return t.accessToken;
  });
}

/** The picture for an X post: X takes the file itself, not its address. */
async function picture(url: string): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new SocialError('The picture couldn’t be made just now. It tries again in a few minutes.', { retry: true });
  }
  if (!res.ok) throw new SocialError(`The picture couldn’t be made (error ${res.status}).`, { retry: res.status >= 500 || res.status === 429 });
  if (!/^image\/(jpeg|png|gif|webp)\b/.test(res.headers.get('content-type') || '')) throw new SocialError('The picture isn’t a kind X takes.');
  return new Uint8Array(await res.arrayBuffer());
}

async function postToX(account: Account, c: PostContent): Promise<string> {
  const bytes = c.imageUrl ? await picture(c.imageUrl) : null;
  const go = async (token: string) => xPost(token, { text: c.text, link: c.link, mediaId: bytes ? await xUpload(token, bytes) : null });
  try {
    return await go(await xAccessToken(account));
  } catch (err) {
    // turned down before its time: a fresh token, once
    if (!(err instanceof SocialError) || !err.reconnect || !account.refreshToken) throw err;
    return go(await xAccessToken(account, true));
  }
}

// ---- the office ----

export interface PostRow extends Post {
  accountName: string;
  network: string;
  accountStatus: string;
}

/** The league's latest posts, newest first. */
export function recentPosts(leagueId: number, limit = 50): Promise<PostRow[]> {
  return db.select({
    id: socialPosts.id, leagueId: socialPosts.leagueId, accountId: socialPosts.accountId, kind: socialPosts.kind, ref: socialPosts.ref,
    text: socialPosts.text, imageUrl: socialPosts.imageUrl, link: socialPosts.link, status: socialPosts.status, externalId: socialPosts.externalId,
    error: socialPosts.error, attempts: socialPosts.attempts, postedAt: socialPosts.postedAt, createdBy: socialPosts.createdBy,
    createdAt: socialPosts.createdAt, updatedAt: socialPosts.updatedAt,
    accountName: socialAccounts.name, network: socialAccounts.network, accountStatus: socialAccounts.status,
  }).from(socialPosts).innerJoin(socialAccounts, eq(socialAccounts.id, socialPosts.accountId))
    .where(eq(socialPosts.leagueId, leagueId)).orderBy(desc(socialPosts.createdAt), desc(socialPosts.id)).limit(limit);
}

/** A test post to one account, sent now. */
export async function sendTestPost(o: Office, account: Pick<Account, 'id'>, content: PostContent): Promise<{ outcome: SendOutcome; post: Post | null }> {
  const kind: PostKind = 'manual';
  const [row] = await db.insert(socialPosts).values({
    leagueId: o.league.id, accountId: account.id, kind, ref: refs.test(Date.now()), text: content.text, imageUrl: content.imageUrl, link: content.link,
    createdBy: o.viewer.id,
  }).returning({ id: socialPosts.id });
  const outcome = await sendPost(row.id, 1);
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, row.id)).limit(1);
  return { outcome, post: post ?? null };
}

/** A failed post, tried again now from the start. */
export async function retryPost(o: Office, postId: number): Promise<{ outcome: SendOutcome; post: Post | null } | null> {
  const [row] = await db.update(socialPosts).set({ status: 'queued', attempts: 0, error: null, updatedAt: new Date() })
    .where(and(eq(socialPosts.id, postId), eq(socialPosts.leagueId, o.league.id), eq(socialPosts.status, 'failed'))).returning({ id: socialPosts.id });
  if (!row) return null;
  const outcome = await sendPost(row.id, 1);
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, row.id)).limit(1);
  return { outcome, post: post ?? null };
}

/** Posts left queued (a job lost when the server restarted): queued again, or given up on after two days. */
export async function resendStale(now = Date.now()): Promise<number> {
  const stale = await db.select({ id: socialPosts.id, attempts: socialPosts.attempts, createdAt: socialPosts.createdAt }).from(socialPosts)
    .where(and(eq(socialPosts.status, 'queued'), lt(socialPosts.updatedAt, new Date(now - 20 * 60_000)), gte(socialPosts.createdAt, new Date(now - 7 * 86_400_000))))
    .limit(200);
  let n = 0;
  for (const p of stale) {
    if (p.attempts >= MAX_ATTEMPTS || p.createdAt.getTime() < now - 2 * 86_400_000) {
      await db.update(socialPosts).set({ status: 'failed', error: 'It wasn’t sent in time. Try again if you still want it posted.', updatedAt: new Date() })
        .where(and(eq(socialPosts.id, p.id), eq(socialPosts.status, 'queued'), eq(socialPosts.attempts, p.attempts)));
      continue;
    }
    await schedule(p.id, p.attempts + 1);
    n++;
  }
  return n;
}
