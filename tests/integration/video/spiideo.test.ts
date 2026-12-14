// Spiideo cameras against the test database, through the office's actions and the schedule's
// download: what sends a camera's picture is saved with it (and in the change history), only by the
// league's admins; the season schedule lists the broadcasts the camera streams (not cancelled or
// postponed games, nor games at another rink or set to another camera), for the league's admins
// only; the camera's status and the game page's note; and the demo league's Spiideo camera.
import { and, eq, sql } from 'drizzle-orm';
import { isValidElement, type ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ viewer: null as unknown }));
// audited writes read the request's address; redirect(), notFound() and forbidden() end a request: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
  forbidden: () => {
    throw new Error('forbidden');
  },
}));
vi.mock('@/lib/auth/viewer', async orig => {
  const real = await orig<typeof import('@/lib/auth/viewer')>();
  const { isLeagueAdmin } = await import('@/lib/auth/permissions');
  const cur = () => signedIn.viewer as import('@/lib/auth/permissions').Viewer | null;
  return {
    ...real,
    getViewer: async () => cur(),
    requireViewer: async () => {
      if (!cur()) throw new Error('redirect /login');
      return cur();
    },
    requireLeagueAdmin: async (leagueId: number) => {
      const v = cur();
      if (!v || !isLeagueAdmin(v, leagueId)) throw new Error('forbidden');
      return v;
    },
  };
});

const ok = await dbAvailable();

