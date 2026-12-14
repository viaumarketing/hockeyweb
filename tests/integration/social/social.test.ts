// Automatic social media posts against the test database, with every network's answer made up
// here (fetch is replaced: nothing goes out). The office connects a webhook and the league's
// Facebook Page, Instagram and X accounts; a final score, a story published in the office and the
// players of the week go out once per account; a webhook that's down is tried again, then shows
// the failure and "Try again" sends it; a test post; what an account posts; disconnecting; and no
// token ever reaches the change history.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// audited() reads the request's address and redirect() ends a server action: there is none in a test
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// the office as the league's admin; with nobody set, the real checks (no one is signed in)
vi.mock('@/lib/people/context', async orig => {
  const real = await orig<typeof import('@/lib/people/context')>();
  return {
    ...real,
    adminOffice: async (slug: string) => (office.current ?? real.adminOffice(slug)),
    newsOffice: async (slug: string) => (office.current ?? real.newsOffice(slug)),
  };
});

interface Hit { method: string; url: string; headers: Headers; body: string }
const hits: Hit[] = [];
const HOOK = 'https://hooks.example.com/catch/1';
const G = 'https://graph.facebook.com/v26.0';
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const answers = {
  hook: () => json({ id: 'zap-1' }),
  photos: () => json({ id: 'ph1', post_id: '1001_55' }),
};

