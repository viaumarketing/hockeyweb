// Automatic suspensions against the test database: the engine counts each player's penalties of the
// season against the league's rules once a game is final (once per rule and penalty, the rule giving
// the most games winning), a suspension the rule makes wait for the office stays off the site and
// doesn't stop the player dressing until the office confirms it, the office confirms or dismisses
// it, the review list treats a penalty with an automatic suspension as handled, the alerts go out,
// and the office's rules page adds, changes, turns off and deletes rules.
import { and, eq, inArray, isNotNull, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// audited() reads the request's address, redirect() ends a server action: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock('@/lib/people/context', async orig => ({ ...(await orig<typeof import('@/lib/people/context')>()), adminOffice: async () => office.current }));

const ok = await dbAvailable();

describe.skipIf(!ok)('automatic suspensions', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn } = await import('@/lib/dates');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { getLeagueById } = await import('@/lib/leagues');
  const engine = await import('@/lib/people/auto-suspensions');
  const D = await import('@/lib/people/discipline');
  const site = await import('@/lib/site/discipline');
  const A = await import('@/app/office/[league]/discipline/actions');
  const R = await import('@/app/office/[league]/discipline/rules/actions');

  const TZ = 'America/Toronto';
  const today = todayIn(TZ);
  const day = (n: number) => addDays(today, n);
  let leagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  const cls: Record<string, number> = {};
  const gid: Record<string, number> = {};
  const ev: Record<string, number> = {};
  const rule: Record<string, number> = {};
  const league = async () => (await getLeagueById(leagueId))!;
  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const auto = () => db.select().from(S.suspensions).where(and(eq(S.suspensions.leagueId, leagueId), isNotNull(S.suspensions.ruleId)));
  const byEvent = async (key: string) => (await db.select().from(S.suspensions).where(eq(S.suspensions.eventId, ev[key])))[0];

  /** A game; penalties as [key, player, length, infraction, minutes, period, time]. */
  async function game(key: string, date: string, status: string, pens: [string, string, string, string, number, number, number][] = []) {
    const [g] = await db.insert(S.games).values({ leagueId, seasonId, date, time: '19:00', homeTeamId: home, awayTeamId: away, status, period: status === 'final' ? 3 : 0 }).returning();
    gid[key] = g.id;
    for (const [k, p, c, infraction, pim, period, elapsed] of pens) {
      const [e] = await db.insert(S.gameEvents).values({
        leagueId, gameId: g.id, type: 'penalty', teamId: p.startsWith('h') ? home : away, period, elapsed, playerId: pid[p], penaltyClassId: cls[c], infraction, pim,
      }).returning();
      ev[k] = e.id;
    }
  }

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'autol', name: 'Auto League', abbreviation: 'AUL', timezone: TZ }).returning();
    leagueId = lg.id;
    await createDefaultPenalties(db, leagueId);
    for (const c of await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.leagueId, leagueId))) cls[c.name] = c.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: 'This season', startDate: day(-60), isCurrent: true }).returning();
    seasonId = season.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' }).returning();
    home = hm.id;
    away = aw.id;
    for (const [k, first, last, pos] of [['hf', 'Hal', 'Fisher', 'C'], ['hd', 'Dan', 'Hill', 'D'], ['af', 'Ari', 'Fox', 'LW']] as const) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: first, lastName: last, searchName: `${first} ${last}`.toLowerCase(), position: pos }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId: k.startsWith('h') ? home : away, playerId: p.id, status: 'active' });
      pid[k] = p.id;
    }
    const users = await db.insert(S.users).values([
      { email: 'admin@example.com', name: 'Ada Admin', emailVerifiedAt: new Date() },
      { email: 'hawks-gm@example.com', name: 'Hawks GM', emailVerifiedAt: new Date() },
      { email: 'owls-gm@example.com', name: 'Owls GM', emailVerifiedAt: new Date() },
    ]).returning();
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: users[0].id, role: 'admin' },
      { leagueId, userId: users[1].id, role: 'team', teamId: home },
      { leagueId, userId: users[2].id, role: 'team', teamId: away },
    ]);
    // the rules, made before the season's games
    const made = new Date(Date.now() - 90 * 86_400_000);
    const rows = await db.insert(S.suspensionRules).values([
      { leagueId, name: 'Fighting majors', penaltyClassId: cls.Major, infraction: 'Fighting', count: 3, games: 1, stepUp: 1, sortOrder: 1, createdAt: made },
      { leagueId, name: 'Match penalties', penaltyClassId: cls['Match penalty'], kind: 'indefinite', review: true, sortOrder: 2, createdAt: made },
      { leagueId, name: 'Majors', penaltyClassId: cls.Major, count: 4, games: 3, sortOrder: 3, createdAt: made },
    ]).returning();
    for (const r of rows) rule[r.name] = r.id;

    await game('g1', day(-40), 'final', [['hf1', 'hf', 'Major', 'Fighting', 5, 1, 300], ['af-trip', 'af', 'Minor', 'Tripping', 2, 2, 100]]);
    await game('g2', day(-35), 'final', [['hf2', 'hf', 'Major', 'Fighting', 5, 1, 100], ['hf-rough', 'hf', 'Minor', 'Roughing', 2, 2, 200], ['af-match1', 'af', 'Match penalty', 'Spearing', 20, 3, 900]]);
    await game('g3', day(-30), 'final', [['hf3', 'hf', 'Major', 'Fighting', 5, 1, 500], ['hf-gm', 'hf', 'Game misconduct', 'Game Misconduct', 10, 1, 500]]);
    await game('g4', day(-25), 'final', [['hf4', 'hf', 'Major', 'Fighting', 5, 2, 60], ['hd-match', 'hd', 'Match penalty', 'Spearing', 20, 3, 30]]);
    await game('g5', day(-20), 'final', [['af-match2', 'af', 'Match penalty', 'Kneeing', 20, 2, 400]]);
    await game('g6', day(3), 'scheduled');
    await game('g7', day(6), 'scheduled');
    invalidateLeague(leagueId);

    const [u] = users;
    office.current = {
      league: await league(), base: '/office/autol',
      viewer: { id: u.id, email: u.email, name: u.name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
  });

  it('suspends the player whose penalty reaches a rule’s count, once, with the rule giving the most games', async () => {
    for (const k of ['g1', 'g2', 'g3', 'g4', 'g5']) await engine.applySuspensionRules(gid[k]);
    const made = await auto();
    expect(made).toHaveLength(5);
    // the 3rd fighting major: 1 game from the day after the game, in effect and on the site
    expect(await byEvent('hf3')).toMatchObject({
      ruleId: rule['Fighting majors'], personType: 'player', playerId: pid.hf, personName: 'Hal Fisher', teamId: home, gameId: gid.g3,
      infraction: 'Fighting', kind: 'games', games: 1, startDate: day(-29), status: 'active', public: true, notes: 'Automatic: Fighting majors', seasonId, createdBy: null,
    });
    // the 4th: fighting majors give 2 games, majors give 3: only the majors rule applies
    expect(await byEvent('hf4')).toMatchObject({ ruleId: rule.Majors, games: 3, notes: 'Automatic: Majors', status: 'active' });
    expect(made.filter(s => s.eventId === ev.hf4)).toHaveLength(1);
    // match penalties wait for the office: off the site, until the office ends it
    for (const k of ['af-match1', 'hd-match', 'af-match2']) {
      expect(await byEvent(k)).toMatchObject({ ruleId: rule['Match penalties'], status: 'pending', public: false, kind: 'indefinite', games: null, notes: 'Automatic: Match penalties' });
    }
    // nothing for the first two majors, the minors, or the game misconduct no rule counts
    for (const k of ['hf1', 'hf2', 'hf-rough', 'af-trip', 'hf-gm']) expect(await byEvent(k)).toBeUndefined();
    // the engine is no one's change: not in the history
    expect(await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'suspensions'))).toHaveLength(0);
  });

  it('can run again for the same games: nothing more', async () => {
    for (const k of ['g1', 'g2', 'g3', 'g4', 'g5', 'g3']) expect((await engine.applySuspensionRules(gid[k])).created).toEqual([]);
    expect(await auto()).toHaveLength(5);
    // a game not final yet: nothing
    expect(await engine.applySuspensionRules(gid.g6)).toEqual({ created: [], removed: 0 });
  });

  it('tells the league’s admins about each one, and the team’s managers about one in effect', async () => {
    const made = await auto();
    const alerts = await db.select().from(S.alertsSent).where(inArray(S.alertsSent.key, made.map(s => `auto-susp:${s.id}`)));
    expect(alerts).toHaveLength(5);
    expect(alerts.every(a => a.kind === 'office-auto-suspension' && a.emails === 1)).toBe(true);
    const pending = await byEvent('af-match2');
    expect(alerts.find(a => a.key === `auto-susp:${pending.id}`)?.title).toMatch(/^Suspension to confirm: Ari Fox \(OWL\), until the league lifts it$/);
    const mail = await db.select().from(S.emailLog).where(eq(S.emailLog.kind, 'office-auto-suspension'));
    expect(mail.every(m => m.toAddr === 'admin@example.com')).toBe(true);
    expect(mail.find(m => m.subject.startsWith('Suspension to confirm: Ari Fox'))?.bodyText).toMatch(/season’s 1st match penalty/);
    // the Hawks' managers: Hal can't dress (his 3-game suspension is on now; the 1-game one was served already)
    const managers = await db.select().from(S.alertsSent).where(like(S.alertsSent.key, 'susp:%'));
    expect(managers.map(a => a.key)).toEqual([`susp:${(await byEvent('hf4')).id}`]);
    expect(managers[0]).toMatchObject({ kind: 'office-suspension', emails: 1 });
    const [m] = await db.select().from(S.emailLog).where(eq(S.emailLog.kind, 'office-suspension'));
    expect(m).toMatchObject({ toAddr: 'hawks-gm@example.com', subject: 'Hal Fisher is suspended: 3 games' });
  });

  it('keeps a suspension waiting for the office off the site, the game sheets and the review list', async () => {
    const L = await league();
    const flagged = await D.suspendedPlayerIds(leagueId, gid.g6);
    expect(flagged.has(pid.hf)).toBe(true);
    expect(flagged.has(pid.af)).toBe(false);
    expect(flagged.has(pid.hd)).toBe(false);
    expect((await D.currentByPlayer(leagueId)).has(pid.af)).toBe(false);
    const shown = await site.publicSuspensions(leagueId);
    expect(shown.map(s => s.eventId).sort()).toEqual([ev.hf3, ev.hf4].sort());
    expect((await site.suspendedNow(leagueId)).has(pid.af)).toBe(false);
    expect((await D.getSuspension(leagueId, (await byEvent('af-match2')).id))?.state).toBe('pending');
    expect(await D.pendingSuspensionCount(leagueId)).toBe(3);
    // handled: the penalties with an automatic suspension; still to review: Hal's game misconduct,
    // although the rules suspended him in that game (only the office's own suspension covers the game)
    const queue = (await D.reviewQueue(L)).map(e => e.id);
    expect(queue).toContain(ev['hf-gm']);
    for (const k of ['af-match1', 'hd-match', 'af-match2']) expect(queue).not.toContain(ev[k]);
  });

  it('lets the office confirm one: in effect from today, on the site, and the managers hear', async () => {
    const s = await byEvent('af-match2');
    expect(await redirected(A.confirmSuspension('autol', s.id, 'list'))).toMatch(/^redirect \/office\/autol\/discipline\/suspensions\?ok=Confirmed: Ari Fox is suspended \(until the league lifts it\) and it shows on the site\.$/);
    expect(await byEvent('af-match2')).toMatchObject({ status: 'active', public: true, startDate: today });
    expect((await D.suspendedPlayerIds(leagueId, gid.g6)).has(pid.af)).toBe(true);
    expect((await site.publicSuspensions(leagueId)).some(x => x.id === s.id)).toBe(true);
    const [told] = await db.select().from(S.alertsSent).where(eq(S.alertsSent.key, `susp:${s.id}`));
    expect(told).toMatchObject({ kind: 'office-suspension', emails: 1 });
    const log = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'suspensions'), eq(S.auditLog.rowId, String(s.id))));
    expect(log.map(l => [l.op, l.via])).toEqual([['update', `office: discipline/suspensions/${s.id}`]]);
    // once only
    expect(await redirected(A.confirmSuspension('autol', s.id, 'list'))).toMatch(/err=Ari Fox’s suspension isn’t waiting any more/);
  });

  it('lets the office dismiss one: it never counts, and the rule doesn’t make it again', async () => {
    const s = await byEvent('hd-match');
    // lifting or rescinding is for suspensions in effect
    expect(await redirected(A.endSuspension('autol', s.id, 'lifted', form({})))).toMatch(/err=This suspension waits for the office: confirm or dismiss it/);
    expect(await redirected(A.dismissSuspension('autol', s.id, 'detail'))).toBe(`redirect /office/autol/discipline/suspensions/${s.id}?ok=Dismissed: Dan Hill isn’t suspended for it.`);
    const after = await byEvent('hd-match');
    expect(after).toMatchObject({ status: 'rescinded', endNote: 'Dismissed', public: false });
    expect(after.endedAt).toBeInstanceOf(Date);
    expect((await D.getSuspension(leagueId, s.id))?.state).toBe('rescinded');
    expect((await engine.applySuspensionRules(gid.g4)).created).toEqual([]);
    expect((await D.reviewQueue(await league())).map(e => e.id)).not.toContain(ev['hd-match']);
    expect(await D.pendingSuspensionCount(leagueId)).toBe(1);
  });

  it('drops one still waiting when its penalty comes off the game sheet', async () => {
    const s = await byEvent('af-match1');
    await db.delete(S.gameEvents).where(eq(S.gameEvents.id, ev['af-match1']));
    expect(await engine.applySuspensionRules(gid.g2)).toEqual({ created: [], removed: 1 });
    expect(await db.select().from(S.suspensions).where(eq(S.suspensions.id, s.id))).toHaveLength(0);
    // one in effect stays: the office decides
    expect(await byEvent('hf3')).toBeDefined();
  });

  it('adds, changes, turns off and deletes rules from the office, which never reach back to past games', async () => {
    const base = { name: 'Roughing minors', penaltyClassId: String(cls.Minor), infraction: 'roughing', count: '1', games: '1', stepUp: '' };
    expect(await R.saveRule('autol', null, {}, form({ ...base, name: ' ' }))).toMatchObject({ ok: false, fieldErrors: { name: expect.any(String) } });
    expect(await R.saveRule('autol', null, {}, form({ ...base, penaltyClassId: '', infraction: '' }))).toMatchObject({ error: 'Pick a penalty length, an infraction, or both.' });
    expect(await R.saveRule('autol', null, {}, form({ ...base, infraction: 'Nonsense' }))).toMatchObject({ fieldErrors: { infraction: expect.stringMatching(/isn’t one of the league’s/) } });
    expect(await R.saveRule('autol', null, {}, form({ ...base, count: '0' }))).toMatchObject({ fieldErrors: { count: expect.any(String) } });
    expect(await R.saveRule('autol', null, {}, form({ ...base, games: '100' }))).toMatchObject({ fieldErrors: { games: expect.any(String) } });
    expect(await R.saveRule('autol', null, {}, form(base))).toMatchObject({ ok: true, message: expect.stringMatching(/^Added “Roughing minors”/) });
    const [r] = await db.select().from(S.suspensionRules).where(and(eq(S.suspensionRules.leagueId, leagueId), eq(S.suspensionRules.name, 'Roughing minors')));
    expect(r).toMatchObject({ penaltyClassId: cls.Minor, infraction: 'Roughing', count: 1, kind: 'games', games: 1, stepUp: 0, review: false, active: true, sortOrder: 4 });
    // made today: Hal's roughing minor of a past game brings nothing
    expect((await engine.applySuspensionRules(gid.g2)).created).toEqual([]);

    expect(await R.saveRule('autol', r.id, {}, form({ ...base, count: '2', indefinite: 'on', review: 'on', active: 'on' }))).toMatchObject({ ok: true });
    expect((await db.select().from(S.suspensionRules).where(eq(S.suspensionRules.id, r.id)))[0])
      .toMatchObject({ count: 2, kind: 'indefinite', games: 1, stepUp: 0, review: true, active: true });
    expect(await redirected(R.setRuleActive('autol', r.id, false))).toMatch(/ok=“Roughing minors” is off/);
    expect((await engine.leagueRules(leagueId)).find(x => x.id === r.id)?.active).toBe(false);
    expect(await redirected(R.deleteRule('autol', r.id))).toMatch(/ok=Deleted “Roughing minors”\. Suspensions it made stay\./);
    expect(await db.select().from(S.suspensionRules).where(eq(S.suspensionRules.id, r.id))).toHaveLength(0);
    expect(await redirected(R.deleteRule('autol', r.id))).toMatch(/err=That rule was deleted already/);
    const log = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'suspension_rules'));
    expect(log.map(l => l.op)).toEqual(['insert', 'update', 'update', 'delete']);
    expect(log.every(l => l.via === 'office: discipline/rules')).toBe(true);
  });

  it('finds games just made official, for the sweep', async () => {
    await db.update(S.games).set({ officialAt: new Date() }).where(eq(S.games.id, gid.g5));
    expect(await engine.recentlyOfficialGames()).toEqual([gid.g5]);
    expect(await engine.recentlyOfficialGames(new Date(Date.now() + 60 * 60_000))).toEqual([]);
  });
});
