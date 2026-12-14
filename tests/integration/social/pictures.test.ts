// The pictures social posts carry, drawn for real against the test database: the players of the week
// (square, wide, as a JPEG for Instagram, as a download), only once approved, and the score picture
// of a game as a JPEG.
import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

/** The size written in a PNG's header. */
function pngSize(b: Uint8Array): { width: number; height: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** The size in a JPEG's start-of-frame marker. */
function jpegSize(b: Uint8Array): { width: number; height: number } {
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xc0 && marker <= 0xc3) return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return { width: 0, height: 0 };
}

describe.skipIf(!ok)('pictures for social posts', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const stars = await import('@/app/api/og/stars/[league]/[period]/[start]/route');
  const game = await import('@/app/api/og/game/[id]/route');
  let gameId = 0;

  const get = async (path: string, params: { league: string; period: string; start: string }) => {
    const res = await stars.GET(new NextRequest(`http://localhost:3000${path}`), { params: Promise.resolve(params) });
    return { res, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
  const week = { league: 'picl', period: 'week', start: '2026-12-07' };

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'picl', name: 'Picture League', abbreviation: 'PIC', timezone: 'America/Toronto', primaryColor: '#0b2346', secondaryColor: '#c8102e' }).returning();
    const [s] = await db.insert(S.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true }).returning();
    const [hm] = await db.insert(S.teams).values({ leagueId: lg.id, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW', primaryColor: '#7a1f2b' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId: lg.id, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' }).returning();
    const people = await db.insert(S.players).values([
      { leagueId: lg.id, firstName: 'Kim', lastName: 'Lee', searchName: 'kim lee', position: 'C' },
      { leagueId: lg.id, firstName: 'Ana', lastName: 'Marchetti-Lindqvist', searchName: 'ana marchetti-lindqvist', position: 'D' },
      { leagueId: lg.id, firstName: 'Jo', lastName: 'Park', searchName: 'jo park', position: 'LW' },
      { leagueId: lg.id, firstName: 'Sam', lastName: 'Reid', searchName: 'sam reid', position: 'G' },
    ]).returning();
    const at = new Date('2026-12-14T16:00:00Z');
    const base = { leagueId: lg.id, seasonId: s.id, period: 'week', startsOn: '2026-12-07', endsOn: '2026-12-13', auto: true };
    await db.insert(S.starPicks).values([
      { ...base, slot: 'forward', playerId: people[0].id, teamId: hm.id, line: { gp: 2, g: 3, a: 2, pts: 5 }, approvedAt: at },
      { ...base, slot: 'defence', playerId: people[1].id, teamId: aw.id, line: { gp: 2, g: 1, a: 3, pts: 4 }, approvedAt: at },
      { ...base, slot: 'rookie', playerId: people[2].id, teamId: hm.id, line: { gp: 2, g: 2, a: 0, pts: 2 }, approvedAt: at },
      { ...base, slot: 'goalie', playerId: people[3].id, teamId: aw.id, line: { gp: 2, w: 2, l: 0, otl: 0, svPct: 0.951, so: 1 }, approvedAt: at },
      // the next week, picked by the stats but not approved yet
      { ...base, startsOn: '2026-12-14', endsOn: '2026-12-20', slot: 'forward', playerId: people[0].id, teamId: hm.id, line: { gp: 1, g: 1, a: 0, pts: 1 } },
    ]);
    const [g] = await db.insert(S.games).values({
      leagueId: lg.id, seasonId: s.id, date: '2026-12-12', time: '19:00', homeTeamId: hm.id, awayTeamId: aw.id, status: 'final', period: 3, homeScore: 4, awayScore: 1, finalType: 'REG',
    }).returning();
    gameId = g.id;
    invalidateLeague(lg.id);
  });

  it('draws the approved players of the week, square and wide', async () => {
    const sq = await get('/api/og/stars/picl/week/2026-12-07', week);
    expect(sq.res.status).toBe(200);
    expect(sq.res.headers.get('content-type')).toBe('image/png');
    expect(pngSize(sq.bytes)).toEqual({ width: 1080, height: 1080 });
    const wide = await get('/api/og/stars/picl/week/2026-12-07?format=wide', week);
    expect(pngSize(wide.bytes)).toEqual({ width: 1200, height: 630 });
  }, 60_000);

  it('makes a JPEG for Instagram, and a download with a file name', async () => {
    const j = await get('/api/og/stars/picl/week/2026-12-07?type=jpeg&v=1', week);
    expect(j.res.headers.get('content-type')).toBe('image/jpeg');
    expect([...j.bytes.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(jpegSize(j.bytes)).toEqual({ width: 1080, height: 1080 });
    const d = await get('/api/og/stars/picl/week/2026-12-07?format=wide&download=1', week);
    expect(d.res.headers.get('content-disposition')).toMatch(/^attachment; filename="[\w.-]+\.png"$/);
  }, 60_000);

  it('draws nothing for a week not approved yet, or an address that isn’t one', async () => {
    expect((await get('/api/og/stars/picl/week/2026-12-14', { ...week, start: '2026-12-14' })).res.status).toBe(404);
    expect((await get('/api/og/stars/picl/year/2026-12-07', { ...week, period: 'year' })).res.status).toBe(404);
    expect((await get('/api/og/stars/nope/week/2026-12-07', { ...week, league: 'nope' })).res.status).toBe(404);
  });

  it('gives a game’s score picture as a JPEG', async () => {
    const res = await game.GET(new NextRequest(`http://localhost:3000/api/og/game/${gameId}?format=square&type=jpeg`), { params: Promise.resolve({ id: String(gameId) }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(jpegSize(new Uint8Array(await res.arrayBuffer()))).toEqual({ width: 1080, height: 1080 });
  }, 60_000);
});