function reply(h: Hit): Response {
  if (h.url === HOOK) return answers.hook();
  if (h.url === `${G}/1001/photos`) return answers.photos();
  if (h.url === `${G}/1001/feed`) return json({ id: '1001_77' });
  if (h.url === `${G}/1784/media`) return json({ id: 'c1' });
  if (h.url.startsWith(`${G}/c1?`)) return json({ id: 'c1', status_code: 'FINISHED' });
  if (h.url === `${G}/1784/media_publish`) return json({ id: 'ig9' });
  if (h.url === 'https://api.x.com/2/oauth2/token') return json({ token_type: 'bearer', access_token: 'x-new', refresh_token: 'x-refresh-2', expires_in: 7200 });
  if (h.url === 'https://api.x.com/2/oauth2/revoke') return json({ revoked: true });
  if (h.url === 'https://api.x.com/2/media/upload') return json({ data: { id: 'm1', media_key: '3_m1' } });
  if (h.url === 'https://api.x.com/2/tweets') return json({ data: { id: 't1' } }, 201);
  if (h.url.includes('/api/og/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'content-type': 'image/jpeg' } });
  return json({ error: `not made up in this test: ${h.method} ${h.url}` }, 418);
}

const ok = await dbAvailable();

describe.skipIf(!ok)('automatic social posts', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn } = await import('@/lib/dates');
  const { settleInlineJobs } = await import('@/lib/jobs');
  const { getLeagueById } = await import('@/lib/leagues');
  await import('@/server/tasks/social');
  const A = await import('@/app/office/[league]/social/actions');
  const N = await import('@/app/office/[league]/news/actions');
  const Q = await import('@/lib/social/queue');
  const P = await import('@/lib/social/posts');
  const { accountRefreshToken, accountToken, connectAccount, webhookSecretOf } = await import('@/lib/social/accounts');
  const { webhookSignature } = await import('@/lib/social/webhook');
  const { appSecretProof } = await import('@/lib/social/meta');
  const { NO_PICTURE, xLength } = await import('@/lib/social/rules');

  let leagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  let scorer = 0;
  let adminId = 0;
  let hookId = 0;
  const tz = 'America/Toronto';
  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const postsOf = (accountId: number) => db.select().from(S.socialPosts).where(eq(S.socialPosts.accountId, accountId));
  const accountRow = async (id: number) => (await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.id, id)))[0];
  const sentTo = (url: string) => hits.filter(h => h.url === url);

  async function finalGame(date: string, finalType = 'OT') {
    const [g] = await db.insert(S.games).values({
      leagueId, seasonId, date, time: '19:00', homeTeamId: home, awayTeamId: away, status: 'final', period: 4, homeScore: 3, awayScore: 2, finalType,
    }).returning();
    await db.insert(S.gameEvents).values({ leagueId, gameId: g.id, type: 'goal', teamId: home, period: 4, elapsed: 125, playerId: scorer, strength: 'EV' });
    return g;
  }

  beforeAll(async () => {
    await truncateAll();
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body instanceof URLSearchParams ? init.body.toString() : typeof init?.body === 'string' ? init.body : '';
      const h: Hit = { method: init?.method ?? 'GET', url, headers: new Headers(init?.headers), body };
      hits.push(h);
      return reply(h);
    }));
    const [lg] = await db.insert(S.leagues).values({ slug: 'socl', name: 'Social League', abbreviation: 'SOC', timezone: tz }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' }).returning();
    home = hm.id;
    away = aw.id;
    const [pl] = await db.insert(S.players).values({ leagueId, firstName: 'Kim', lastName: 'Lee', searchName: 'kim lee', position: 'C' }).returning();
    scorer = pl.id;
    await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId: home, playerId: scorer, number: '9', status: 'active' });
    const [u] = await db.insert(S.users).values({ email: 'admin@example.com', name: 'Ada Admin', emailVerifiedAt: new Date() }).returning();
    adminId = u.id;
    await db.insert(S.leagueMembers).values({ leagueId, userId: u.id, role: 'admin' });
    office.current = {
      league: await getLeagueById(leagueId), base: '/office/socl',
      viewer: {
        id: u.id, email: 'admin@example.com', name: 'Ada Admin', platformRole: null, emailVerified: true, twoStepOn: false,
        memberships: [{ leagueId, role: 'admin', teamId: null }], impersonatorId: null,
      },
    };
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('lets only the league’s admins in', async () => {
    const was = office.current;
    office.current = null;
    try {
      await expect(A.addWebhook('socl', {}, form({ url: HOOK }))).rejects.toThrow();
      await expect(A.testPost('socl', 1)).rejects.toThrow();
      await expect(A.disconnect('socl', 1)).rejects.toThrow();
      await expect(A.retry('socl', 1)).rejects.toThrow();
    } finally {
      office.current = was;
    }
    expect(await db.select().from(S.socialAccounts)).toHaveLength(0);
  });

  it('connects a webhook, with a signing secret of its own kept sealed', async () => {
    expect(await A.addWebhook('socl', {}, form({ url: 'hooks dot example' }))).toMatchObject({ ok: false, fieldErrors: { url: 'That isn’t a web address. It starts with https://' } });
    expect(await redirected(A.addWebhook('socl', {}, form({ url: HOOK })))).toMatch(/ok=Webhook added\. Send a test post/);
    const [a] = await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.leagueId, leagueId));
    hookId = a.id;
    expect(a).toMatchObject({ network: 'webhook', externalId: HOOK, name: 'hooks.example.com', status: 'active', connectedBy: adminId });
    expect(a.posts).toEqual({ finals: true, recaps: false, news: true, stars: true });
    const secret = (await webhookSecretOf(leagueId, a.id))!;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).toMatch(/^v1\./);
    expect(a.token).not.toContain(secret);
    // the same address again connects it again rather than adding a second
    expect(await redirected(A.addWebhook('socl', {}, form({ url: HOOK })))).toMatch(/ok=That webhook was connected already/);
    expect(await db.select().from(S.socialAccounts)).toHaveLength(1);
  });

  it('posts a final score once, signed, with the score picture', async () => {
    const g = await finalGame(todayIn(tz));
    const before = hits.length;
    expect(await Q.queueFinal(g.id)).toBe(1);
    await settleInlineJobs();
    const [post] = await postsOf(hookId);
    expect(post).toMatchObject({ kind: 'final', ref: `game:${g.id}`, status: 'sent', externalId: 'zap-1', attempts: 1, error: null });
    const [h] = hits.slice(before);
    expect(h).toMatchObject({ method: 'POST', url: HOOK });
    const secret = (await webhookSecretOf(leagueId, hookId))!;
    expect(h.headers.get('x-webhook-signature')).toBe(webhookSignature(secret, Number(h.headers.get('x-webhook-timestamp')), h.body));
    expect(h.headers.get('x-webhook-id')).toBe(`post-${post.id}`);
    const body = JSON.parse(h.body);
    expect(body).toMatchObject({ type: 'social.post', kind: 'final', ref: `game:${g.id}`, test: false, league: { slug: 'socl', name: 'Social League' } });
    expect(body.text).toContain('Final (OT): Hawks 3, Owls 2');
    expect(body.text).toContain('Lee won it in overtime.');
    expect(body.link).toMatch(new RegExp(`/games/${g.id}$`));
    expect(body.imageUrl).toMatch(new RegExp(`/api/og/game/${g.id}\\?format=square&v=\\d+&type=jpeg$`));
    expect(body.message).toContain(body.link);

    // once per account and game
    expect(await Q.queueFinal(g.id)).toBe(0);
    await settleInlineJobs();
    expect(await postsOf(hookId)).toHaveLength(1);
    expect(hits.length).toBe(before + 1);
    // a game entered days later doesn't go out by itself
    const old = await finalGame(addDays(todayIn(tz), -3), 'REG');
    expect(await Q.queueFinal(old.id)).toBe(0);
  });

  it('tries a webhook that is down again, then shows the failure, and “Try again” sends it', async () => {
    answers.hook = () => json({ error: 'busy' }, 503);
    expect(await redirected(N.saveStory('socl', null, {}, form({ title: 'Hawks sign a new coach', summary: 'A familiar face behind the bench.', publish: 'now' })))).toMatch(/ok=Published/);
    await settleInlineJobs();
    const [story] = await db.select().from(S.news).where(eq(S.news.leagueId, leagueId));
    const [post] = (await postsOf(hookId)).filter(p => p.ref === `news:${story.id}`);
    expect(post).toMatchObject({ kind: 'news', status: 'queued', attempts: 1 });
    expect(post.error).toMatch(/didn’t take the post \(503\)\. It tries again in a few minutes/);
    expect(JSON.parse(sentTo(HOOK).at(-1)!.body).text).toBe('Hawks sign a new coach\n\nA familiar face behind the bench.');

    // the later tries (the job runner waits minutes between them)
    expect(await P.sendPost(post.id, 2)).toBe('retrying');
    expect(await P.sendPost(post.id, 2)).toBe('nothing');
    expect(await P.sendPost(post.id, 3)).toBe('retrying');
    expect(await P.sendPost(post.id, 4)).toBe('failed');
    const failed = (await db.select().from(S.socialPosts).where(eq(S.socialPosts.id, post.id)))[0];
    expect(failed).toMatchObject({ status: 'failed', attempts: 4 });
    expect(await accountRow(hookId)).toMatchObject({ status: 'active', lastError: failed.error });
    expect((await P.recentPosts(leagueId))[0]).toMatchObject({ id: post.id, accountName: 'hooks.example.com', network: 'webhook' });

    answers.hook = () => json({ id: 'zap-2' });
    expect(await redirected(A.retry('socl', post.id))).toMatch(/ok=Sent\./);
    expect((await db.select().from(S.socialPosts).where(eq(S.socialPosts.id, post.id)))[0]).toMatchObject({ status: 'sent', externalId: 'zap-2', attempts: 1, error: null });
    expect(await accountRow(hookId)).toMatchObject({ status: 'active', lastError: null });
    // only a failed post can be tried again
    expect(await redirected(A.retry('socl', post.id))).toMatch(/err=That post isn’t waiting to be tried again/);
  });

  it('sends a test post, and posts only the kinds the account is set to', async () => {
    answers.hook = () => json({ id: 'zap-3' });
    expect(await redirected(A.testPost('socl', hookId))).toMatch(/ok=Sent: the test post is on its way to the webhook/);
    const [test] = (await postsOf(hookId)).filter(p => p.kind === 'manual');
    expect(test).toMatchObject({ status: 'sent', createdBy: adminId });
    expect(test.ref).toMatch(/^test:\d+$/);
    expect(JSON.parse(sentTo(HOOK).at(-1)!.body)).toMatchObject({ kind: 'manual', test: true });

    expect(await redirected(A.saveKinds('socl', hookId, form({ finals: 'on', stars: 'on' })))).toMatch(/ok=Saved what hooks\.example\.com posts/);
    expect((await accountRow(hookId)).posts).toEqual({ finals: true, recaps: false, news: false, stars: true });
    const [n] = await db.insert(S.news).values({ leagueId, slug: 'a-quiet-week', title: 'A quiet week', status: 'published', publishedAt: new Date() }).returning();
    expect(await Q.queueStory(n.id)).toBe(0);
    // another league's account can't be reached from this one
    expect(await redirected(A.testPost('socl', hookId + 1000))).toMatch(/err=That account was disconnected/);
  });

  it('posts the players of the week once the office approves them', async () => {
    await db.insert(S.starPicks).values({
      leagueId, seasonId, period: 'week', startsOn: '2026-12-07', endsOn: '2026-12-13', slot: 'forward', playerId: scorer, teamId: home,
      line: { gp: 2, g: 3, a: 1, pts: 4 }, auto: true, approvedAt: new Date('2026-12-14T16:00:00Z'), approvedBy: adminId,
    });
    invalidateLeague(leagueId);
    expect(await Q.queueStars(leagueId, 'week', '2026-12-07', Date.parse('2026-12-14T17:00:00Z'))).toBe(1);
    await settleInlineJobs();
    const [post] = (await postsOf(hookId)).filter(p => p.kind === 'stars');
    expect(post).toMatchObject({ ref: 'stars:week:2026-12-07', status: 'sent' });
    expect(post.text).toContain('Players of the week');
    expect(post.text).toContain('Kim Lee (Hawks) · 3 G, 1 A, 4 PTS');
    expect(post.imageUrl).toMatch(/\/api\/og\/stars\/socl\/week\/2026-12-07\?v=\d+&type=jpeg$/);
    expect(post.link).toMatch(/\/players-of-the-week$/);
    // a week long past doesn't go out by itself
    expect(await Q.queueStars(leagueId, 'week', '2026-12-07', Date.parse('2027-01-20T17:00:00Z'))).toBe(0);
  });

  it('posts to a Facebook Page, its Instagram account and X through their APIs', async () => {
    process.env.META_APP_ID = 'test-app';
    process.env.META_APP_SECRET = 'test-app-secret';
    process.env.X_CLIENT_ID = 'test-client';
    process.env.X_CLIENT_SECRET = 'test-client-secret';
    const o = office.current as Parameters<typeof connectAccount>[0];
    const fb = await connectAccount(o, { network: 'facebook', externalId: '1001', name: 'Social League', token: 'page-token' });
    const ig = await connectAccount(o, { network: 'instagram', externalId: '1784', name: '@socialleague', token: 'page-token' });
    // X's two-hour token has run out: it's refreshed first
    const x = await connectAccount(o, { network: 'x', externalId: '42', name: '@socl', token: 'x-old', refreshToken: 'x-refresh', expiresAt: new Date(Date.now() - 60_000) });

    const g = await finalGame(todayIn(tz), 'REG');
    const before = hits.length;
    expect(await Q.queueFinal(g.id)).toBe(4);
    await settleInlineJobs();
    const sent = await db.select().from(S.socialPosts).where(and(eq(S.socialPosts.leagueId, leagueId), eq(S.socialPosts.ref, `game:${g.id}`)));
    const byAccount = Object.fromEntries(sent.map(p => [p.accountId, p]));
    expect(byAccount[fb.id]).toMatchObject({ status: 'sent', externalId: '1001_55' });
    expect(byAccount[ig.id]).toMatchObject({ status: 'sent', externalId: 'ig9' });
    expect(byAccount[x.id]).toMatchObject({ status: 'sent', externalId: 't1' });
    expect(byAccount[hookId]).toMatchObject({ status: 'sent' });
    const now = hits.slice(before);
    const jpeg = byAccount[fb.id].imageUrl!;
    expect(jpeg).toMatch(/type=jpeg$/);

    // Facebook: a photo post with the words under it, proven to come from the platform's app
    const photo = new URLSearchParams(now.find(h => h.url === `${G}/1001/photos`)!.body);
    expect(photo.get('url')).toBe(jpeg);
    expect(photo.get('caption')).toContain('Final: Hawks 3, Owls 2');
    expect(photo.get('access_token')).toBe('page-token');
    expect(photo.get('appsecret_proof')).toBe(appSecretProof('page-token', 'test-app-secret'));
    // Instagram: the picture (a public JPEG) in a container, then published
    expect(new URLSearchParams(now.find(h => h.url === `${G}/1784/media`)!.body).get('image_url')).toBe(jpeg);
    expect(new URLSearchParams(now.find(h => h.url === `${G}/1784/media_publish`)!.body).get('creation_id')).toBe('c1');
    // X: refreshed (the new refresh token kept, sealed), the picture uploaded, then the post
    const refresh = now.find(h => h.url === 'https://api.x.com/2/oauth2/token')!;
    expect(refresh.headers.get('authorization')).toBe(`Basic ${Buffer.from('test-client:test-client-secret').toString('base64')}`);
    expect(new URLSearchParams(refresh.body).get('grant_type')).toBe('refresh_token');
    expect(new URLSearchParams(refresh.body).get('refresh_token')).toBe('x-refresh');
    const xa = await accountRow(x.id);
    expect(await accountToken(xa)).toBe('x-new');
    expect(await accountRefreshToken(xa)).toBe('x-refresh-2');
    expect(xa.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3600_000);
    const upload = now.find(h => h.url === 'https://api.x.com/2/media/upload')!;
    expect(JSON.parse(upload.body)).toMatchObject({ media_category: 'tweet_image', media: expect.any(String) });
    const tweet = now.find(h => h.url === 'https://api.x.com/2/tweets')!;
    expect(tweet.headers.get('authorization')).toBe('Bearer x-new');
    const tw = JSON.parse(tweet.body);
    expect(tw.media).toEqual({ media_ids: ['m1'] });
    expect(xLength(tw.text)).toBeLessThanOrEqual(280);
    expect(tw.text).toContain(byAccount[x.id].link);
    expect(now.filter(h => h.url.startsWith('http') && reply(h).status === 418)).toEqual([]);
  });

  it('skips Instagram for a post without a picture, and the sweep posts stories published elsewhere', async () => {
    const [ig] = await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.network, 'instagram'));
    const [fb] = await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.network, 'facebook'));
    // the stories so far went out an hour ago
    await db.update(S.news).set({ publishedAt: new Date(Date.now() - 3600_000) }).where(eq(S.news.leagueId, leagueId));
    const [n] = await db.insert(S.news).values({
      leagueId, slug: 'schedule-out', title: 'The playoff schedule is out', status: 'published', publishedAt: new Date(Date.now() - 5 * 60_000),
    }).returning();
    const before = hits.length;
    const r = await Q.sweep();
    await settleInlineJobs();
    // Facebook and X post it (the webhook was set to leave news out); Instagram can't without a picture
    expect(r.stories).toBe(2);
    const posts = await db.select().from(S.socialPosts).where(eq(S.socialPosts.ref, `news:${n.id}`));
    expect(posts.find(p => p.accountId === ig.id)).toMatchObject({ status: 'skipped', error: NO_PICTURE });
    expect(posts.find(p => p.accountId === fb.id)).toMatchObject({ status: 'sent', externalId: '1001_77' });
    const feed = new URLSearchParams(hits.slice(before).find(h => h.url === `${G}/1001/feed`)!.body);
    expect(feed.get('message')).toBe('The playoff schedule is out');
    expect(feed.get('link')).toMatch(/\/news\/schedule-out$/);
    // nothing twice
    expect((await Q.sweep()).stories).toBe(0);
  });

  it('marks an account to connect again when its network stops accepting the connection', async () => {
    const [fb] = await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.network, 'facebook'));
    answers.photos = () => json({ error: { message: 'Error validating access token', type: 'OAuthException', code: 190 } }, 400);
    expect(await redirected(A.testPost('socl', fb.id))).toMatch(/err=Facebook stopped accepting the league’s connection/);
    expect(await accountRow(fb.id)).toMatchObject({ status: 'error', lastError: expect.stringMatching(/Connect the account again/) });
    // it posts nothing more until connected again
    const g = await finalGame(todayIn(tz), 'REG');
    expect(await Q.queueFinal(g.id)).toBe(3);
    await settleInlineJobs();
    expect((await postsOf(fb.id)).some(p => p.ref === `game:${g.id}`)).toBe(false);
    // connecting again puts it back to posting
    answers.photos = () => json({ id: 'ph2', post_id: '1001_56' });
    await connectAccount(office.current as Parameters<typeof connectAccount>[0], { network: 'facebook', externalId: '1001', name: 'Social League', token: 'page-token-2' });
    expect(await accountRow(fb.id)).toMatchObject({ status: 'active', lastError: null });
  });

  it('disconnects an account with its posts, and never keeps a token in the change history', async () => {
    const [x] = await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.network, 'x'));
    const before = hits.length;
    expect(await redirected(A.disconnect('socl', x.id))).toMatch(/ok=Disconnected @socl on X: it posts nothing more/);
    // X lets go of the token too
    const revoke = hits.slice(before).find(h => h.url === 'https://api.x.com/2/oauth2/revoke')!;
    expect(new URLSearchParams(revoke.body).get('token')).toBe('x-new');
    expect(await db.select().from(S.socialAccounts).where(eq(S.socialAccounts.id, x.id))).toHaveLength(0);
    expect(await postsOf(x.id)).toHaveLength(0);

    const history = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'social_accounts'));
    expect(history.map(h => h.op).sort()).toEqual(expect.arrayContaining(['delete', 'insert', 'update']));
    const all = JSON.stringify(history);
    const secret = (await webhookSecretOf(leagueId, hookId))!;
    for (const s of ['v1.', secret, 'page-token', 'x-old', 'x-new', 'x-refresh']) expect(all).not.toContain(s);
    // the posts themselves aren't anyone's change
    expect(await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'social_posts'))).toHaveLength(0);
  });
});
