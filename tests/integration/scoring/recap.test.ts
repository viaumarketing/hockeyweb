// Recaps and the demo simulator against the test database: a final game gets its news story, kept
// right after a correction, left alone once edited, withdrawn when the game was not played after
// all; a demo game left behind is played out to a final at once.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!ok)('scoring recaps and the demo simulator', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { runCommand } = await import('@/lib/scoring/server');
  const { writeRecap } = await import('@/lib/scoring/recap');
  const { demoGames, playOutDemoGame } = await import('@/lib/scoring/demo');
  type Command = import('@/lib/scoring/commands').Command;

  let leagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  let seq = 0;
  const send = (gameId: number, command: Command) => runCommand({ gameId, requestId: `recap-${++seq}`, command, viewer: null });
  const newGame = async (startsAt: Date, date = '2026-12-12') => {
    const [g] = await db.insert(S.games).values({ leagueId, seasonId, date, time: '19:30', startsAt, homeTeamId: home, awayTeamId: away }).returning();
    return g.id;
  };
  const storyOf = async (gameId: number) => db.select().from(S.news).where(eq(S.news.gameId, gameId));

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({
      slug: 'recapl', name: 'Recap League', shortName: 'RL', abbreviation: 'RL',
      settings: { periods: { count: 3, minutes: 20 }, recaps: { mode: 'publish', writer: 'template' }, demo: true },
    }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = h.id;
    away = a.id;
    const add = async (key: string, teamId: number, number: string, position: string) => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key.toUpperCase(), lastName: `Player${key}`, searchName: key, position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, number, status: 'active' });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 6; i++) await add(`h${i}`, home, String(i), i > 4 ? 'D' : 'F');
    await add('hg', home, '30', 'G');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), i > 4 ? 'D' : 'F');
    await add('ag', away, '35', 'G');
  });

  it('writes the story when a game goes final, keeps it right, then leaves an edited one alone', async () => {
    const gameId = await newGame(new Date(Date.now() - 3_600_000));
    await send(gameId, { type: 'game.start' });
    const nextPeriod = async () => {
      await send(gameId, { type: 'clock', action: 'end-period' });
      await send(gameId, { type: 'clock', action: 'next-period' });
    };
    await send(gameId, { type: 'goal.add', teamId: home, period: 1, elapsed: 312, playerId: pid.h1, assist1Id: pid.h2 });
    await nextPeriod();
    await send(gameId, { type: 'goal.add', teamId: away, period: 2, elapsed: 500, playerId: pid.a1 });
    await nextPeriod();
    await send(gameId, { type: 'goal.add', teamId: home, period: 3, elapsed: 700, playerId: pid.h1 });
    await send(gameId, { type: 'game.final', finalType: 'REG' });

    expect(await writeRecap(gameId)).toBe('none'); // no story to keep up yet: the listener asks to create one
    expect(await writeRecap(gameId, { create: true })).toBe('written');
    let [story] = await storyOf(gameId);
    expect(story).toMatchObject({ leagueId, kind: 'recap', status: 'published', author: 'RL staff' });
    expect(story.title).toBe('Playerh1 scores twice as Hawks beat Owls 2-1');
    expect(story.summary).toBe('Final: Awayville 1, Hometown 2. Playerh1 scores twice.');
    expect(story.body).toContain('## Scoring');
    expect(story.publishedAt).not.toBeNull();
    const [recap] = await db.select().from(S.recaps).where(eq(S.recaps.gameId, gameId));
    expect(recap).toMatchObject({ newsId: story.id, writer: 'template', note: null });
    expect(await writeRecap(gameId, { create: true })).toBe('same');

    // a correction: the site's story follows the sheet
    await send(gameId, { type: 'game.reopen' });
    await send(gameId, { type: 'goal.add', teamId: home, period: 3, elapsed: 1000, playerId: pid.h3 });
    await send(gameId, { type: 'game.final', finalType: 'REG' });
    expect(await writeRecap(gameId)).toBe('updated');
    [story] = await storyOf(gameId);
    expect(story.summary).toContain('Final: Awayville 1, Hometown 3.');
    expect(await storyOf(gameId)).toHaveLength(1);

    // not played after all: the site's story goes; final again: written again
    await db.update(S.games).set({ status: 'postponed' }).where(eq(S.games.id, gameId));
    expect(await writeRecap(gameId)).toBe('withdrawn');
    expect(await storyOf(gameId)).toHaveLength(0);
    expect(await db.select().from(S.recaps).where(eq(S.recaps.gameId, gameId))).toHaveLength(0);
    await db.update(S.games).set({ status: 'final' }).where(eq(S.games.id, gameId));
    expect(await writeRecap(gameId, { create: true })).toBe('written');

    // edited by the office: theirs now, even when the game changes or is postponed
    [story] = await storyOf(gameId);
    await db.update(S.news).set({ body: `${story.body}\n\nA word from the office.` }).where(eq(S.news.id, story.id));
    expect(await writeRecap(gameId)).toBe('edited');
    await db.update(S.games).set({ status: 'postponed' }).where(eq(S.games.id, gameId));
    expect(await writeRecap(gameId)).toBe('edited');
    expect(await storyOf(gameId)).toHaveLength(1);
  });

  it('plays a demo game left behind out to a final at once, and writes no second recap', async () => {
    const now = Date.now();
    const stale = await newGame(new Date(now - 5 * 3_600_000));
    const soon = await newGame(new Date(now - 30 * 60_000), '2026-12-13');
    const later = await newGame(new Date(now + 3_600_000), '2026-12-13');
    const list = await demoGames(now);
    expect(list.find(g => g.id === stale)).toMatchObject({ catchUp: true });
    expect(list.find(g => g.id === soon)).toMatchObject({ catchUp: false });
    expect(list.find(g => g.id === later)).toBeUndefined();

    expect(await playOutDemoGame(stale, { random: seeded(11) })).toBe(true);
    const [g] = await db.select().from(S.games).where(eq(S.games.id, stale));
    expect(g.status).toBe('final');
    expect(['REG', 'OT', 'SO']).toContain(g.finalType);
    const goals = await db.select().from(S.gameEvents).where(and(eq(S.gameEvents.gameId, stale), eq(S.gameEvents.type, 'goal')));
    const so = g.finalType === 'SO' ? 1 : 0;
    expect((g.homeScore ?? 0) + (g.awayScore ?? 0)).toBe(goals.length + so);
    expect(g.homeScore).not.toBe(g.awayScore);
    expect((await demoGames(Date.now())).find(x => x.id === stale)).toBeUndefined();

    // a recap the office wrote itself: the site writes none
    await db.insert(S.news).values({ leagueId, gameId: stale, slug: 'our-own-recap', title: 'Our own recap', kind: 'recap', status: 'published' });
    expect(await writeRecap(stale, { create: true })).toBe('exists');
  });
});
