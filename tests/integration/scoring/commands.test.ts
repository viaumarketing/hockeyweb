// The scoring console's commands against the test database: saved once per request id, checked
// against who is scoring, refused commands leave nothing behind, history records the scorer.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('scoring commands', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { runCommand, loadConsoleState } = await import('@/lib/scoring/server');
  const { CommandError } = await import('@/lib/scoring/reducer');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  type Command = import('@/lib/scoring/commands').Command;

  let gameId = 0;
  let leagueId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  let keeper: Viewer;
  let coach: Viewer;
  let fan: Viewer;
  let seq = 0;

  const viewer = (id: number, memberships: Viewer['memberships'], name = `User ${id}`): Viewer => ({
    id, email: `u${id}@example.com`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null,
  });
  const send = (command: Command, v: Viewer | null = keeper, requestId = `req-${++seq}-test`) =>
    runCommand({ gameId, requestId, command, viewer: v });
  const refused = async (p: Promise<unknown>, status: number, msg?: RegExp) => {
    const err = await p.then(() => null, e => e);
    expect(err).toBeInstanceOf(CommandError);
    expect((err as InstanceType<typeof CommandError>).status).toBe(status);
    if (msg) expect((err as Error).message).toMatch(msg);
  };

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({ slug: 'testl', name: 'Test League', abbreviation: 'TL', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = h.id;
    away = a.id;
    const add = async (key: string, teamId: number, number: string, position: string, status = 'active') => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId: season.id, teamId, playerId: p.id, number, status });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 6; i++) await add(`h${i}`, home, String(i), 'F');
    await add('hg', home, '30', 'G');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), 'F');
    await add('ag', away, '35', 'G');
    await add('hInj', home, '44', 'F', 'injured');
    const [g] = await db.insert(S.games).values({ leagueId, seasonId: season.id, date: '2026-12-13', time: '19:30', homeTeamId: home, awayTeamId: away }).returning();
    gameId = g.id;
    const users = await db.insert(S.users).values([
      { email: 'keeper@example.com', name: 'Kim Keeper' },
      { email: 'coach@example.com', name: 'Cole Coach' },
      { email: 'fan@example.com', name: 'Fay Fan' },
    ]).returning();
    keeper = viewer(users[0].id, [{ leagueId, role: 'scorekeeper', teamId: null }], 'Kim Keeper');
    coach = viewer(users[1].id, [{ leagueId, role: 'team', teamId: home }], 'Cole Coach');
    fan = viewer(users[2].id, [], 'Fay Fan');
  });

  it('loads the console only for people who can score', async () => {
    const res = await loadConsoleState(gameId, keeper);
    expect('state' in res).toBe(true);
    if ('state' in res) {
      expect(res.state.defaultStarters[home]).toBe(pid.hg);
      expect(res.state.roster.filter(r => r.teamId === home)).toHaveLength(8);
      expect(res.state.perms).toMatchObject({ mode: 'full', reopen: true, office: false });
    }
    expect(await loadConsoleState(gameId, fan)).toMatchObject({ status: 403 });
    expect(await loadConsoleState(gameId, null)).toMatchObject({ status: 401 });
    expect(await loadConsoleState(999_999, keeper)).toMatchObject({ status: 404 });
  });

  it('starts the game: lineups, starting goalies, version', async () => {
    const out = await send({ type: 'game.start' });
    expect(out.sheet.game.status).toBe('live');
    const [g] = await db.select().from(S.games).where(eq(S.games.id, gameId));
    expect(g.status).toBe('live');
    expect(g.version).toBe(1);
    const lineup = await db.select().from(S.gameLineups).where(eq(S.gameLineups.gameId, gameId));
    expect(lineup).toHaveLength(14); // the injured player is not dressed
    const goalies = await db.select().from(S.gameEvents).where(and(eq(S.gameEvents.gameId, gameId), eq(S.gameEvents.type, 'goalie')));
    expect(goalies.map(e => e.playerId).sort()).toEqual([pid.hg, pid.ag].sort());
  });

  it('saves a goal exactly once per request id', async () => {
    const cmd: Command = { type: 'goal.add', teamId: home, period: 1, elapsed: 95, playerId: pid.h1, assist1Id: pid.h2, onIceFor: [pid.h3], onIceAgainst: [pid.a1] };
    const first = await send(cmd, keeper, 'goal-request-1');
    expect(first.repeat).toBe(false);
    expect(first.createdId).toBeGreaterThan(0);
    const again = await send(cmd, keeper, 'goal-request-1');
    expect(again.repeat).toBe(true);
    expect(again.createdId).toBe(first.createdId);
    const goals = await db.select().from(S.gameEvents).where(and(eq(S.gameEvents.gameId, gameId), eq(S.gameEvents.type, 'goal')));
    expect(goals).toHaveLength(1);
    const [g] = await db.select().from(S.games).where(eq(S.games.id, gameId));
    expect([g.homeScore, g.awayScore]).toEqual([1, 0]);
    const onIce = await db.select().from(S.goalOnIce).where(eq(S.goalOnIce.eventId, first.createdId!));
    expect(onIce).toHaveLength(4); // scorer, assist, one more skater, one opponent
    const shots = await db.select().from(S.gameShots).where(eq(S.gameShots.gameId, gameId));
    expect(shots).toEqual([{ gameId, teamId: home, period: 1, shots: 1 }]);
    // the scorer's change is in the history, under their name
    const audit = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'game_events'), eq(S.auditLog.rowId, String(first.createdId))));
    expect(audit[0]).toMatchObject({ op: 'insert', userId: keeper.id, actorName: 'Kim Keeper', gameId });
  });

  it('edits and deletes an event, keeping the score right', async () => {
    const pen = await send({ type: 'penalty.add', teamId: away, period: 1, elapsed: 200, playerId: pid.a2, infraction: 'Tripping' });
    const [row] = await db.select().from(S.gameEvents).where(eq(S.gameEvents.id, pen.createdId!));
    expect(row).toMatchObject({ pim: 2, infraction: 'Tripping' });
    expect(row.penaltyClassId).not.toBeNull();
    const g2 = await send({ type: 'goal.add', teamId: away, period: 1, elapsed: 300, playerId: pid.a3 });
    await send({ type: 'event.update', eventId: g2.createdId!, patch: { playerId: pid.a4, elapsed: 310 } });
    const [ed] = await db.select().from(S.gameEvents).where(eq(S.gameEvents.id, g2.createdId!));
    expect([ed.playerId, ed.elapsed]).toEqual([pid.a4, 310]);
    await send({ type: 'event.delete', eventId: g2.createdId! });
    const [g] = await db.select().from(S.games).where(eq(S.games.id, gameId));
    expect([g.homeScore, g.awayScore]).toEqual([1, 0]);
  });

  it('refuses commands it must refuse, and saves nothing for them', async () => {
    const before = (await db.select().from(S.games).where(eq(S.games.id, gameId)))[0].version;
    await refused(send({ type: 'goal.add', teamId: home, period: 1, elapsed: 400, playerId: pid.a1 }, keeper, 'bad-goal-1'), 400, /not on that team/);
    await refused(send({ type: 'clock', action: 'start' }, fan), 403);
    await refused(send({ type: 'game.reopen' }), 400, /not final/);
    await refused(send({ type: 'event.delete', eventId: 999_999 }), 400, /no longer on the game sheet/);
    const after = (await db.select().from(S.games).where(eq(S.games.id, gameId)))[0].version;
    expect(after).toBe(before);
    // the refused request id was not used up: the corrected command goes through under it
    const fixed = await send({ type: 'goal.add', teamId: home, period: 1, elapsed: 400, playerId: pid.h4 }, keeper, 'bad-goal-1');
    expect(fixed.repeat).toBe(false);
  });

  it('adds a player to a team from the console', async () => {
    const out = await send({ type: 'roster.add', teamId: away, firstName: 'Nina', lastName: 'Newcomer', position: 'D', number: '77', status: 'ap' });
    expect(out.createdId).toBeGreaterThan(0);
    expect(out.roster?.some(r => r.playerId === out.createdId && r.status === 'ap')).toBe(true);
    expect(out.sheet.lineup.find(l => l.playerId === out.createdId)).toMatchObject({ teamId: away, number: '77' });
    await refused(send({ type: 'roster.add', teamId: away, firstName: 'Nina', lastName: 'Newcomer' }), 400, /already in the league/);
    // a team manager adds to their own team only
    await refused(send({ type: 'roster.add', teamId: away, firstName: 'Zed', lastName: 'Zero' }, coach), 403);
  });

  it('makes the game final, then only the final-game commands', async () => {
    await send({ type: 'game.final', finalType: 'REG' });
    const [g] = await db.select().from(S.games).where(eq(S.games.id, gameId));
    expect(g).toMatchObject({ status: 'final', finalType: 'REG', homeScore: 2, awayScore: 0 });
    await refused(send({ type: 'shots.adjust', teamId: home, period: 3, delta: 1 }), 400, /final/);
    await send({ type: 'meta', star1Id: pid.h1, attendance: 450 });
    // the home team's manager can't score a final game, but can sign its sheet
    await refused(send({ type: 'meta', attendance: 1 }, coach), 403);
    await send({ type: 'signoff', side: 'home', name: 'Cole Coach', title: 'Head coach', signature: 'M 1 1 L 20 20' }, coach);
    await send({ type: 'signoff', side: 'referee', name: 'Rhea Referee' });
    const [signed] = await db.select().from(S.games).where(eq(S.games.id, gameId));
    expect(signed.officialAt).not.toBeNull();
    expect(signed.officialBy).toBe(keeper.id);
    // signed by the referee: the league office only
    await refused(send({ type: 'game.reopen' }), 403, /referee signed/);
    const office = viewer(keeper.id, [{ leagueId, role: 'admin', teamId: null }]);
    const back = await send({ type: 'game.reopen' }, office);
    expect(back.sheet.game).toMatchObject({ status: 'live', officialAt: null });
    expect(await db.select().from(S.gameSignoffs).where(eq(S.gameSignoffs.gameId, gameId))).toEqual([]);
  });
});