/** Every text and link in a rendered element (enough to read what a server component says). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) {
    const p = node.props as { children?: ReactNode; href?: string };
    return `${p.href ? `[${p.href}]` : ''}${textOf(p.children)}`;
  }
  return '';
}

describe.skipIf(!ok)('Spiideo cameras', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { addDays, todayIn } = await import('@/lib/dates');
  const fx = await import('./fixtures');
  const A = await import('@/app/office/[league]/video/actions');
  const { GET: download } = await import('@/app/office/[league]/video/cameras/[id]/spiideo-schedule.csv/route');
  const { spiideoStatus } = await import('@/lib/video/spiideo-office');
  const { SpiideoGameNote } = await import('@/components/office/spiideo/SpiideoGameNote');
  const { SpiideoSetup } = await import('@/components/office/spiideo/SpiideoSetup');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { seedDemoSpiideo } = await import('@/server/demo/spiideo');
  const { parseCsv } = await import('@/lib/office/csv');
  const { SCHEDULE_COLUMNS } = await import('@/lib/video/spiideo');

  const saved = { ...process.env };
  let lg: Awaited<ReturnType<typeof fx.makeLeague>>;
  let other: Awaited<ReturnType<typeof fx.makeLeague>>;
  let admin: import('@/lib/auth/permissions').Viewer;
  let manager: import('@/lib/auth/permissions').Viewer;
  let otherAdmin: import('@/lib/auth/permissions').Viewer;

  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  /** Where an action sent the person, with its message. */
  const outcome = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, err => err as Error);
    const m = /^redirect (.*)$/.exec(e?.message ?? '');
    if (!m) throw e ?? new Error('the action did not redirect');
    const u = new URL(m[1], 'http://x');
    return { path: u.pathname, ok: u.searchParams.get('ok'), err: u.searchParams.get('err') };
  };
  const camera = async (id: number) => (await db.select().from(S.cameras).where(eq(S.cameras.id, id)))[0];
  const history = (id: number) => db.select().from(S.auditLog)
    .where(and(eq(S.auditLog.tableName, 'cameras'), eq(S.auditLog.rowId, String(id)))).orderBy(S.auditLog.id);
  const get = (slug: string, id: number, qs = '') => download(
    new Request(`http://x/office/${slug}/video/cameras/${id}/spiideo-schedule.csv${qs}`),
    { params: Promise.resolve({ league: slug, id: String(id) }) },
  );

  beforeAll(async () => {
    await truncateAll();
    for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN', 'BASE_DOMAIN', 'PLATFORM_NAME']) delete process.env[k];
    process.env.APP_URL = 'https://sportnex.test';
    lg = await fx.makeLeague();
    other = await fx.makeLeague();
    const ids = await Promise.all([fx.makeUser('Ada Admin'), fx.makeUser('Manny Manager'), fx.makeUser('Olga Other')]);
    admin = fx.viewerOf(ids[0], [{ leagueId: lg.league.id, role: 'admin', teamId: null }]);
    manager = fx.viewerOf(ids[1], [{ leagueId: lg.league.id, role: 'team', teamId: lg.home }]);
    otherAdmin = fx.viewerOf(ids[2], [{ leagueId: other.league.id, role: 'admin', teamId: null }]);
  });

  afterAll(() => {
    for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN', 'BASE_DOMAIN', 'PLATFORM_NAME', 'APP_URL']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  describe('what sends the picture', () => {
    let camId = 0;

    it('is saved when the office adds a camera, and in the change history', async () => {
      signedIn.viewer = admin;
      const r = await outcome(A.addCameraAction(lg.league.slug, form({ name: 'Spiideo, North', venue: String(lg.homeVenue), source: 'spiideo' })));
      expect(r.ok).toBe('Camera added. It gets its stream key once the platform connects Cloudflare Stream.');
      camId = Number(r.path.split('/').at(-1));
      expect(await camera(camId)).toMatchObject({ leagueId: lg.league.id, name: 'Spiideo, North', venueId: lg.homeVenue, source: 'spiideo', provider: 'none' });
      const [added] = await history(camId);
      expect(added).toMatchObject({ op: 'insert', userId: admin.id, leagueId: lg.league.id, via: 'office: video' });
      expect(added.newData).toMatchObject({ source: 'spiideo', name: 'Spiideo, North' });
    });

    it('a camera added without saying is “not said”', async () => {
      const r = await outcome(A.addCameraAction(lg.league.slug, form({ name: 'Press box', venue: '' })));
      expect((await camera(Number(r.path.split('/').at(-1)))).source).toBeNull();
    });

    it('changes with the camera’s details, and stays as it is when the form leaves it out', async () => {
      let r = await outcome(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Spiideo, North', venue: String(lg.homeVenue), source: 'encoder' })));
      expect(r).toMatchObject({ path: `/office/${lg.league.slug}/video/cameras/${camId}`, ok: 'Saved. It streams the games at North Arena.' });
      expect((await camera(camId)).source).toBe('encoder');
      const change = (await history(camId)).at(-1)!;
      expect(change).toMatchObject({ op: 'update', userId: admin.id, oldData: { source: 'spiideo' }, newData: { source: 'encoder' } });

      // an older form without the field
      await outcome(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Spiideo, North', venue: String(lg.homeVenue) })));
      expect((await camera(camId)).source).toBe('encoder');
      // "Not decided yet"
      await outcome(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Spiideo, North', venue: String(lg.homeVenue), source: '' })));
      expect((await camera(camId)).source).toBeNull();
      // back to Spiideo: the message points to its setup
      r = await outcome(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Spiideo, North', venue: String(lg.homeVenue), source: 'spiideo' })));
      expect(r.ok).toBe('Saved. It streams the games at North Arena. Follow the Spiideo setup to send its broadcasts here.');
      expect((await camera(camId)).source).toBe('spiideo');
    });

    it('refuses a kind it doesn’t know', async () => {
      const r = await outcome(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Spiideo, North', venue: String(lg.homeVenue), source: 'drone' })));
      expect(r.err).toBe('Choose what sends the picture from the list.');
      expect((await camera(camId)).source).toBe('spiideo');
      const add = await outcome(A.addCameraAction(lg.league.slug, form({ name: 'Bad', source: 'satellite' })));
      expect(add).toMatchObject({ path: `/office/${lg.league.slug}/video`, err: 'Choose what sends the picture from the list.' });
    });

    it('is the league admins’ to change: not a team manager’s, nor another league’s', async () => {
      const before = (await history(camId)).length;
      signedIn.viewer = manager;
      await expect(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Mine now', source: 'phone' }))).rejects.toThrow('forbidden');
      await expect(A.addCameraAction(lg.league.slug, form({ name: 'Mine', source: 'phone' }))).rejects.toThrow('forbidden');
      signedIn.viewer = otherAdmin;
      await expect(A.updateCameraAction(lg.league.slug, camId, form({ name: 'Ours', source: 'phone' }))).rejects.toThrow('forbidden');
      // through their own league's address, the camera isn't theirs
      const r = await outcome(A.updateCameraAction(other.league.slug, camId, form({ name: 'Ours', source: 'phone' })));
      expect(r.err).toBe('That camera is gone.');
      expect(await camera(camId)).toMatchObject({ name: 'Spiideo, North', source: 'spiideo' });
      expect(await history(camId)).toHaveLength(before);
    });
  });

  describe('the season schedule', () => {
    let spiideo: typeof S.cameras.$inferSelect;
    let second: typeof S.cameras.$inferSelect;
    const today = () => todayIn(fx.TZ);
    const g: Record<string, typeof S.games.$inferSelect> = {};

    beforeAll(async () => {
      await db.delete(S.cameras).where(eq(S.cameras.leagueId, lg.league.id));
      // the first camera at North Arena streams its games; a second one there streams none of them
      spiideo = await fx.makeCamera(lg, { provider: 'cloudflare', name: 'Centre ice', state: 'off' });
      const q = new URLSearchParams({ streamid: 'sid-1', passphrase: 'pp+1' });
      [spiideo] = await db.update(S.cameras).set({
        source: 'spiideo', ingest: { rtmpsUrl: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'sk-north', srtUrl: `srt://live.cloudflare.com:778?${q}` },
      }).where(eq(S.cameras.id, spiideo.id)).returning();
      second = await fx.makeCamera(lg, { provider: 'demo', name: 'Press box' });
      const south = await fx.makeCamera(lg, { provider: 'demo', venueId: lg.awayVenue, name: 'South cam' });
      g.tomorrow = await fx.makeGame(lg, { dayOffset: 1, time: '19:00' });
      g.matinee = await fx.makeGame(lg, { dayOffset: 3, time: '13:30' });
      g.noVenue = await fx.makeGame(lg, { dayOffset: 4, venueId: null });
      g.untimed = await fx.makeGame(lg, { dayOffset: 5 });
      await db.update(S.games).set({ time: null, startsAt: null, gameNumber: null }).where(eq(S.games.id, g.untimed.id));
      g.later = await fx.makeGame(lg, { dayOffset: 40, time: '20:00' });
      g.cancelled = await fx.makeGame(lg, { dayOffset: 2, status: 'cancelled' });
      g.postponed = await fx.makeGame(lg, { dayOffset: 2, status: 'postponed' });
      g.south = await fx.makeGame(lg, { dayOffset: 2, venueId: lg.awayVenue, home: lg.away, away: lg.home });
      g.otherCam = await fx.makeGame(lg, { dayOffset: 6, cameraId: south.id });
      g.secondCam = await fx.makeGame(lg, { dayOffset: 7, cameraId: second.id });
      g.played = await fx.makeGame(lg, { dayOffset: -1, status: 'final' });
      await db.update(S.games).set({ gameNumber: '12' }).where(eq(S.games.id, g.tomorrow.id));
      // its last broadcast: last night's game
      await fx.makeVideo(lg, { gameId: g.played.id, cameraId: spiideo.id, provider: 'cloudflare', startedAt: new Date(Date.now() - 20 * 3600_000) });
    });

    it('lists one broadcast per game the camera streams, to the end of the season', async () => {
      signedIn.viewer = admin;
      const res = await get(lg.league.slug, spiideo.id);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const end = addDays(today(), 40);
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${lg.league.slug}-north-arena-spiideo-${today()}-${end}.csv"`);
      // the byte-order mark, so Excel reads it as UTF-8 (text() takes it off)
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const [head, ...rows] = parseCsv(new TextDecoder().decode(bytes));
      expect(head).toEqual([...SCHEDULE_COLUMNS]);
      const col = (name: (typeof SCHEDULE_COLUMNS)[number]) => SCHEDULE_COLUMNS.indexOf(name);
      expect(rows.map(r => r[col('Game page')])).toEqual(
        [g.tomorrow, g.matinee, g.noVenue, g.untimed, g.later].map(x => `https://sportnex.test/${lg.league.slug}/games/${x.id}`),
      );
      expect(rows[0]).toEqual([
        'South Wolves at North Bears', addDays(today(), 1), '19:00', 'America/Toronto', '10', 'North Bears', 'South Wolves', 'North Arena', '12',
        `https://sportnex.test/${lg.league.slug}/games/${g.tomorrow.id}`, 'Sportnex – North Arena', 'rtmps://live.cloudflare.com:443/live/', 'sk-north',
        'srt://live.cloudflare.com:778?streamid=sid-1&passphrase=pp%2B1',
      ]);
      // a game without a rink of its own is at its home team's rink; one without a time has it empty
      expect(rows[2][col('Venue')]).toBe('North Arena');
      expect(rows[3][col('Start time')]).toBe('');
      expect(rows[3][col('Game number')]).toBe('');
    });

    it('covers the days chosen (never before today)', async () => {
      const from = addDays(today(), 2);
      const to = addDays(today(), 10);
      const rows = parseCsv(await (await get(lg.league.slug, spiideo.id, `?from=${from}&to=${to}`)).text()).slice(1);
      expect(rows.map(r => r[9].split('/').at(-1))).toEqual([g.matinee, g.noVenue, g.untimed].map(x => String(x.id)));
      const past = parseCsv(await (await get(lg.league.slug, spiideo.id, `?from=${addDays(today(), -5)}&to=${addDays(today(), 1)}`)).text()).slice(1);
      expect(past.map(r => r[9].split('/').at(-1))).toEqual([String(g.tomorrow.id)]);
    });

    it('a second camera at the same rink has only the games set to it', async () => {
      const rows = parseCsv(await (await get(lg.league.slug, second.id)).text()).slice(1);
      expect(rows.map(r => r[9].split('/').at(-1))).toEqual([String(g.secondCam.id)]);
    });

    it('leaves the stream columns empty while the camera isn’t connected', async () => {
      const [waiting] = await db.insert(S.cameras).values({ leagueId: lg.league.id, venueId: lg.awayVenue, name: 'South Spiideo', source: 'spiideo', provider: 'none', state: 'off' }).returning();
      // the south rink's first camera is the demo one: this one streams only games set to it
      const own = await fx.makeGame(lg, { dayOffset: 8, venueId: lg.awayVenue, home: lg.away, away: lg.home, cameraId: waiting.id });
      const rows = parseCsv(await (await get(lg.league.slug, waiting.id)).text()).slice(1);
      expect(rows).toHaveLength(1);
      expect(rows[0].slice(0, 2)).toEqual(['North Bears at South Wolves', own.date]);
      expect(rows[0][7]).toBe('South Arena');
      expect(rows[0][10]).toBe('Sportnex – South Arena');
      expect(rows[0].slice(11)).toEqual(['', '', '']);
    });

    it('is for the league’s admins only: the file holds the stream key', async () => {
      signedIn.viewer = manager;
      await expect(get(lg.league.slug, spiideo.id)).rejects.toThrow('forbidden');
      signedIn.viewer = otherAdmin;
      await expect(get(lg.league.slug, spiideo.id)).rejects.toThrow('forbidden');
      await expect(get(other.league.slug, spiideo.id)).rejects.toThrow('not found');
      signedIn.viewer = null;
      await expect(get(lg.league.slug, spiideo.id)).rejects.toThrow('forbidden');
      signedIn.viewer = admin;
      await expect(get(lg.league.slug, 999_999)).rejects.toThrow('not found');
      await expect(get('no-such-league', spiideo.id)).rejects.toThrow('not found');
    });

    it('tells the office how the camera is doing and what is left to schedule', async () => {
      const s = await spiideoStatus(lg.league, spiideo);
      expect(s.range).toEqual({ from: today(), to: addDays(today(), 40) });
      expect(s).toMatchObject({ today: today(), upcoming: 5, untimed: 1, toSeasonEnd: true });
      expect(s.next).toMatchObject({ id: g.tomorrow.id, title: 'SOU at NOR' });
      expect(s.last).toMatchObject({ status: 'ready', game: 'SOU at NOR' });
    });

    it('shows the setup on the camera’s page, the stream key and SRT secrets only when asked for', async () => {
      const op = async () => {};
      const reveal = async () => spiideo.ingest;
      const html = renderToStaticMarkup(await SpiideoSetup({ league: lg.league, cam: spiideo, admin: true, op, reveal }));
      for (const s of ['Spiideo setup', 'Add output', 'Sportnex – North Arena', 'rtmps://live.cloudflare.com:443/live/', 'Admin or Scheduler role',
        'live.cloudflare.com', '778', 'Nothing arriving?', 'your Spiideo account manager', 'Season schedule for Spiideo', 'Add multiple broadcasts',
        `action="/office/${lg.league.slug}/video/cameras/${spiideo.id}/spiideo-schedule.csv"`, 'SOU at NOR', 'goes live at 6:50 PM', 'New stream key',
        '5 games at North Arena', 'the rest of the season', 'SRT destination']) {
        expect(html, s).toContain(s);
      }
      // the secrets aren't in the page: they come from the server when someone presses Show
      for (const secret of ['sk-north', 'sid-1', 'pp+1', 'pp%2B1']) expect(html).not.toContain(secret);
      // a team manager at the rink sees the steps, not the schedule (it holds the key) nor the camera's actions
      const theirs = renderToStaticMarkup(await SpiideoSetup({ league: lg.league, cam: spiideo, admin: false, op, reveal }));
      expect(theirs).toContain('Spiideo setup');
      expect(theirs).not.toContain('Season schedule for Spiideo');
      expect(theirs).not.toContain('New stream key');
      // not connected yet: what to do first
      const [waiting] = await db.select().from(S.cameras).where(eq(S.cameras.name, 'South Spiideo'));
      const first = renderToStaticMarkup(await SpiideoSetup({ league: lg.league, cam: waiting, admin: true, op, reveal }));
      expect(first).toContain('First, connect the camera to the video service');
      expect(first).toContain('They show here once the camera is connected.');
      expect(first).toContain('the server address and stream key columns are empty');
    });

    it('says on the game’s page that the Spiideo camera streams it, with its setup for those who may see it', async () => {
      const note = await SpiideoGameNote({ league: lg.league, game: g.tomorrow, viewer: admin });
      const text = textOf(note);
      expect(text).toContain('Streams from the Spiideo camera at North Arena');
      expect(text).toContain(`[/office/${lg.league.slug}/video/cameras/${spiideo.id}]Spiideo setup`);
      expect(text).toContain('should go live at 6:50 PM, 10 minutes before the start');
      // the home team's manager may see the camera at their rink
      expect(textOf(await SpiideoGameNote({ league: lg.league, game: g.tomorrow, viewer: manager }))).toContain('Spiideo setup');
      // a game set to another camera, at another rink, or cancelled: nothing to say
      expect(await SpiideoGameNote({ league: lg.league, game: g.otherCam, viewer: admin })).toBeNull();
      expect(await SpiideoGameNote({ league: lg.league, game: g.south, viewer: admin })).toBeNull();
      expect(await SpiideoGameNote({ league: lg.league, game: g.cancelled, viewer: admin })).toBeNull();
      // the visiting team's manager sees the line, without the link
      const visitor = fx.viewerOf(await fx.makeUser('Vic Visitor'), [{ leagueId: lg.league.id, role: 'team', teamId: lg.away }]);
      const theirs = textOf(await SpiideoGameNote({ league: lg.league, game: g.tomorrow, viewer: visitor }));
      expect(theirs).toContain('Streams from the Spiideo camera at North Arena');
      expect(theirs).not.toContain('Spiideo setup');
    });
  });

  describe('the demo league', () => {
    it('marks one of a demo league’s cameras as a Spiideo camera, once', async () => {
      const demo = await fx.makeLeague();
      await db.update(S.leagues).set({ settings: sql`${S.leagues.settings} || '{"demo": true}'::jsonb` }).where(eq(S.leagues.id, demo.league.id));
      // no cameras yet: nothing to do
      expect(await seedDemoSpiideo(demo.league.id)).toBeNull();
      const [waiting] = await db.insert(S.cameras).values({ leagueId: demo.league.id, venueId: null, name: 'Floating', provider: 'none', state: 'off' }).returning();
      const rinkCam = await fx.makeCamera(demo, { provider: 'demo', name: 'Centre ice' });
      expect(await seedDemoSpiideo(demo.league.id)).toBe(rinkCam.id);
      expect(await seedDemoSpiideo(demo.league.id)).toBeNull();
      const cams = await db.select().from(S.cameras).where(eq(S.cameras.leagueId, demo.league.id));
      expect(cams.filter(c => c.source === 'spiideo').map(c => c.id)).toEqual([rinkCam.id]);
      // still a demo camera: no stream key
      expect(cams.find(c => c.id === rinkCam.id)).toMatchObject({ provider: 'demo', ingest: null });
      expect(cams.find(c => c.id === waiting.id)?.source).toBeNull();
      // not a change anyone made: not in the history
      expect(await history(rinkCam.id)).toHaveLength(0);
    });

    it('leaves a league that isn’t a demo alone', async () => {
      const real = await fx.makeLeague();
      const cam = await fx.makeCamera(real, { provider: 'demo' });
      expect(await seedDemoSpiideo(real.league.id)).toBeNull();
      expect((await camera(cam.id)).source).toBeNull();
    });
  });
});
