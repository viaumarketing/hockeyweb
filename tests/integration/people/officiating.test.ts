// Officials' availability and pay against the test database, through the server actions: the league
// sets its fees, the office marks days an official can't work and is warned before putting them (or
// someone already on another game that day) on a crew, sets a fee and expenses on a game's crew,
// marks games paid (recorded in the change history; the amount kept even if fees change) and takes
// a payment back, downloads the payroll CSV; an official is invited to sign in, links their account,
// marks their own days away (not anyone else's) and sees their games and pay.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ o: null as unknown, viewer: null as unknown }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// the office's actions run as the test's office; officeAdmin and officeScorekeeper check its role
vi.mock('@/lib/office/context', async orig => {
  const real = await orig<typeof import('@/lib/office/context')>();
  const cur = () => signedIn.o as import('@/lib/office/context').Office;
  return {
    ...real,
    office: async () => cur(),
    officeAdmin: async () => {
      if (!cur().isAdmin) throw new Error('forbidden');
      return cur();
    },
    officeScorekeeper: async () => {
      if (!cur().isScorekeeper) throw new Error('forbidden');
      return cur();
    },
  };
});
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => signedIn.viewer,
  requireViewer: async () => {
    if (!signedIn.viewer) throw new Error('redirect /login');
    return signedIn.viewer;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('officials’ availability and pay', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn } = await import('@/lib/dates');
  const { getLeagueById } = await import('@/lib/leagues');
  const { peekUserToken } = await import('@/lib/auth/user-tokens');
  const L = await import('@/lib/office/officials');
  const { payReport } = await import('@/lib/people/official-pay');
  const A = await import('@/app/office/[league]/officials/actions');
  const My = await import('@/app/(platform)/my/officiating/actions');
  const Join = await import('@/app/(platform)/my/officiating/join/[token]/actions');
  const Csv = await import('@/app/office/[league]/officials/pay.csv/route');
  type Office = import('@/lib/office/context').Office;

  const TZ = 'America/Toronto';
  const today = todayIn(TZ);
  const slug = 'offl';
  let leagueId = 0;
  let adminId = 0;
  let refUserId = 0;
  let otherUserId = 0;
  const off: Record<'ref1' | 'ref2' | 'lin1' | 'lin2', number> = { ref1: 0, ref2: 0, lin1: 0, lin2: 0 };
  const g: Record<'past1' | 'past2' | 'cancelled' | 'soon1' | 'soon2', number> = { past1: 0, past2: 0, cancelled: 0, soon1: 0, soon2: 0 };

  const viewer = (id: number, email: string, name: string) => ({ id, email, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null });
  /** Signed in to the office (the league read fresh, as each request does). */
  async function signIn(role: 'admin' | 'scorekeeper' = 'admin') {
    invalidateLeague(leagueId);
    const league = (await getLeagueById(leagueId))!;
    signedIn.o = {
      league, base: `/office/${slug}`, isAdmin: role === 'admin', isScorekeeper: true, isEditor: role === 'admin', teamIds: [], role, roleName: role,
      viewer: viewer(adminId, 'admin@example.com', 'Test Admin'),
    } satisfies Office;
    return signedIn.o as Office;
  }
  const form = (v: Record<string, string | string[]>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) for (const one of [x].flat()) fd.append(k, one);
    return fd;
  };
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const crewRows = (gameId: number) => db.select().from(S.gameOfficials).where(eq(S.gameOfficials.gameId, gameId));
  const crewRow = async (gameId: number, officialId: number) =>
    (await db.select().from(S.gameOfficials).where(and(eq(S.gameOfficials.gameId, gameId), eq(S.gameOfficials.officialId, officialId))))[0];
  /** The crew board's fields for some games. */
  const board = (crews: Record<number, Partial<Record<'referee_1' | 'referee_2' | 'linesman_1' | 'linesman_2', number>>>, extra: Record<string, string> = {}) => {
    const v: Record<string, string | string[]> = { g: Object.keys(crews), ...extra };
    for (const [gameId, places] of Object.entries(crews)) for (const [place, id] of Object.entries(places)) v[`crew_${gameId}_${place}`] = String(id);
    return form(v);
  };

  beforeAll(async () => {
    await truncateAll();
    const [admin] = await db.insert(S.users).values({ email: 'admin@example.com', name: 'Test Admin' }).returning();
    const [refUser] = await db.insert(S.users).values({ email: 'ref.one@example.com', name: 'Rae Fenwick' }).returning();
    const [other] = await db.insert(S.users).values({ email: 'someone@example.com', name: 'Some One' }).returning();
    adminId = admin.id;
    refUserId = refUser.id;
    otherUserId = other.id;
    const [lg] = await db.insert(S.leagues).values({ slug, name: 'Officials League', abbreviation: 'OFL', timezone: TZ }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    const [home] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [away] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    const offs = await db.insert(S.officials).values([
      { leagueId, firstName: 'Rae', lastName: 'Fenwick', role: 'referee', number: '11', email: 'ref.one@example.com' },
      { leagueId, firstName: 'Max', lastName: 'Ortiz', role: 'referee', number: '14' },
      { leagueId, firstName: 'Lou', lastName: 'Inman', role: 'linesman', number: '21', email: 'lin.one@example.com' },
      { leagueId, firstName: 'Kit', lastName: 'Lane', role: 'linesman', number: '24' },
    ]).returning();
    [off.ref1, off.ref2, off.lin1, off.lin2] = offs.map(o => o.id);
    const game = async (date: string, time: string, status: string, gameType = 'regular') =>
      (await db.insert(S.games).values({ leagueId, seasonId: season.id, date, time, homeTeamId: home.id, awayTeamId: away.id, status, gameType }).returning())[0].id;
    g.past1 = await game(addDays(today, -10), '19:00', 'final');
    g.past2 = await game(addDays(today, -5), '19:00', 'final', 'playoff');
    g.cancelled = await game(addDays(today, -4), '19:00', 'cancelled');
    g.soon1 = await game(addDays(today, 3), '19:00', 'scheduled');
    g.soon2 = await game(addDays(today, 3), '13:00', 'scheduled');
  });

  it('saves the league’s fees by role and game type (admins only)', async () => {
    await signIn('scorekeeper');
    await expect(A.savePayFees(slug, {}, form({ currency: 'cad', fee_referee_regular: '75' }))).rejects.toThrow('forbidden');
    await signIn();
    const bad = await A.savePayFees(slug, {}, form({ currency: 'cad', fee_referee_regular: 'lots' }));
    expect(bad).toMatchObject({ error: 'Enter an amount like 75 or 62.50, or leave it empty.', fieldErrors: { fee_referee_regular: expect.any(String) } });
    const msg = await redirected(A.savePayFees(slug, {}, form({
      currency: 'cad', fee_referee_regular: '75', fee_referee_playoff: '$100', fee_linesman_regular: '50', fee_linesman_playoff: '75.00', q: 'range=last-month',
    })));
    expect(msg).toBe(`redirect /office/${slug}/officials/pay?range=last-month&ok=Fees saved.#fees`);
    const [lg] = await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId));
    expect(lg.settings.officiating).toEqual({ currency: 'cad', fees: { referee: { regular: 7500, playoff: 10000 }, linesman: { regular: 5000, playoff: 7500 } } });
    const [change] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'leagues'), eq(S.auditLog.via, 'office: officials/pay')));
    expect(change).toMatchObject({ userId: adminId, op: 'update' });
  });

  it('marks days an official can’t work and warns before putting them, or someone busy that day, on a crew', async () => {
    await signIn('scorekeeper');
    const over = await A.addAway(slug, {}, form({ officialId: String(off.ref2), startsOn: addDays(today, -3), endsOn: addDays(today, -2) }));
    expect(over).toMatchObject({ error: 'Those days are over. Pick days from today on.' });
    const msg = await redirected(A.addAway(slug, {}, form({ officialId: String(off.ref2), startsOn: addDays(today, 2), endsOn: addDays(today, 4), note: 'Wedding' })));
    expect(msg).toContain('Max Ortiz marked away');
    const [b] = await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.officialId, off.ref2));
    expect(b).toMatchObject({ leagueId, startsOn: addDays(today, 2), endsOn: addDays(today, 4), note: 'Wedding', createdBy: adminId });

    // Max is away; Rae would work both games of the day
    const picks = { [g.soon1]: { referee_1: off.ref2, referee_2: off.ref1, linesman_1: off.lin1 }, [g.soon2]: { referee_1: off.ref1, linesman_1: off.lin2 } };
    const warned = await A.saveCrewBoard(slug, {}, board(picks));
    expect(warned.error).toBe('Check these officials before saving the crews.');
    const confirm = (warned.data as { confirm: string[] }).confirm;
    expect(confirm).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Max Ortiz is away on .+ \(Wedding\)\.$/),
      expect.stringMatching(/^Rae Fenwick is also on AWY at HOM, 1:00 PM on /),
      expect.stringMatching(/^Rae Fenwick is also on AWY at HOM, 7:00 PM on /),
    ]));
    expect(await crewRows(g.soon1)).toHaveLength(0);

    const saved = await redirected(A.saveCrewBoard(slug, {}, board(picks, { force: '1' })));
    expect(saved).toContain('Crews saved for 2 games.');
    expect((await crewRows(g.soon1)).map(r => r.officialId).sort()).toEqual([off.ref1, off.ref2, off.lin1].sort());
    // the Availability tab lists the crew to fix
    const conflicts = await L.awayConflicts(leagueId, today, addDays(today, 365));
    expect(conflicts).toEqual([expect.objectContaining({ gameId: g.soon1, officialId: off.ref2 })]);
    // and the dashboard counts it
    expect(await L.crewsWithAwayOfficial(leagueId, today)).toBe(1);

    // taking the days off again
    expect(await redirected(A.removeAway(slug, b.id, 'availability'))).toContain('Max Ortiz is no longer marked away');
    expect(await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.id, b.id))).toHaveLength(0);
  });

  it('sets a fee and expenses on a game’s crew, marks games paid and takes a payment back', async () => {
    await signIn();
    const crews = { [g.past1]: { referee_1: off.ref1, linesman_1: off.lin1 }, [g.past2]: { referee_1: off.ref1 }, [g.cancelled]: { referee_1: off.ref1 } };
    expect(await redirected(A.saveCrewBoard(slug, {}, board(crews, { force: '1' })))).toContain('Crews saved for 3 games.');

    const wrong = await A.saveGamePay(slug, g.past1, {}, form({ [`fee_${off.ref1}`]: '80', [`expenses_${off.ref1}`]: '', [`fee_${off.lin1}`]: '', [`expenses_${off.lin1}`]: 'gas' }));
    expect(wrong).toMatchObject({ fieldErrors: { [`expenses_${off.lin1}`]: expect.any(String) } });
    const back = `/office/${slug}/officials/pay/${off.ref1}?range=month`;
    const msg = await redirected(A.saveGamePay(slug, g.past1, {}, form({ [`fee_${off.ref1}`]: '80', [`expenses_${off.ref1}`]: '', [`fee_${off.lin1}`]: '', [`expenses_${off.lin1}`]: '18.50', back })));
    expect(msg).toContain(`redirect ${back}`);
    expect(msg).toContain('Pay saved.');
    expect(await crewRow(g.past1, off.ref1)).toMatchObject({ fee: 8000, expenses: null });
    expect(await crewRow(g.past1, off.lin1)).toMatchObject({ fee: null, expenses: 1850 });

    // a crew saved again keeps what it pays
    expect(await redirected(A.saveCrewBoard(slug, {}, board({ [g.past1]: { referee_1: off.ref1, linesman_1: off.lin1, linesman_2: off.lin2 } }, { force: '1' })))).toContain('Crews saved for 1 game.');
    expect(await crewRow(g.past1, off.lin1)).toMatchObject({ expenses: 1850 });

    let o = await signIn();
    const from = addDays(today, -30);
    const report = payReport(await L.payRows(leagueId, from, today), L.officiatingOf(o.league), today);
    const ref = report.officials.find(p => p.officialId === off.ref1)!;
    expect(ref).toMatchObject({ games: 2, total: 18000, unpaid: 18000, paid: 0 });
    expect(report.officials.find(p => p.officialId === off.lin1)).toMatchObject({ games: 1, total: 6850 });

    // the payroll CSV, for admins only
    const req = (q: string) => new Request(`http://localhost/office/${slug}/officials/pay.csv?${q}`);
    const ctx = { params: Promise.resolve({ league: slug }) } as never;
    const res = await Csv.GET(req(`range=custom&from=${from}&to=${today}`), ctx);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="offl-officials-pay-.+\.csv"/);
    const text = (await res.text()).replace(/^﻿/, '');
    expect(text.split(/\r?\n/)[0]).toBe('Official,Number,Email,Games,Fees (CAD),Expenses (CAD),Total (CAD),Paid (CAD),Unpaid (CAD)');
    expect(text).toContain('"Fenwick, Rae",11,ref.one@example.com,2,180.00,0.00,180.00,0.00,180.00');
    expect(text).toContain('"Inman, Lou",21,lin.one@example.com,1,50.00,18.50,68.50,0.00,68.50');
    const byGame = await (await Csv.GET(req(`range=custom&from=${from}&to=${today}&rows=games`), ctx)).text();
    expect(byGame).toContain('Playoffs,Referee,100.00,0.00,100.00,');
    expect(byGame).not.toContain(addDays(today, -4)); // the cancelled game doesn't pay
    await signIn('scorekeeper');
    await expect(Csv.GET(req('range=month'), ctx)).rejects.toThrow('forbidden');
    await expect(A.markOfficialPaid(slug, off.ref1, `range=custom&from=${from}&to=${today}`)).rejects.toThrow('forbidden');

    // Rae's two games are paid: when, by whom, and at the fee of the day
    o = await signIn();
    const paid = await redirected(A.markOfficialPaid(slug, off.ref1, `range=custom&from=${from}&to=${today}`));
    expect(paid).toContain('Rae Fenwick: 2 games marked paid, $180.00.');
    const p2 = await crewRow(g.past2, off.ref1);
    expect(p2).toMatchObject({ fee: 10000, paidBy: adminId });
    expect(p2.paidAt).toBeInstanceOf(Date);
    expect(await crewRow(g.past1, off.ref1)).toMatchObject({ fee: 8000, paidBy: adminId });
    expect((await crewRow(g.cancelled, off.ref1)).paidAt).toBeNull();
    expect((await crewRow(g.past1, off.lin1)).paidAt).toBeNull();
    const history = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'game_officials'), eq(S.auditLog.via, 'office: officials/pay')));
    expect(history.length).toBe(2);
    expect(history[0]).toMatchObject({ userId: adminId, op: 'update', leagueId });
    expect(await redirected(A.markOfficialPaid(slug, off.ref1, `range=custom&from=${from}&to=${today}`))).toContain('Nothing left to pay in these dates.');

    // a fee change later doesn't change what was paid
    await L.saveOfficiating(o, { currency: 'cad', fees: { referee: { regular: 7500, playoff: 12000, exhibition: null }, linesman: { regular: 5000, playoff: 7500, exhibition: null } } });
    o = await signIn();
    const after = payReport(await L.payRows(leagueId, from, today, off.ref1), L.officiatingOf(o.league), today).officials[0];
    expect(after).toMatchObject({ paid: 18000, unpaid: 0 });

    // a paid official's amounts and place on the crew stay until the payment is taken back
    const locked = await A.saveGamePay(slug, g.past2, {}, form({ [`fee_${off.ref1}`]: '90', [`expenses_${off.ref1}`]: '' }));
    expect(locked.error).toContain('Rae Fenwick was paid for this game already.');
    const keep = await A.saveCrewBoard(slug, {}, board({ [g.past2]: { referee_1: off.ref2 } }, { force: '1' }));
    expect(keep.error).toContain('Rae Fenwick was paid for the game on');
    expect((await crewRow(g.past2, off.ref1)).paidAt).not.toBeNull();

    // taken back: the fee follows the league's again when it was the league's
    await L.saveOfficiating(o, { currency: 'cad', fees: { referee: { regular: 7500, playoff: 10000, exhibition: null }, linesman: { regular: 5000, playoff: 7500, exhibition: null } } });
    await signIn();
    await expect(A.markGameUnpaid(slug, g.past2, off.ref1, back)).rejects.toThrow(`redirect ${back}`);
    expect(await crewRow(g.past2, off.ref1)).toMatchObject({ paidAt: null, paidBy: null, fee: null });
    const again = await redirected(A.markGameUnpaid(slug, g.past2, off.ref1, 'https://example.com/'));
    expect(again).toContain(`redirect /office/${slug}/officials/pay?`);
    expect(again).toContain('That game isn’t marked paid.');
  });

  it('invites an official to sign in; they link their account, mark their own days and see their games and pay', async () => {
    const o = await signIn();
    const sent = await redirected(A.inviteToSignIn(slug, off.ref1));
    expect(sent).toContain('Invitation sent to ref.one@example.com.');
    expect(await L.pendingOfficialInvite(leagueId, off.ref1)).toMatchObject({ email: 'ref.one@example.com', invitedByName: 'Test Admin' });
    const [mail] = await db.select().from(S.emailLog).where(eq(S.emailLog.toAddr, 'ref.one@example.com'));
    expect(mail).toMatchObject({ status: 'outbox', kind: 'invite', subject: 'Officials League: sign in to see your games and pay' });
    expect(mail.bodyText).toContain('/my/officiating/join/');

    // a new invitation replaces it: only the newest link works
    const old = mail.bodyText!.match(/\/my\/officiating\/join\/([A-Za-z0-9_-]+)/)![1];
    const { token } = await L.inviteOfficial(o, { ...(await L.leagueOfficial(leagueId, off.ref1))!, email: 'ref.one@example.com' });
    expect(await peekUserToken('invite', old)).toBeNull();
    expect(await peekUserToken('invite', token)).not.toBeNull();

    // someone signed in with another address can't use it
    signedIn.viewer = viewer(otherUserId, 'someone@example.com', 'Some One');
    expect(await redirected(Join.acceptOfficialInvite(token))).toContain('This invitation is for ref.one@example.com');
    expect(await peekUserToken('invite', token)).not.toBeNull();

    signedIn.viewer = viewer(refUserId, 'ref.one@example.com', 'Rae Fenwick');
    expect(await redirected(Join.acceptOfficialInvite(token))).toContain('redirect /my/officiating?');
    expect((await L.leagueOfficial(leagueId, off.ref1))!.userId).toBe(refUserId);
    expect(await peekUserToken('invite', token)).toBeNull();
    const [linked] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'officials'), eq(S.auditLog.via, 'invitation')));
    expect(linked).toMatchObject({ userId: refUserId, op: 'update', leagueId });
    expect(await L.isOfficialUser(refUserId)).toBe(true);
    expect(await L.isOfficialUser(otherUserId)).toBe(false);

    // their own days away
    const tooLong = await My.addMyAway({}, form({ league: 'all', startsOn: addDays(today, 5), endsOn: addDays(today, 400) }));
    expect(tooLong).toMatchObject({ error: 'Mark at most a year at a time.', fieldErrors: { endsOn: expect.any(String) } });
    expect(await redirected(My.addMyAway({}, form({ league: 'all', startsOn: addDays(today, 5), endsOn: addDays(today, 6), note: 'Exams' })))).toContain('Marked: you can’t work');
    const [mine] = await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.officialId, off.ref1));
    expect(mine).toMatchObject({ leagueId, note: 'Exams', createdBy: refUserId, startsOn: addDays(today, 5) });
    const [mark] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'official_blackouts'), eq(S.auditLog.via, 'my officiating')));
    expect(mark).toMatchObject({ userId: refUserId, actorRole: 'official', op: 'insert' });

    // someone else's days can't be taken off from their account
    await signIn('scorekeeper');
    await redirected(A.addOfficialAway(slug, off.ref2, {}, form({ startsOn: addDays(today, 8) })));
    const [theirs] = await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.officialId, off.ref2));
    expect(await redirected(My.removeMyAway([theirs.id]))).toContain('Those days were taken off already.');
    expect(await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.id, theirs.id))).toHaveLength(1);
    expect(await redirected(My.removeMyAway([mine.id]))).toContain('Taken off');
    expect(await db.select().from(S.officialBlackouts).where(eq(S.officialBlackouts.id, mine.id))).toHaveLength(0);

    // their games with the crew and what each pays, and their pay
    const me = await L.myOfficials(refUserId);
    expect(me.map(m => m.league.slug)).toEqual([slug]);
    const games = await L.myUpcoming(me);
    expect(games.map(x => x.gameId)).toEqual([g.soon2, g.soon1]);
    expect(games[1]).toMatchObject({ role: 'referee', fee: 7500, feeKnown: true });
    expect(games[1].crew.map(c => c.name).sort()).toEqual(['Lou Inman', 'Max Ortiz', 'Rae Fenwick']);
    const pay = await L.officialPaySummary(me[0].league, off.ref1, `${today.slice(0, 4)}-01-01`);
    expect(pay.unpaid).toMatchObject({ total: 10000, games: 1 });
    expect(pay.paid.games + pay.unpaid.games).toBe(2);
  });

  it('creates the account of a new official from their invitation', async () => {
    const o = await signIn();
    const { token } = await L.inviteOfficial(o, { ...(await L.leagueOfficial(leagueId, off.lin1))!, email: 'lin.one@example.com' });
    signedIn.viewer = null;
    const short = await Join.joinAsOfficial(token, {}, form({ name: 'Lou Inman', password: 'short' }));
    expect(short).toMatchObject({ fieldErrors: { password: expect.any(String) } });
    expect(await redirected(Join.joinAsOfficial(token, {}, form({ name: 'Lou Inman', password: 'a long pass phrase 42' })))).toContain('redirect /my/officiating?');
    const [u] = await db.select().from(S.users).where(eq(S.users.email, 'lin.one@example.com'));
    expect(u).toMatchObject({ name: 'Lou Inman' });
    expect(u.emailVerifiedAt).not.toBeNull();
    expect((await L.leagueOfficial(leagueId, off.lin1))!.userId).toBe(u.id);
    // the office can unlink it again
    await signIn();
    expect(await redirected(A.unlinkAccount(slug, off.lin1))).toContain('is no longer linked');
    expect((await L.leagueOfficial(leagueId, off.lin1))!.userId).toBeNull();
  });

  it('gives a demo league fees, days away and paid games, once', async () => {
    const { seedDemoOfficiating } = await import('@/server/demo/officials');
    const [lg] = await db.insert(S.leagues).values({ slug: 'demo-off', name: 'Demo League', abbreviation: 'DEM', timezone: TZ }).returning();
    const [season] = await db.insert(S.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true }).returning();
    const [h, a] = await db.insert(S.teams).values([
      { leagueId: lg.id, slug: 'h', city: 'Hilltop', name: 'Herons', abbr: 'HIL' },
      { leagueId: lg.id, slug: 'a', city: 'Arden', name: 'Aces', abbr: 'ARD' },
    ]).returning();
    const offs = await db.insert(S.officials).values(['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ leagueId: lg.id, firstName: x, lastName: 'Demo', role: i % 2 ? 'linesman' : 'referee' }))).returning();
    for (const days of [20, 10, 2]) {
      const [gm] = await db.insert(S.games).values({ leagueId: lg.id, seasonId: season.id, date: addDays(today, -days), time: '19:00', homeTeamId: h.id, awayTeamId: a.id, status: 'final' }).returning();
      await db.insert(S.gameOfficials).values([{ gameId: gm.id, officialId: offs[0].id, role: 'referee', slot: 1 }, { gameId: gm.id, officialId: offs[1].id, role: 'linesman', slot: 1 }]);
    }
    expect(await seedDemoOfficiating(lg.id)).toEqual({ fees: true, away: 4, expenses: 1, paid: 4 });
    const [set] = await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, lg.id));
    expect(set.settings.officiating?.fees?.referee).toEqual({ regular: 7500, playoff: 10000 });
    const paid = await L.payRows(lg.id, addDays(today, -30), today);
    expect(paid.filter(r => r.paidAt).map(r => r.fee).sort()).toEqual([5000, 5000, 7500, 7500]);
    expect(await seedDemoOfficiating(lg.id)).toEqual({ fees: false, away: 0, expenses: 0, paid: 0 });
  });
});
