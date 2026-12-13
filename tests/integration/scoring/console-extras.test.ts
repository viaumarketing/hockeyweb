// The console's incident reports, officials and affiliate games against the test database: a
// report is saved once per request id and the league's admins are emailed, the officials typed at
// the console are kept, AP games are counted for the season.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('console reports, officials and AP games', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { runCommand, loadConsoleState } = await import('@/lib/scoring/server');
  const { CommandError } = await import('@/lib/scoring/reducer');
  const { apGamesPlayed } = await import('@/lib/hockey/ap-games');
  const { settleInlineJobs } = await import('@/lib/jobs');
  const { addDays, todayIn } = await import('@/lib/dates');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  type Command = import('@/lib/scoring/commands').Command;

  const today = todayIn('America/Toronto');
  let leagueId = 0;
  let seasonId = 0;
  let gameId = 0;
  let oldGameId = 0;
  let nextGameId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  const users: Record<string, Viewer> = {};
  let seq = 0;

  const viewer = (id: number, memberships: Viewer['memberships'], name: string): Viewer => ({
    id, email: `${name.split(' ')[0].toLowerCase()}@example.com`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null,
  });
  const send = (command: Command, v: Viewer | null = users.keeper, game = gameId, requestId = `req-${++seq}-extras`) =>
    runCommand({ gameId: game, requestId, command, viewer: v });
  const refused = async (p: Promise<unknown>, status: number, msg?: RegExp) => {
    const err = await p.then(() => null, e => e);
    expect(err).toBeInstanceOf(CommandError);
    expect((err as InstanceType<typeof CommandError>).status).toBe(status);
    if (msg) expect((err as Error).message).toMatch(msg);
  };
  const report = (over: Partial<Extract<Command, { type: 'report.file' }>> = {}): Command => ({
    type: 'report.file', kind: 'Fighting', body: 'Dropped the gloves after the whistle and kept punching.', reporter: 'Sam Stripes', ...over,
  });

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({
      slug: 'extras', name: 'Extras League', abbreviation: 'XL', settings: { periods: { count: 3, minutes: 20 }, apGameLimit: 2 },
    }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = h.id;
    away = a.id;
    const add = async (key: string, teamId: number, number: string, position: string, status = 'active') => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, number, status });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 6; i++) await add(`h${i}`, home, String(i), 'F');
    await add('hg', home, '30', 'G');
    await add('hap', home, '77', 'F', 'ap');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), 'F');
    await add('ag', away, '35', 'G');
    await db.insert(S.staff).values({ leagueId, teamId: away, name: 'Cory Coach', role: 'Coach' });
    const games = await db.insert(S.games).values([
      { leagueId, seasonId, date: today, time: '19:30', homeTeamId: home, awayTeamId: away },
      { leagueId, seasonId, date: addDays(today, -5), time: '19:30', homeTeamId: home, awayTeamId: away, status: 'final', homeScore: 2, awayScore: 1, finalType: 'REG' },
      { leagueId, seasonId, date: addDays(today, 7), time: '19:30', homeTeamId: away, awayTeamId: home },
    ]).returning();
    [gameId, oldGameId, nextGameId] = games.map(g => g.id);

    const rows = await db.insert(S.users).values([
      { email: 'kim@example.com', name: 'Kim Keeper' },
      { email: 'ada@example.com', name: 'Ada Admin' },
      { email: 'oli@example.com', name: 'Oli Office', alertPrefs: { staffEmail: false } },
      { email: 'cole@example.com', name: 'Cole Coach' },
      { email: 'fay@example.com', name: 'Fay Fan' },
    ]).returning();
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: rows[0].id, role: 'scorekeeper' },
      { leagueId, userId: rows[1].id, role: 'admin' },
      { leagueId, userId: rows[2].id, role: 'admin' },
      { leagueId, userId: rows[3].id, role: 'team', teamId: home },
    ]);
    users.keeper = viewer(rows[0].id, [{ leagueId, role: 'scorekeeper', teamId: null }], 'Kim Keeper');
    users.ada = viewer(rows[1].id, [{ leagueId, role: 'admin', teamId: null }], 'Ada Admin');
    users.oli = viewer(rows[2].id, [{ leagueId, role: 'admin', teamId: null }], 'Oli Office');
    users.coach = viewer(rows[3].id, [{ leagueId, role: 'team', teamId: home }], 'Cole Coach');
    users.fan = viewer(rows[4].id, [], 'Fay Fan');
  });

  it('waits for puck drop before taking a report', async () => {
    await refused(send(report()), 400, /once the game has started/);
    const res = await loadConsoleState(gameId, users.keeper);
    expect('state' in res && res.state.reportLock).toBe('A report is written once the game has started.');
  });

  it('files a report once per request id, about the penalty, and emails the admins who want it', async () => {
    await send({ type: 'game.start' });
    const pen = await send({ type: 'penalty.add', teamId: away, period: 1, elapsed: 300, playerId: pid.a1, infraction: 'Fighting', pim: 5 });
    const before = (await db.select({ v: S.games.version }).from(S.games).where(eq(S.games.id, gameId)))[0].v;

    const out = await send(report({ eventId: pen.createdId }), users.keeper, gameId, 'report-once-1');
    expect(out.createdId).toBeGreaterThan(0);
    expect(out.reports).toHaveLength(1);
    expect(out.reports?.[0]).toMatchObject({ kind: 'Fighting', reporter: 'Sam Stripes', teamId: away, about: 'a1 Playera1' });
    const again = await send(report({ eventId: pen.createdId }), users.keeper, gameId, 'report-once-1');
    expect(again).toMatchObject({ repeat: true, createdId: out.createdId });

    const saved = await db.select().from(S.incidentReports).where(eq(S.incidentReports.gameId, gameId));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ eventId: pen.createdId, teamId: away, playerId: pid.a1, createdBy: users.keeper.id, status: 'open' });
    // the game sheet itself didn't change
    expect((await db.select({ v: S.games.version }).from(S.games).where(eq(S.games.id, gameId)))[0].v).toBe(before);

    await settleInlineJobs();
    const mail = await db.select().from(S.emailLog).where(eq(S.emailLog.leagueId, leagueId));
    expect(mail.map(m => m.toAddr)).toEqual(['ada@example.com']); // Oli turned office emails off
    expect(mail[0].subject).toBe('Incident report: Fighting: a1 Playera1 (AWY)');
    const [sent] = await db.select().from(S.alertsSent).where(eq(S.alertsSent.key, `incident-report:${out.createdId}`));
    expect(sent).toMatchObject({ kind: 'incident-report', emails: 1 });
  });

  it('lets a team manager file one and see only their own; refuses what it can’t take', async () => {
    const mine = await send(report({ kind: 'Abuse of officials', staffId: null, personName: 'A fan in the stands', body: 'Threw a cup at the linesman from row 3.' }), users.coach);
    expect(mine.reports?.map(r => r.id)).toEqual([mine.createdId]);
    await refused(send(report(), users.fan), 403);
    await refused(send(report({ kind: 'Something else' })), 400, /Pick what it is about/);
    await refused(send(report({ playerId: pid.h1, teamId: away })), 400, /isn’t on that team/);
    await refused(send(report({ reporter: '' })), 400, /Say who wrote the report/);
    // staff of either team, matched to their team
    const staffReport = await send(report({ kind: 'Bench or spectator conduct', staffId: (await db.select().from(S.staff))[0].id }));
    const [row] = await db.select().from(S.incidentReports).where(eq(S.incidentReports.id, staffReport.createdId!));
    expect(row).toMatchObject({ teamId: away, personName: 'Cory Coach' });
    await settleInlineJobs();
  });

  it('sends reports about older games to the league office', async () => {
    await refused(send(report(), users.keeper, oldGameId), 400, /older games go to the league office/);
    const byOffice = await send(report(), users.ada, oldGameId);
    expect(byOffice.createdId).toBeGreaterThan(0);
    await settleInlineJobs();
    // the office isn't emailed about its own report: only Ada would be, and she wrote it
    const mail = await db.select().from(S.emailLog).where(and(eq(S.emailLog.leagueId, leagueId), eq(S.emailLog.toAddr, 'ada@example.com')));
    expect(mail.filter(m => m.subject.includes('Fighting')).length).toBe(1);
  });

  it('keeps the officials as typed at the console', async () => {
    await send({ type: 'meta', officials: 'Sam Stripes (referee), Lee Lines' });
    const [g] = await db.select({ officials: S.games.officials }).from(S.games).where(eq(S.games.id, gameId));
    expect(g.officials).toBe('Sam Stripes (referee), Lee Lines');
    const res = await loadConsoleState(gameId, users.keeper);
    expect('state' in res && res.state.sheet.game.officials).toBe('Sam Stripes (referee), Lee Lines');
  });

  it('counts affiliate games for the season, against the league’s limit', async () => {
    await send({ type: 'lineup.add', teamId: home, playerId: pid.hap });
    const counts = await apGamesPlayed(db, { seasonId, teamIds: [home] });
    expect(counts.get(`${home}:${pid.hap}`)).toBe(1);
    expect((await apGamesPlayed(db, { seasonId, teamIds: [home], excludeGameId: gameId })).get(`${home}:${pid.hap}`)).toBeUndefined();
    const res = await loadConsoleState(nextGameId, users.keeper);
    expect('state' in res).toBe(true);
    if ('state' in res) {
      expect(res.state.apGames[pid.hap]).toBe(1);
      expect(res.state.apLimit).toBe(2);
      expect(res.state.staff.map(s => s.name)).toEqual(['Cory Coach']);
    }
    // the console's own game doesn't count itself
    const live = await loadConsoleState(gameId, users.keeper);
    expect('state' in live && live.state.apGames[pid.hap]).toBe(0);
  });

  it('saves the penalties that come with one, linked to it; moves and deletes them with it', async () => {
    const cls = await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.leagueId, leagueId));
    const [fighting] = await db.select().from(S.penaltyTypes).where(and(eq(S.penaltyTypes.leagueId, leagueId), eq(S.penaltyTypes.name, 'Fighting')));
    const major = cls.find(c => c.name === 'Major')!;
    const gm = cls.find(c => c.name === 'Game misconduct')!;
    await db.insert(S.penaltyLinks).values({ leagueId, typeId: fighting.id, classId: major.id, addClassId: gm.id });
    const res = await loadConsoleState(gameId, users.keeper);
    expect('state' in res && res.state.rules.links).toEqual([{ infraction: 'Fighting', classId: major.id, addClassId: gm.id, addInfraction: null }]);

    // the console sends the game misconduct with the major, as the scorekeeper left it ticked
    const out = await send({
      type: 'penalty.add', teamId: home, period: 1, elapsed: 400, playerId: pid.h2, infraction: 'Fighting', penaltyClassId: major.id,
      extras: [{ penaltyClassId: gm.id, infraction: 'Fighting' }],
    });
    const mine = async () => (await db.select().from(S.gameEvents).where(and(eq(S.gameEvents.gameId, gameId), eq(S.gameEvents.playerId, pid.h2))))
      .filter(e => e.type === 'penalty');
    let rows = await mine();
    expect(rows).toHaveLength(2);
    const parent = rows.find(e => e.penaltyClassId === major.id)!;
    expect(parent).toMatchObject({ id: out.createdId, linkedToId: null, pim: 5 });
    expect(rows.find(e => e.penaltyClassId === gm.id)).toMatchObject({ linkedToId: parent.id, pim: gm.minutes, infraction: 'Fighting', period: 1, elapsed: 400 });
    // the sheet the console gets back knows them by their saved ids
    expect(out.sheet.events.find(e => e.penaltyClassId === gm.id && e.playerId === pid.h2)?.linkedToId).toBe(parent.id);

    // given to another player at another time: it comes along
    await send({ type: 'event.update', eventId: parent.id, patch: { playerId: pid.h3, elapsed: 455 } });
    const moved = await db.select().from(S.gameEvents).where(eq(S.gameEvents.linkedToId, parent.id));
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ playerId: pid.h3, elapsed: 455, penaltyClassId: gm.id });

    // deleted: it goes too
    await send({ type: 'event.delete', eventId: parent.id });
    expect(await db.select().from(S.gameEvents).where(eq(S.gameEvents.linkedToId, parent.id))).toHaveLength(0);
    rows = await mine();
    expect(rows).toHaveLength(0);
  });
});
