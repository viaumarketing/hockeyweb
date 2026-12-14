// Online registration against the test database, through the server actions: the office makes a
// form (a draft nobody else sees, then open); people register (a free form at once, a paid one
// through the demo checkout, the waiting list once the form is full); the office approves (a
// player matched or made and put on a team's roster, within the roster limits), takes one off the
// waiting list (who then pays from the email's link), declines with a message, cancels and refunds
// (or says to refund in Stripe when it can't); the spreadsheet; "My registrations"; a registration
// fee unlocks nothing in the store; and the demo's camp.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ office: null as unknown, viewer: null as unknown }));
// audited() reads the request's address, redirect() ends a server action: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// the league office: its admin, or nobody (forbidden)
vi.mock('@/lib/people/context', async orig => ({
  ...(await orig<typeof import('@/lib/people/context')>()),
  adminOffice: async () => {
    if (!signedIn.office) throw new Error('forbidden');
    return signedIn.office;
  },
}));
// the person on the league's site
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => signedIn.viewer,
  requireViewer: async (next?: string) => {
    if (!signedIn.viewer) throw new Error(`redirect /login?next=${next}`);
    return signedIn.viewer;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('online registration', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { getCurrentSeason, getLeagueById } = await import('@/lib/leagues');
  const { playerSearchName } = await import('@/lib/text');
  const { entitlementsFor } = await import('@/lib/commerce/access');
  const { attentionItems, officeAttention, officeBadges } = await import('@/lib/office/attention');
  const { formMoney, hasOpenForm, takenSpots } = await import('@/lib/registration/forms');
  const { mySignups } = await import('@/lib/registration/signups');
  const { seedDemoRegistration, DEMO_CAMP_SLUG } = await import('@/server/demo/registration');
  const office = await import('@/app/office/[league]/registration/actions');
  const csv = await import('@/app/office/[league]/registration/[id]/signups.csv/route');
  const site = await import('@/app/[league]/register/[slug]/actions');
  const { makeLeague, makeUser, viewerOf } = await import('../commerce/fixtures');

  const SLUG = 'regl';
  let leagueId = 0;
  let seasonId = 0;
  let hawks = 0;
  let owls = 0;
  let adminId = 0;
  let shinny = 0; // a free form
  let camp = 0; // a paid form, 2 spots
  const people: Record<string, ReturnType<typeof viewerOf>> = {};
  const signup: Record<string, number> = {};

  const fd = (v: Record<string, string>) => {
    const f = new FormData();
    for (const [k, x] of Object.entries(v)) f.set(k, x);
    return f;
  };
  /** What a server action did: the address it sent to (flash included), or the error it threw. */
  const outcome = async (p: Promise<unknown>) => {
    const r = await p.then(v => v, (e: Error) => e);
    if (r instanceof Error) return decodeURIComponent(r.message.replace(/\+/g, ' '));
    return r as { ok: boolean; error?: string; fieldErrors?: Record<string, string>; data?: { confirm?: string[] } };
  };
  const idIn = (url: unknown, after: string) => Number(new RegExp(`${after}/(\\d+)`).exec(String(url))?.[1]);
  const asAdmin = async () => {
    invalidateLeague(leagueId);
    signedIn.office = { league: (await getLeagueById(leagueId))!, base: `/office/${SLUG}`, viewer: viewerOf({ id: adminId, email: 'admin@example.com', name: 'Ada Admin' }) };
  };
  const row = async (id: number) => (await db.select().from(S.registrations).where(eq(S.registrations.id, id)))[0];
  const mails = async (to: string) => db.select().from(S.emailLog).where(eq(S.emailLog.toAddr, to)).orderBy(S.emailLog.id);
  const setLimits = async (roster: Record<string, unknown> | undefined) => {
    const [lg] = await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId));
    await db.update(S.leagues).set({ settings: { ...lg.settings, roster } }).where(eq(S.leagues.id, leagueId));
    await asAdmin();
  };

  const QUESTIONS = JSON.stringify([
    { id: 'birthdate', required: true },
    { id: 'position', required: false },
    { id: 'guardian', required: true },
    { id: 'emergency', required: false },
    { id: 'q_level', label: 'Level this season', type: 'select', options: ['AAA', 'AA', 'A'], required: true },
  ]);
  const WAIVERS = JSON.stringify([{ id: 'w_release', title: 'Release', body: 'Hockey has risks, and I accept them.', required: true }]);
  /** The public form, as an adult fills it in. */
  const adultForm = (first: string, last: string, birthdate: string, extra: Record<string, string> = {}) =>
    fd({ firstName: first, lastName: last, birthdate, position: 'D', 'a.q_level': 'AA', 'w.w_release': `${first} ${last}`, ...extra });

  beforeAll(async () => {
    await truncateAll();
    const lg = await makeLeague(SLUG, { timezone: 'America/Toronto' });
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true, startDate: '2026-09-15' }).returning();
    seasonId = season.id;
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW' }).returning();
    const [o] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' }).returning();
    hawks = h.id;
    owls = o.id;
    // the Hawks have two players; Ava Lee is in the league already, on no team
    for (const [first, last, birthdate, teamId] of [['Hank', 'One', '2005-01-01', hawks], ['Hal', 'Two', '2005-02-02', hawks], ['Ava', 'Lee', '2007-04-02', null]] as const) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: first, lastName: last, searchName: playerSearchName(first, last), position: 'D', birthdate }).returning();
      if (teamId) await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, status: 'active' });
    }
    const admin = await makeUser('admin@example.com', { name: 'Ada Admin', emailVerifiedAt: new Date() });
    adminId = admin.id;
    await db.insert(S.leagueMembers).values({ leagueId, userId: admin.id, role: 'admin' });
    for (const k of ['owen', 'parent', 'ava', 'zoe', 'other']) people[k] = viewerOf(await makeUser(`${k}@example.com`));
    await asAdmin();
  });

  it('the office makes a form: checked, saved as a draft nobody else sees, then opened', async () => {
    const bad = await outcome(office.saveFormAction(SLUG, null, { ok: false }, fd({ title: 'Spring camp', fee: '0.10', questions: QUESTIONS, waivers: WAIVERS })));
    expect(bad).toMatchObject({ ok: false, fieldErrors: { fee: expect.stringMatching(/A fee is at least/) } });
    const noChoices = await outcome(office.saveFormAction(SLUG, null, { ok: false }, fd({ title: 'Spring camp', questions: JSON.stringify([{ id: 'q_x', label: 'Pick', type: 'select', options: ['One'] }]), waivers: '[]' })));
    expect(noChoices).toMatchObject({ ok: false, error: '“Pick” needs at least two choices, one a line.' });

    const made = await outcome(office.saveFormAction(SLUG, null, { ok: false }, fd({
      title: 'Spring camp', kind: 'camp', fee: '150', currency: 'cad', capacity: '2', status: 'draft', intro: 'Three days on the ice.', questions: QUESTIONS, waivers: WAIVERS,
    })));
    expect(made).toMatch(/^redirect \/office\/regl\/registration\/\d+\?ok=Form created/);
    camp = idIn(made, 'registration');
    const [form] = await db.select().from(S.registrationForms).where(eq(S.registrationForms.id, camp));
    expect(form).toMatchObject({ slug: 'spring-camp', kind: 'camp', fee: 15000, capacity: 2, status: 'draft', autoApprove: false });
    expect(form.questions.map(q => q.id)).toEqual(['birthdate', 'position', 'guardian', 'emergency', 'q_level']);
    // the address is the league's own: a second form can't take it
    const again = await outcome(office.saveFormAction(SLUG, null, { ok: false }, fd({ title: 'Spring camp', questions: '[]', waivers: '[]' })));
    expect(again).toMatchObject({ ok: false, fieldErrors: { slug: expect.any(String) } });

    // a draft: not on the site, and it can't be sent
    expect(await hasOpenForm(leagueId)).toBe(false);
    signedIn.viewer = people.owen;
    expect(await outcome(site.signupAction(SLUG, camp, { ok: false }, adultForm('Owen', 'Fraser', '2006-01-09')))).toMatchObject({ ok: false, error: expect.stringMatching(/^This is a preview/) });

    // nobody but the league's admins
    signedIn.office = null;
    expect(await outcome(office.formStatusAction(SLUG, camp, fd({ status: 'open' })))).toBe('forbidden');
    await asAdmin();
    expect(await outcome(office.formStatusAction(SLUG, camp, fd({ status: 'open' })))).toMatch(/\?ok=/);
    const free = await outcome(office.saveFormAction(SLUG, null, { ok: false }, fd({ title: 'Summer shinny', kind: 'other', status: 'open', questions: QUESTIONS, waivers: WAIVERS })));
    shinny = idIn(free, 'registration');
    invalidateLeague(leagueId);
    expect(await hasOpenForm(leagueId)).toBe(true);
  });

  it('a free form sends the registration at once, tells the league’s admins once, and counts on the dashboard', async () => {
    signedIn.viewer = people.owen;
    const sent = await outcome(site.signupAction(SLUG, shinny, { ok: false }, adultForm('Owen', 'Fraser', '2006-01-09')));
    expect(sent).toMatch(/^redirect \/regl\/register\/summer-shinny\/signup\/\d+\?ok=Registration sent\. The league emails you once it has decided\./);
    signup.owen = idIn(sent, 'signup');
    expect(await row(signup.owen)).toMatchObject({ status: 'submitted', amount: 0, userId: people.owen.id, email: 'owen@example.com', firstName: 'Owen', purchaseId: null });
    expect((await mails('owen@example.com')).map(m => m.subject)).toEqual(['Registration received: Summer shinny']);
    const [alert] = await mails('admin@example.com');
    expect(alert).toMatchObject({ subject: 'New registration: Owen Fraser, Summer shinny', kind: 'office-registration' });
    expect(await db.select().from(S.alertsSent).where(eq(S.alertsSent.key, `registration:${signup.owen}`))).toHaveLength(1);

    // the same player twice: back to the first
    expect(await outcome(site.signupAction(SLUG, shinny, { ok: false }, adultForm('Owen', 'Fraser', '2006-01-09'))))
      .toBe(`redirect /regl/register/summer-shinny/signup/${signup.owen}?err=Owen Fraser is already registered for this form.`);

    const lg = (await getLeagueById(leagueId))!;
    const a = await officeAttention(lg, await getCurrentSeason(leagueId));
    expect(a.registrationsToReview).toBe(1);
    expect(officeBadges(a, { isAdmin: true, isScorekeeper: false, teamIds: [] }).registration).toBe(1);
    expect(attentionItems(a, { isAdmin: true, isScorekeeper: false, teamIds: [] }, '/office/regl').find(i => i.key === 'registrations')).toMatchObject({ count: 1, title: 'Registrations to review' });
    // public sign-ups are the person's, not an office change
    expect(await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'registrations'))).toHaveLength(0);
  });

  it('a paid form waits for the payment; the demo checkout pays it and it goes to the office', async () => {
    signedIn.viewer = people.parent;
    const minor = { firstName: 'Liam', lastName: 'Gauthier', birthdate: '2011-03-14', position: 'C', 'a.q_level': 'AAA' };
    // a minor: a parent or guardian, who signs the waiver
    const noParent = await outcome(site.signupAction(SLUG, camp, { ok: false }, fd({ ...minor, 'w.w_release': 'Liam Gauthier' })));
    expect(noParent).toMatchObject({ ok: false, fieldErrors: { 'a.guardian.name': 'Enter the parent or guardian’s full name.' } });
    const sent = await outcome(site.signupAction(SLUG, camp, { ok: false }, fd({
      ...minor, 'a.guardian.name': 'Nathalie Gauthier', 'a.guardian.phone': '613-555-0142', 'w.w_release': 'Nathalie Gauthier',
    })));
    expect(sent).toMatch(/^redirect \/regl\/register\/spring-camp\/signup\/\d+\/pay$/);
    signup.liam = idIn(sent, 'signup');
    const waiting = await row(signup.liam);
    expect(waiting).toMatchObject({ status: 'pending_payment', amount: 15000, paidAt: null });
    expect(waiting.waivers[0]).toMatchObject({ id: 'w_release', signedName: 'Nathalie Gauthier' });
    const [p] = await db.select().from(S.purchases).where(eq(S.purchases.id, waiting.purchaseId!));
    expect(p).toMatchObject({ kind: 'registration', status: 'pending', source: 'demo', leagueId, amount: 15000, label: 'Spring camp · Liam Gauthier' });
    // nothing for the league until it's paid, but the spot is held
    expect(await mails('parent@example.com')).toHaveLength(0);
    expect(await takenSpots(camp, { now: new Date() })).toBe(1);

    // someone else can't pay it
    signedIn.viewer = people.other;
    expect(await outcome(site.demoPayAction(SLUG, camp, signup.liam))).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|not found/i);
    signedIn.viewer = people.parent;
    expect(await outcome(site.demoPayAction(SLUG, camp, signup.liam))).toBe(`redirect /regl/register/spring-camp/signup/${signup.liam}?ok=Paid (demo checkout: no card was charged).`);
    const paid = await row(signup.liam);
    expect(paid).toMatchObject({ status: 'submitted', amount: 15000 });
    expect(paid.paidAt).toBeInstanceOf(Date);
    expect((await db.select().from(S.purchases).where(eq(S.purchases.id, paid.purchaseId!)))[0].status).toBe('active');
    expect((await db.select().from(S.payments).where(eq(S.payments.purchaseId, paid.purchaseId!))).map(x => [x.kind, x.amount, x.leagueId])).toEqual([['charge', 15000, leagueId]]);
    const [receipt] = await mails('parent@example.com');
    expect(receipt).toMatchObject({ subject: 'Registration received: Spring camp', kind: 'receipt' });
    expect(receipt.bodyText).toContain('This was the demo checkout: no card was charged.');
    expect((await mails('admin@example.com')).map(m => m.subject)).toContain('New registration: Liam Gauthier, Spring camp');
    // paying again changes nothing
    expect(await outcome(site.demoPayAction(SLUG, camp, signup.liam))).toMatch(/\?ok=/);
    expect(await db.select().from(S.payments).where(eq(S.payments.purchaseId, paid.purchaseId!))).toHaveLength(1);
    // a registration fee unlocks nothing in the store
    expect(await entitlementsFor(people.parent.id)).toEqual([]);
    expect((await formMoney([camp])).get(camp)).toEqual({ charged: 15000, refunded: 0 });
  });

  it('once the form is full, new registrations go on the waiting list without paying', async () => {
    signedIn.viewer = people.ava;
    const sent = await outcome(site.signupAction(SLUG, camp, { ok: false }, adultForm('Ava', 'Lee', '2007-04-02')));
    signup.ava = idIn(sent, 'signup');
    expect(await outcome(site.demoPayAction(SLUG, camp, signup.ava))).toMatch(/\?ok=Paid/);
    expect(await takenSpots(camp, { now: new Date() })).toBe(2);

    signedIn.viewer = people.zoe;
    const full = await outcome(site.signupAction(SLUG, camp, { ok: false }, adultForm('Zoe', 'Park', '2006-06-06')));
    expect(full).toMatch(/\?ok=The form is full, so the registration is on the waiting list\./);
    signup.zoe = idIn(full, 'signup');
    expect(await row(signup.zoe)).toMatchObject({ status: 'waitlist', purchaseId: null, paidAt: null, amount: 15000 });
    const [mail] = await mails('zoe@example.com');
    expect(mail.subject).toBe('On the waiting list: Spring camp');
    expect(mail.bodyText).toContain('If a spot opens, the league emails you a link to pay. Nothing has been charged.');
  });

  it('the office approves: a new player or the league’s own is put on the roster, within the roster limits', async () => {
    await asAdmin();
    const placed = await outcome(office.approveAction(SLUG, camp, signup.liam, { ok: false }, fd({ teamId: String(owls), player: 'new' })));
    expect(placed).toBe(`redirect /office/regl/registration/${camp}/${signup.liam}?ok=Liam Gauthier approved and put on the Awayville Owls roster as a new player.`);
    const liam = await row(signup.liam);
    expect(liam).toMatchObject({ status: 'approved', teamId: owls, reviewedBy: adminId });
    const [player] = await db.select().from(S.players).where(eq(S.players.id, liam.playerId!));
    expect(player).toMatchObject({ firstName: 'Liam', lastName: 'Gauthier', birthdate: '2011-03-14', position: 'C' });
    expect(await db.select().from(S.rosterEntries).where(and(eq(S.rosterEntries.playerId, player.id), eq(S.rosterEntries.teamId, owls), eq(S.rosterEntries.seasonId, seasonId)))).toHaveLength(1);
    const approved = (await mails('parent@example.com')).at(-1)!;
    expect(approved.subject).toBe('Registration approved: Spring camp');
    expect(approved.bodyText).toContain('Team: Awayville Owls.');
    // the office's decisions are in the change history
    expect((await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'registrations'))).length).toBeGreaterThan(0);

    // the Hawks have 2 players: a limit of 2 warns, and the office confirms
    await setLimits({ maxPlayers: 2, enforce: 'warn' });
    const [ava] = await db.select().from(S.players).where(and(eq(S.players.leagueId, leagueId), eq(S.players.firstName, 'Ava')));
    const warn = await outcome(office.approveAction(SLUG, camp, signup.ava, { ok: false }, fd({ teamId: String(hawks), player: String(ava.id) })));
    expect(warn).toMatchObject({ ok: false, error: 'Check before approving.', data: { confirm: [expect.stringMatching(/^The Hometown Hawks roster would go over the league’s limits:/)] } });
    expect((await row(signup.ava)).status).toBe('submitted');
    const forced = await outcome(office.approveAction(SLUG, camp, signup.ava, { ok: false }, fd({ teamId: String(hawks), player: String(ava.id), force: '1' })));
    expect(forced).toMatch(/\?ok=Ava Lee approved and put on the Hometown Hawks roster\. The roster is over the league’s limits:/);
    // matched to the league's own player: no new one
    expect((await row(signup.ava)).playerId).toBe(ava.id);
    expect(await db.select().from(S.players).where(and(eq(S.players.leagueId, leagueId), eq(S.players.firstName, 'Ava')))).toHaveLength(1);

    // a league that refuses: no way over
    await setLimits({ maxPlayers: 2, enforce: 'block' });
    const blocked = await outcome(office.approveAction(SLUG, camp, signup.zoe, { ok: false }, fd({ teamId: String(hawks), player: 'new', force: '1' })));
    expect(blocked).toMatchObject({ ok: false, fieldErrors: { teamId: expect.stringMatching(/would go over the league’s limits .* Choose another team, or make room on the roster first\./) } });
    expect((await row(signup.zoe)).status).toBe('waitlist');
    await setLimits(undefined);
  });

  it('taken off the waiting list, the person gets a link to pay, and pays', async () => {
    const r = await outcome(office.approveAction(SLUG, camp, signup.zoe, { ok: false }, fd({})));
    expect(r).toBe(`redirect /office/regl/registration/${camp}/${signup.zoe}?ok=Zoe Park approved. They got an email with a link to pay the $150.00 fee.`);
    const spot = (await mails('zoe@example.com')).at(-1)!;
    expect(spot.subject).toBe('A spot opened: Spring camp');
    expect(spot.bodyText).toContain(`/regl/register/spring-camp/signup/${signup.zoe}`);

    signedIn.viewer = people.zoe;
    expect(await outcome(site.payAction(SLUG, camp, signup.zoe))).toBe(`redirect /regl/register/spring-camp/signup/${signup.zoe}/pay`);
    expect(await outcome(site.demoPayAction(SLUG, camp, signup.zoe))).toMatch(/\?ok=Paid/);
    const zoe = await row(signup.zoe);
    expect(zoe.status).toBe('approved');
    expect(zoe.paidAt).toBeInstanceOf(Date);
    // a paid registration is the league's to cancel
    expect(await outcome(site.withdrawAction(SLUG, camp, signup.zoe))).toMatch(/\?err=The fee is paid, so only the league can cancel this registration/);
  });

  it('the office declines with a message, cancels and refunds, or says to refund in Stripe', async () => {
    await asAdmin();
    const declined = await outcome(office.signupAction(SLUG, shinny, signup.owen, fd({ op: 'decline', message: 'The shinny is for players 21 and over.' })));
    expect(declined).toBe(`redirect /office/regl/registration/${shinny}/${signup.owen}?ok=Owen Fraser’s registration declined.`);
    const mail = (await mails('owen@example.com')).at(-1)!;
    expect(mail.subject).toBe('Registration declined: Summer shinny');
    expect(mail.bodyText).toContain('A message from the league: The shinny is for players 21 and over.');
    expect(await outcome(office.signupAction(SLUG, shinny, signup.owen, fd({ op: 'waitlist' })))).toMatch(/\?err=A registration that is “Declined” can’t be put on the waiting list\./);

    // Ava is on the Hawks: cancelled and refunded, and the office hears she's still on the roster
    const cancelled = await outcome(office.signupAction(SLUG, camp, signup.ava, fd({ op: 'cancel', refund: 'on' })));
    expect(cancelled).toMatch(/\?ok=Ava Lee’s registration cancelled\. .*Ava Lee is still on the Hometown Hawks roster: remove them there if they’re leaving\./);
    const ava = await row(signup.ava);
    expect(ava.status).toBe('cancelled');
    expect((await db.select().from(S.purchases).where(eq(S.purchases.id, ava.purchaseId!)))[0].status).toBe('refunded');
    expect((await db.select().from(S.payments).where(eq(S.payments.purchaseId, ava.purchaseId!))).map(x => x.kind).sort()).toEqual(['charge', 'refund']);
    expect((await mails('ava@example.com')).at(-1)!.bodyText).toContain('Refunded: $150.00.');
    expect((await formMoney([camp])).get(camp)).toEqual({ charged: 45000, refunded: 15000 });

    // a card payment the platform can't give back by itself (no Stripe here): the office is told how
    const [p] = await db.insert(S.purchases).values({
      userId: people.other.id, email: 'other@example.com', kind: 'registration', status: 'active', source: 'stripe', leagueId, label: 'Spring camp · Max Example', amount: 15000, currency: 'cad',
    }).returning();
    const [r] = await db.insert(S.registrations).values({
      leagueId, formId: camp, userId: people.other.id, email: 'other@example.com', firstName: 'Max', lastName: 'Example', status: 'submitted', amount: 15000, purchaseId: p.id, paidAt: new Date(),
    }).returning();
    const refused = await outcome(office.signupAction(SLUG, camp, r.id, fd({ op: 'refund' })));
    expect(refused).toMatch(/\?err=The refund didn’t go through: refund the payment in Stripe’s Dashboard/);
  });

  it('the spreadsheet, for the league’s admins only', async () => {
    const get = () => csv.GET(new Request(`http://localhost/office/regl/registration/${camp}/signups.csv?status=approved`), { params: Promise.resolve({ league: SLUG, id: String(camp) }) });
    await asAdmin();
    const res = await get();
    expect(res.headers.get('content-type')).toMatch(/text\/csv/);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const text = await res.text();
    const lines = text.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('Sign-up,Status,Sent,First name,Last name,Email,Birthdate,Position,Parent or guardian,Emergency contact,Level this season,Release (signed by),Fee,Paid,Team,Office note');
    expect(lines.slice(1).map(l => l.split(',').slice(3, 5).join(' ')).sort()).toEqual(['Liam Gauthier', 'Zoe Park']);
    expect(text).toContain('Awayville Owls');
    signedIn.office = null;
    await expect(get()).rejects.toThrow('forbidden');
    await asAdmin();
  });

  it('“My registrations” lists a person’s own, and they withdraw one not paid for', async () => {
    expect((await mySignups(people.parent.id)).map(s => [s.firstName, s.status, s.form.title, s.league.slug])).toEqual([['Liam', 'approved', 'Spring camp', SLUG]]);
    // the camp is full: the office makes room (the same form, more spots)
    signedIn.viewer = people.other;
    const full = await outcome(site.signupAction(SLUG, camp, { ok: false }, adultForm('Kim', 'Example', '2006-03-03')));
    expect((await row(idIn(full, 'signup'))).status).toBe('waitlist');
    await asAdmin();
    const saved = await outcome(office.saveFormAction(SLUG, camp, { ok: false }, fd({
      title: 'Spring camp', slug: 'spring-camp', kind: 'camp', fee: '150', currency: 'cad', capacity: '10', status: 'open', questions: QUESTIONS, waivers: WAIVERS,
    })));
    expect(saved).toBe(`redirect /office/regl/registration/${camp}?ok=Form saved.`);
    const sent = await outcome(site.signupAction(SLUG, camp, { ok: false }, adultForm('Lea', 'Example', '2006-04-04')));
    const kim = idIn(sent, 'signup');
    expect((await row(kim)).status).toBe('pending_payment');
    // someone else's registration isn't theirs to withdraw
    signedIn.viewer = people.parent;
    expect(await outcome(site.withdrawAction(SLUG, camp, kim))).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|not found/i);
    signedIn.viewer = people.other;
    expect(await outcome(site.withdrawAction(SLUG, camp, kim))).toBe(`redirect /regl/register/spring-camp/signup/${kim}?ok=Registration withdrawn.`);
    const gone = await row(kim);
    expect(gone.status).toBe('cancelled');
    // the unfinished demo checkout went with it
    expect(await db.select().from(S.purchases).where(and(eq(S.purchases.userId, people.other.id), eq(S.purchases.status, 'pending')))).toHaveLength(0);
  });

  it('the demo’s camp: a dozen registrations in every state, added once', async () => {
    const [demo] = await db.insert(S.leagues).values({ slug: 'demo-reg', name: 'Demo League', abbreviation: 'DEM', timezone: 'America/Toronto' }).returning();
    await db.insert(S.venues).values({ leagueId: demo.id, name: 'Memorial Arena', city: 'Hometown' });
    const now = new Date('2026-12-14T15:00:00Z');
    const first = await seedDemoRegistration(demo.id, now);
    expect(first).toMatchObject({ created: true, registrations: 12 });
    expect(await seedDemoRegistration(demo.id, now)).toMatchObject({ created: false, formId: first.formId, registrations: 0 });
    const [form] = await db.select().from(S.registrationForms).where(eq(S.registrationForms.leagueId, demo.id));
    expect(form).toMatchObject({ slug: DEMO_CAMP_SLUG, title: 'Spring prospects camp', status: 'open', fee: 17500, capacity: 8 });
    expect(form.intro).toContain('Memorial Arena, Hometown');
    const rows = await db.select().from(S.registrations).where(eq(S.registrations.formId, form.id));
    const by = (s: string) => rows.filter(r => r.status === s).length;
    expect({ approved: by('approved'), submitted: by('submitted'), waitlist: by('waitlist'), pending: by('pending_payment'), rejected: by('rejected'), cancelled: by('cancelled') })
      .toEqual({ approved: 4, submitted: 3, waitlist: 2, pending: 1, rejected: 1, cancelled: 1 });
    expect(rows.every(r => r.email.endsWith('@example.com') && r.userId == null && r.waivers.length === 1)).toBe(true);
    // a minor's parent or guardian signed the waiver; an adult signed it themselves
    expect(rows.filter(r => r.answers['guardian.name']).length).toBeGreaterThan(3);
    for (const r of rows) expect(r.waivers[0].signedName).toBe(r.answers['guardian.name'] ?? `${r.firstName} ${r.lastName}`);
    expect(await takenSpots(form.id, { now })).toBe(7);
    expect((await formMoney([form.id])).get(form.id)).toEqual({ charged: 8 * 17500, refunded: 2 * 17500 });
    const sources = await db.selectDistinct({ source: S.purchases.source }).from(S.purchases).where(eq(S.purchases.leagueId, demo.id));
    expect(sources).toEqual([{ source: 'demo' }]);
    invalidateLeague(demo.id);
    expect(await hasOpenForm(demo.id)).toBe(true);
  });
});
