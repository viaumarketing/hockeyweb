// "You're on the clock" against the database: when a live draft's clock starts on a team's pick, the
// team's managers get one email (and a phone alert, when they have one) with the pick, the time
// allowed and the draft room's address, once per pick: a restarted clock, a pause, an undo and a
// second run of the job send nothing more. web-push is replaced: nothing leaves.
import { asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const h = vi.hoisted(() => ({ pushed: [] as { endpoint: string; body: string }[] }));
// actorFor() reads the request's address: there is no request in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: `B${'A'.repeat(86)}`, privateKey: 'C'.repeat(43) }),
  sendNotification: vi.fn(async (sub: { endpoint: string }, body: string) => {
    h.pushed.push({ endpoint: sub.endpoint, body });
    return { statusCode: 201, body: '', headers: {} };
  }),
  WebPushError: class WebPushError extends Error {
    statusCode = 0;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('on the clock in a draft', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const { settleInlineJobs } = await import('@/lib/jobs');
  const office = await import('@/lib/draft/office');
  const { allowedText, sendOnTheClock } = await import('@/lib/draft/on-the-clock');
  type Office = import('@/lib/office/context').Office;

  let admin: Office;
  let draftId = 0;
  const team: Record<string, number> = {};
  const mails = () => db.select().from(S.emailLog).where(eq(S.emailLog.kind, 'office-draft')).orderBy(asc(S.emailLog.id));
  const alerts = () => db.select().from(S.alertsSent).where(eq(S.alertsSent.kind, 'office-draft')).orderBy(asc(S.alertsSent.key));
  const run = async <T,>(p: Promise<T>) => {
    const r = await p;
    await settleInlineJobs();
    return r;
  };

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'clockl', name: 'Clock League', abbreviation: 'CL', timezone: 'America/Toronto' }).returning();
    const [s] = await db.insert(S.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true }).returning();
    const ts = await db.insert(S.teams).values(['Avon', 'Brant', 'Cobourg'].map(city => ({
      leagueId: lg.id, slug: city.toLowerCase(), city, name: 'Club', abbr: city.slice(0, 3).toUpperCase(),
    }))).returning();
    for (const t of ts) team[t.city] = t.id;
    const users = await db.insert(S.users).values([
      { email: 'office@example.com', name: 'League Office' },
      { email: 'avon@example.com', name: 'Avon Manager' },
      { email: 'brant@example.com', name: 'Brant Manager' },
      { email: 'brant-quiet@example.com', name: 'Brant Assistant', alertPrefs: { staffEmail: false, staffPush: false } },
    ]).returning();
    const [ua, avon, brant, quiet] = users;
    await db.insert(S.leagueMembers).values([
      { leagueId: lg.id, userId: ua.id, role: 'admin' },
      { leagueId: lg.id, userId: avon.id, role: 'team', teamId: team.Avon },
      { leagueId: lg.id, userId: brant.id, role: 'team', teamId: team.Brant },
      { leagueId: lg.id, userId: quiet.id, role: 'team', teamId: team.Brant },
    ]);
    // Avon's manager turned on alerts on their phone; Cobourg has no manager
    await db.insert(S.pushSubscriptions).values({ userId: avon.id, endpoint: 'https://fcm.googleapis.com/fcm/send/avon-phone', p256dh: 'key', auth: 'auth', device: 'Chrome on Android' });
    const league = (await getLeagueById(lg.id))!;
    admin = {
      league, base: '/office/clockl', isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin',
      viewer: { id: ua.id, email: ua.email, name: ua.name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
    const r = await run(office.createDraft(admin, {
      name: 'Bantam Draft 2026', slug: '', seasonId: s.id, draftAt: null, rounds: 1, orderType: 'straight', pickSeconds: 90, listId: null, public: false, description: null,
    }));
    draftId = r.id!;
    expect((await run(office.saveOrder(admin, draftId, 'manual', { teamIds: [team.Avon, team.Brant, team.Cobourg] }))).ok).toBeTruthy();
    expect((await run(office.createPicks(admin, draftId))).ok).toBe('3 picks are ready.');
  });

  it('says the time allowed in words', () => {
    expect(allowedText(90)).toBe('1 minute 30 seconds');
    expect(allowedText(120)).toBe('2 minutes');
    expect(allowedText(3600)).toBe('1 hour');
    expect(allowedText(45)).toBe('45 seconds');
  });

  it('tells nobody before the draft starts', async () => {
    expect(await sendOnTheClock(draftId)).toBe(false);
    expect(await mails()).toHaveLength(0);
  });

  it('emails the managers of the team on the clock when the draft starts, with a phone alert', async () => {
    expect((await run(office.startDraft(admin, draftId))).ok).toBe('The draft is live.');
    const [m, ...more] = await mails();
    expect(more).toHaveLength(0);
    expect(m).toMatchObject({ toAddr: 'avon@example.com', subject: 'You’re on the clock: pick 1 in the Bantam Draft 2026' });
    expect(m.bodyText).toContain('Avon Club is on the clock');
    expect(m.bodyText).toContain('Round 1, pick 1: the 1st pick overall in the Bantam Draft 2026.');
    expect(m.bodyText).toMatch(/You have 1 minute 30 seconds to make it, until \d{1,2}:\d{2} (AM|PM) league time\./);
    expect(m.bodyText).toContain(`Open the draft room: http://localhost:3000/office/clockl/drafts/${draftId}/room`);
    expect(await alerts()).toEqual([expect.objectContaining({ key: `draft:${draftId}:1`, emails: 1, devices: 1, delivered: 1 })]);
    expect(h.pushed).toHaveLength(1);
    expect(JSON.parse(h.pushed[0].body)).toMatchObject({ title: 'On the clock: pick 1', body: 'Bantam Draft 2026: 1 minute 30 seconds to pick' });
  });

  it('sends nothing more for the same pick: a restarted clock, a pause, a second run', async () => {
    expect((await run(office.restartClock(admin, draftId))).ok).toBe('Clock restarted.');
    expect((await run(office.pauseDraft(admin, draftId))).ok).toMatch(/paused/);
    expect((await run(office.startDraft(admin, draftId))).ok).toBe('The draft is back on.');
    expect(await sendOnTheClock(draftId)).toBe(false);
    expect(await mails()).toHaveLength(1);
    expect(h.pushed).toHaveLength(1);
  });

  it('tells the next team once the pick is made or passed, and not those who turned it off', async () => {
    expect((await run(office.makePick(admin, draftId, { pickId: null, name: 'Sam Reid' }))).ok).toBe('Pick is in: Sam Reid.');
    const all = await mails();
    expect(all.map(m => [m.toAddr, m.subject])).toEqual([
      ['avon@example.com', 'You’re on the clock: pick 1 in the Bantam Draft 2026'],
      ['brant@example.com', 'You’re on the clock: pick 2 in the Bantam Draft 2026'],
    ]);
    expect(all[1].bodyText).toContain('Round 1, pick 2: the 2nd pick overall');
    // nobody on Brant has a phone alert
    expect(h.pushed).toHaveLength(1);
  });

  it('sends nothing for a pick undone back onto the clock, or for a team with no manager', async () => {
    expect((await run(office.undoPick(admin, draftId))).ok).toMatch(/Pick 1 was undone/);
    expect((await run(office.makePick(admin, draftId, { pickId: null, name: 'Sam Reid' }))).ok).toBe('Pick is in: Sam Reid.');
    expect((await run(office.skipPick(admin, draftId, null))).ok).toMatch(/skipped/);
    // Cobourg is on the clock: it has no manager to tell
    expect(await mails()).toHaveLength(2);
    expect((await alerts()).map(a => a.key)).toEqual([`draft:${draftId}:1`, `draft:${draftId}:2`]);
  });
});
