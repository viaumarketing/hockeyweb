// Lineups the teams sent, at the scoring console, against the test database: who sees them, "Use
// this lineup" putting one on the game sheet through the console's own command and marking it used
// (only the one sent at that time), and the league's roster limits at the console: a warning, or a
// refusal when the league blocks.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('lineups the teams sent, at the console', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { runCommand, loadConsoleState, loadSheet, consoleSubmissions } = await import('@/lib/scoring/server');
  const { submissionPlan } = await import('@/lib/scoring/submissions');
  const { CommandError } = await import('@/lib/scoring/reducer');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  type Command = import('@/lib/scoring/commands').Command;

  let gameId = 0;
  let leagueId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  let keeper: Viewer;
  let coachH: Viewer;
  let coachA: Viewer;
  let seq = 0;
  // sent yesterday afternoon, with milliseconds, as a real save would be
  const sentAt = new Date(Date.now() - 20 * 3_600_000 + 123);

  const viewer = (id: number, memberships: Viewer['memberships'], name: string): Viewer => ({
    id, email: `u${id}@example.com`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null,
  });
  const send = (command: Command, v: Viewer = keeper) => runCommand({ gameId, requestId: `sub-${++seq}`, command, viewer: v });
  const submission = async (teamId: number) =>
    (await db.select().from(S.lineupSubmissions).where(and(eq(S.lineupSubmissions.gameId, gameId), eq(S.lineupSubmissions.teamId, teamId))))[0];
  const setRoster = (roster: Record<string, unknown>) =>
    db.update(S.leagues).set({ settings: { periods: { count: 3, minutes: 20 }, lineups: { teams: true, lockMinutes: 30 }, roster } }).where(eq(S.leagues.id, leagueId));

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({
      slug: 'subl', name: 'Sub League', abbreviation: 'SUB', timezone: 'America/Toronto',
      settings: { periods: { count: 3, minutes: 20 }, lineups: { teams: true, lockMinutes: 30 } },
    }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = h.id;
    away = a.id;
    const add = async (key: string, teamId: number, number: string, position: string) => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId: season.id, teamId, playerId: p.id, number, status: 'active' });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 7; i++) await add(`h${i}`, home, String(i), 'F');
    await add('hg1', home, '30', 'G');
    await add('hg2', home, '31', 'G');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), 'F');
    await add('ag', away, '35', 'G');
    // puck drop in three days
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    const [g] = await db.insert(S.games).values({
      leagueId, seasonId: season.id, date: startsAt.toISOString().slice(0, 10), time: '19:30', startsAt, homeTeamId: home, awayTeamId: away,
    }).returning();
    gameId = g.id;
    const users = await db.insert(S.users).values([
      { email: 'keeper@example.com', name: 'Kim Keeper' },
      { email: 'coach@example.com', name: 'Cole Coach' },
      { email: 'owlcoach@example.com', name: 'Olive Owl' },
    ]).returning();
    keeper = viewer(users[0].id, [{ leagueId, role: 'scorekeeper', teamId: null }], 'Kim Keeper');
    coachH = viewer(users[1].id, [{ leagueId, role: 'team', teamId: home }], 'Cole Coach');
    coachA = viewer(users[2].id, [{ leagueId, role: 'team', teamId: away }], 'Olive Owl');
    // both teams sent their lineup: the Hawks with the second goalie starting and new numbers
    await db.insert(S.lineupSubmissions).values([
      {
        gameId, teamId: home, leagueId, submittedBy: coachH.id, submittedAt: sentAt, note: 'Dark jerseys.',
        players: [
          { playerId: pid.h1, number: '91', starter: false, letter: 'C' }, { playerId: pid.h2, number: null, starter: false, letter: 'A' },
          { playerId: pid.h3, number: '3', starter: false, letter: null }, { playerId: pid.h4, number: '4', starter: false, letter: null },
          { playerId: pid.h5, number: '5', starter: false, letter: null }, { playerId: pid.h6, number: '6', starter: false, letter: null },
          { playerId: pid.hg1, number: '30', starter: false, letter: null }, { playerId: pid.hg2, number: '31', starter: true, letter: null },
        ],
      },
      { gameId, teamId: away, leagueId, submittedBy: coachA.id, submittedAt: sentAt, players: [{ playerId: pid.a1, number: '11', starter: false, letter: null }] },
    ]);
  });

  it('shows the scorekeeper both teams’ lineups, and a team manager their own until the other locks', async () => {
    const res = await loadConsoleState(gameId, keeper);
    expect('state' in res).toBe(true);
    if (!('state' in res)) return;
    expect(res.state.submissions?.map(x => [x.teamId, x.by, x.at, x.appliedAt])).toEqual([
      [home, 'Cole Coach', sentAt.getTime(), null], [away, 'Olive Owl', sentAt.getTime(), null],
    ]);
    const hawks = res.state.submissions!.find(x => x.teamId === home)!;
    expect(hawks.note).toBe('Dark jerseys.');
    expect(hawks.players.find(p => p.playerId === pid.hg2)).toEqual({ playerId: pid.hg2, number: '31', starter: true, letter: null });
    // the Hawks' manager sees the Hawks' lineup, not the Owls' (the Owls can still change theirs)
    const { row } = (await loadSheet(db, gameId))!;
    expect((await consoleSubmissions(db, row, coachH)).map(x => x.teamId)).toEqual([home]);
    // half an hour before puck drop it locks: then both
    const soon = row.startsAt!.getTime() - 20 * 60_000;
    expect((await consoleSubmissions(db, row, coachH, undefined, soon)).map(x => x.teamId)).toEqual([home, away]);
  });

  it('puts a team’s lineup on the game sheet through the console’s command, and marks it used', async () => {
    const res = await loadConsoleState(gameId, keeper);
    if (!('state' in res)) throw new Error('no console');
    const sub = res.state.submissions!.find(x => x.teamId === home)!;
    const plan = submissionPlan(sub, res.state.roster, res.state.sheet.lineup, { games: res.state.apGames, limit: res.state.apLimit });
    expect(plan.skipped).toEqual([]);
    const out = await send({ type: 'lineup.set', teamId: home, players: plan.players, starterId: plan.starterId, submitted: sub.at });
    const rows = await db.select().from(S.gameLineups).where(and(eq(S.gameLineups.gameId, gameId), eq(S.gameLineups.teamId, home)));
    expect(rows).toHaveLength(8);
    expect(rows.find(r => r.playerId === pid.h1)?.number).toBe('91');
    // no number sent: the roster's
    expect(rows.find(r => r.playerId === pid.h2)?.number).toBe('2');
    expect(rows.filter(r => r.starter).map(r => r.playerId)).toEqual([pid.hg2]);
    expect(rows.some(r => r.playerId === pid.h7)).toBe(false);
    const saved = await submission(home);
    expect(saved.appliedAt).not.toBeNull();
    expect(saved.appliedBy).toBe(keeper.id);
    // the answer carries the lineups as the scorekeeper sees them now
    expect(out.submissions?.find(x => x.teamId === home)).toMatchObject({ appliedBy: 'Kim Keeper' });
    expect(out.submissions?.find(x => x.teamId === away)?.appliedAt).toBeNull();
    // the Owls' lineup is untouched
    expect((await submission(away)).appliedAt).toBeNull();
  });

  it('leaves a lineup sent again since unmarked', async () => {
    const resent = new Date(sentAt.getTime() + 3_600_000);
    await db.update(S.lineupSubmissions).set({ submittedAt: resent, players: [{ playerId: pid.a2, number: '12', starter: false, letter: null }] })
      .where(and(eq(S.lineupSubmissions.gameId, gameId), eq(S.lineupSubmissions.teamId, away)));
    // a device still holding the earlier one uses it: the lineup goes on, the newer one stays for the scorekeeper
    await send({ type: 'lineup.set', teamId: away, players: [{ playerId: pid.a1, number: '11' }], submitted: sentAt.getTime() });
    expect((await submission(away)).appliedAt).toBeNull();
    await send({ type: 'lineup.set', teamId: away, players: [{ playerId: pid.a2, number: '12' }, { playerId: pid.ag, number: '35' }], starterId: pid.ag, submitted: resent.getTime() });
    expect((await submission(away)).appliedBy).toBe(keeper.id);
  });

  it('warns about the league’s roster limits at the console, and refuses one more player when the league blocks', async () => {
    // the Hawks dress 6 skaters; the league allows 6
    await setRoster({ maxDressedSkaters: 6, enforce: 'block' });
    const err = await send({ type: 'lineup.add', teamId: home, playerId: pid.h7 }).then(() => null, e => e);
    expect(err).toBeInstanceOf(CommandError);
    expect((err as Error).message).toBe('At most 6 skaters can dress for a game in this league. Take a skater out of the lineup first.');
    expect(await db.select().from(S.gameLineups).where(and(eq(S.gameLineups.gameId, gameId), eq(S.gameLineups.playerId, pid.h7)))).toHaveLength(0);
    // a warning only: dressed, and the console's rules carry the limit for its warnings
    await setRoster({ maxDressedSkaters: 6, enforce: 'warn' });
    await send({ type: 'lineup.add', teamId: home, playerId: pid.h7 });
    expect(await db.select().from(S.gameLineups).where(and(eq(S.gameLineups.gameId, gameId), eq(S.gameLineups.playerId, pid.h7)))).toHaveLength(1);
    const res = await loadConsoleState(gameId, keeper);
    if (!('state' in res)) throw new Error('no console');
    expect(res.state.rules.lineup?.limits).toMatchObject({ maxDressedSkaters: 6, enforce: 'warn' });
    expect(res.state.rules.lineup?.startYear).toBe(2026);
  });
});
