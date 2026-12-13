// The V1 importer, end to end: a small V1 database (V1's own schema, a few rows in every table)
// imported into the test database, then the V2 rows checked one by one.
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../helpers/db';
import { buildFixture, PASSWORDS, T0, type Fixture } from '../fixtures/import-v1/build';

const ok = await dbAvailable();

describe.skipIf(!ok)('importing a V1 league', async () => {
  const { db, pool } = await import('@/db');
  const S = await import('@/db/schema');
  const { importV1, ImportError } = await import('@/lib/import-v1/importer');
  const { ImportReport } = await import('@/lib/import-v1/report');
  const { hashPassword, verifyPassword } = await import('@/lib/auth/password');
  const { getLeagueBySlug } = await import('@/lib/leagues');
  const { standingsFor, skaterStatsFor, gameDetail } = await import('@/lib/hockey/queries');
  const { clearAllCaches } = await import('@/lib/cache');
  const { resolveSettings } = await import('@/lib/hockey/settings');

  let fx: Fixture;
  let leagueId = 0;
  let report: InstanceType<typeof ImportReport>;
  const media = (key: string) => path.resolve(process.env.DATA_DIR || './data', 'media', key);
  // a time as the league's clock on the wall shows it (whatever the time zone rules of the day)
  const wall = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Vancouver', dateStyle: 'short', timeStyle: 'short' }).format(d);
  const count = async (table: string, where = '') => Number((await pool.query(`select count(*)::int n from ${table} ${where}`)).rows[0].n);

  beforeAll(async () => {
    await truncateAll();
    // league ids start again at 1 after the truncate: forget files earlier runs stored for them
    fs.rmSync(path.resolve(process.env.DATA_DIR || './data', 'media', 'leagues'), { recursive: true, force: true });
    fx = await buildFixture();
    // a person who already has a platform account (with their own password)
    await db.insert(S.users).values({ email: 'fan@fvhl.test', name: 'Existing Fan', passwordHash: await hashPassword('v2-fan-password') });
  });

  afterAll(async () => {
    if (fx) fs.rmSync(fx.dir, { recursive: true, force: true });
  });

  it('dry run: reports everything and changes nothing', async () => {
    const before = await count('users');
    const r = await importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl', dryRun: true });
    expect(r.dryRun).toBe(true);
    expect(r.report.written('games')).toBe(6);
    expect(r.report.written('game_events')).toBe(14);
    expect(await count('leagues')).toBe(0);
    expect(await count('users')).toBe(before);
    expect(await count('games')).toBe(0);
    // images are checked, not stored
    expect(fs.existsSync(path.resolve(process.env.DATA_DIR || './data', 'media', 'leagues'))).toBe(false);
  });

  it('imports the league', async () => {
    report = new ImportReport();
    const r = await importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl', ownerEmail: 'boss@fvhl.test' }, report);
    leagueId = r.leagueId;
    expect(r.source.games).toBe(6);
    const [l] = await db.select().from(S.leagues).where(eq(S.leagues.slug, 'fvhl'));
    expect(l).toMatchObject({
      id: leagueId, name: 'Fixture Valley Hockey League', shortName: 'FVHL', abbreviation: 'FVHL', timezone: 'America/Vancouver',
      status: 'active', primaryColor: '#112233', secondaryColor: '#445566', tagline: 'Hockey in the valley.', websiteUrl: 'https://www.fvhl.test/',
      contactEmail: 'office@fvhl.test', social: { facebook: 'https://facebook.com/fvhl' },
    });
    expect(resolveSettings(l.settings)).toMatchObject({
      video: { access: 'package', gamePass: { enabled: true, amount: 599, currency: 'cad' } }, apGameLimit: 5, reviewMinutes: 20,
      points: { win: 2, otl: 1, sol: 1, tie: 1 },
    });
    expect(l.logoKey).toMatch(new RegExp(`^leagues/${leagueId}/logos/[0-9a-f]{20}\\.png$`));
    expect(fs.existsSync(media(l.logoKey!))).toBe(true);
  });

  it('merges people by email and carries their V1 passwords', async () => {
    const users = await db.select().from(S.users);
    const by = new Map(users.map(u => [u.email, u]));
    const admin = by.get('admin@fvhl.test')!;
    expect(admin.name).toBe('Office Admin');
    expect(await verifyPassword(PASSWORDS.admin, admin.passwordHash)).toBe(true);
    expect(admin.emailVerifiedAt?.toISOString()).toBe('2025-08-01T10:00:00.000Z');
    expect(admin.lastLoginAt?.getTime()).toBe(T0);
    expect(admin.alertPrefs).toEqual({ goals: true, dailyReport: false });
    const manager = by.get('manager@fvhl.test')!;
    expect(await verifyPassword(PASSWORDS.manager, manager.passwordHash)).toBe(true);
    expect(manager).toMatchObject({ totpSecret: 'JBSWY3DPEHPK3PXP', totpLastStep: 123, totpBackupCodes: null });
    // an unreadable hash: the person resets their password
    expect(by.get('scorer@fvhl.test')!.passwordHash).toBeNull();
    // the existing account keeps its own password and name
    const fan = by.get('fan@fvhl.test')!;
    expect(fan.name).toBe('Existing Fan');
    expect(await verifyPassword('v2-fan-password', fan.passwordHash)).toBe(true);
    // two V1 accounts with one email (by case) are one person
    expect(users.filter(u => u.email === 'admin@fvhl.test')).toHaveLength(1);
    expect(by.get('boss@fvhl.test')!.passwordHash).toBeNull();
    const codes = report.warnings.map(w => w.code);
    expect(codes).toEqual(expect.arrayContaining(['user-reset', 'user-duplicate', 'user-backup-codes', 'owner-new']));
  });

  it("gives V1's staff their roles in the league", async () => {
    const rows = await pool.query(`select u.email, m.role, t.slug from league_members m join users u on u.id = m.user_id
      left join teams t on t.id = m.team_id where m.league_id = $1 order by u.email, m.role, t.slug`, [leagueId]);
    expect(rows.rows).toEqual([
      { email: 'admin@fvhl.test', role: 'admin', slug: null },
      { email: 'admin@fvhl.test', role: 'team', slug: 'south-wolves' },
      { email: 'boss@fvhl.test', role: 'admin', slug: null },
      { email: 'manager@fvhl.test', role: 'team', slug: 'north-bears' },
      { email: 'scorer@fvhl.test', role: 'scorekeeper', slug: null },
    ]);
  });

  it('keeps seasons, divisions, teams, venues and rosters', async () => {
    const seasons = await db.select().from(S.seasons).where(eq(S.seasons.leagueId, leagueId)).orderBy(S.seasons.startDate);
    expect(seasons.map(s => [s.name, s.startDate, s.endDate, s.isCurrent])).toEqual([
      ['2025-26', '2025-09-01', '2026-04-30', false], ['2026-27', '2026-09-01', '2027-04-30', true],
    ]);
    expect(seasons[0].playoffFormat).toEqual({ qualify: 'league', total: 2, rounds: [{ name: 'Final', bestOf: 3 }] });
    // the current season takes the format the league had set up for the next playoffs
    expect(seasons[1].playoffFormat).toEqual({ qualify: 'division', perGroup: 2, bracket: 'league', rounds: [{ name: 'Semis', bestOf: 3 }, { name: 'Final', bestOf: 5 }] });

    const teams = await db.select().from(S.teams).where(eq(S.teams.leagueId, leagueId)).orderBy(S.teams.slug);
    expect(teams.map(t => t.slug)).toEqual(['east-hawks', 'north-bears', 'south-wolves']);
    const bears = teams[1];
    expect(bears).toMatchObject({ abbr: 'NBR', primaryColor: '#000000', website: 'https://www.bears.test/', social: { x: 'https://x.com/bears' }, active: true });
    expect(teams[0].active).toBe(false);
    expect(fs.existsSync(media(bears.logoKey!))).toBe(true);
    // "Bear Den" and "bear  den" are one rink
    expect(await count('venues', `where league_id = ${leagueId}`)).toBe(2);
    expect(teams[0].homeVenueId).toBe(bears.homeVenueId);

    const st = await pool.query(`select s.name, t.slug, d.name division from season_teams x join seasons s on s.id = x.season_id
      join teams t on t.id = x.team_id left join divisions d on d.id = x.division_id where x.league_id = $1 order by s.name, t.slug`, [leagueId]);
    expect(st.rows).toEqual([
      { name: '2025-26', slug: 'north-bears', division: 'North' }, { name: '2025-26', slug: 'south-wolves', division: 'South' },
      { name: '2026-27', slug: 'north-bears', division: 'North' }, { name: '2026-27', slug: 'south-wolves', division: 'South' },
    ]);

    const roster = await pool.query(`select p.last_name, r.number, r.status, r.letter from roster_entries r join players p on p.id = r.player_id
      join seasons s on s.id = r.season_id where r.league_id = $1 and s.is_current order by p.last_name`, [leagueId]);
    expect(roster.rows.find(r => r.last_name === 'Goalie')).toEqual({ last_name: 'Goalie', number: '31', status: 'ap', letter: null });
    expect(roster.rows.find(r => r.last_name === 'Able')).toMatchObject({ number: '9', letter: 'C' });
    const players = await db.select().from(S.players).where(eq(S.players.leagueId, leagueId));
    expect(players).toHaveLength(7);
    const alex = players.find(p => p.lastName === 'Able')!;
    expect(alex).toMatchObject({ birthdate: '2007-03-04', searchName: 'alex able', shoots: 'L' });
    expect(alex.photoKey).toMatch(/\/players\/[0-9a-f]{20}\.jpg$/);
    expect(players.find(p => p.lastName === 'Guard')!.birthdate).toBeNull(); // 2008-02-30
    expect(report.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['player-birthdate', 'player-no-roster']));
  });

  it('converts game times with the league time zone, and keeps clocks, venues and crews', async () => {
    const games = await pool.query(`select g.*, v.name venue from games g left join venues v on v.id = g.venue_id where g.league_id = $1 order by g.date`, [leagueId]);
    const by = new Map(games.rows.map(g => [`${g.date}`, g]));
    const g101 = by.get('2026-10-03')!;
    expect(g101.starts_at.toISOString()).toBe('2026-10-04T02:00:00.000Z'); // 19:00 PDT
    expect(wall(g101.starts_at)).toBe('2026-10-03 19:00');
    expect(g101.venue).toBe('Bear Den'); // no venue in V1: the home team's rink
    expect(g101.notes).toBeNull(); // its crew is in game_officials
    expect(g101).toMatchObject({ status: 'final', home_score: 3, away_score: 1, final_type: 'REG', version: 1 });
    expect(by.get('2026-10-10')!.venue).toBe('Wolf Arena');
    expect(by.get('2026-10-10')!.notes).toBeNull();
    expect(by.get('2026-10-10')!.officials).toBe('Sam Stripes'); // no crew assigned: the names as typed
    expect(by.get('2026-10-17')).toMatchObject({ venue: null, venue_name: 'Neutral Site Rink', final_type: 'SO' });
    const tba = by.get('2026-11-01')!;
    expect(tba.time).toBeNull();
    expect(tba.starts_at.toISOString()).toBe('2026-11-01T07:00:00.000Z'); // local midnight
    const live = by.get('2026-12-12')!;
    expect(live).toMatchObject({ status: 'live', period: 2, clock_remaining_ms: 754_000, clock_running: true, free_video: true });
    expect(live.clock_started_at.getTime()).toBe(T0);
    expect(wall(live.starts_at)).toBe('2026-12-12 19:00');
    const playoff = by.get('2026-04-10')!;
    expect(playoff.game_type).toBe('playoff');
    expect(playoff.series_id).not.toBeNull();

    expect(await count('game_events', `where league_id = ${leagueId}`)).toBe(14);
    expect(await count('goal_on_ice g join game_events e on e.id = g.event_id', `where e.league_id = ${leagueId}`)).toBe(6);
    const lu = await pool.query(`select p.last_name, l.number, l.starter from game_lineups l join players p on p.id = l.player_id
      join games g on g.id = l.game_id where g.league_id = $1 order by p.last_name`, [leagueId]);
    expect(lu.rows.filter(r => r.starter).map(r => r.last_name)).toEqual(['Goalie', 'Guard']);
    expect(lu.rows.find(r => r.last_name === 'Goalie')!.number).toBe('31');
    const crew = await pool.query(`select o.first_name, x.role from game_officials x join officials o on o.id = x.official_id where o.league_id = $1`, [leagueId]);
    expect(crew.rows).toEqual([{ first_name: 'Rita', role: 'referee' }]);
    expect(await count('game_signoffs s join games g on g.id = s.game_id', `where g.league_id = ${leagueId}`)).toBe(2);
    const [cam] = await db.select().from(S.cameras).where(eq(S.cameras.leagueId, leagueId));
    expect(cam).toMatchObject({ provider: 'demo', inputId: 'demo-1', venueId: g101.venue_id });
    expect(await count('videos', `where league_id = ${leagueId} and game_id = ${g101.id}`)).toBe(1);
  });

  it('computes the same standings and scoring as V1', async () => {
    clearAllCaches();
    const league = (await getLeagueBySlug('fvhl'))!;
    const [cur] = await db.select().from(S.seasons).where(and(eq(S.seasons.leagueId, leagueId), eq(S.seasons.isCurrent, true)));
    const st = await standingsFor(league, cur.id);
    const rec = Object.fromEntries(st.rows.map(r => [r.team.slug, [r.gp, r.w, r.l, r.otl + r.sol, r.pts]]));
    expect(rec).toEqual({ 'north-bears': [3, 2, 0, 1, 5], 'south-wolves': [3, 1, 1, 1, 3] });
    const sk = await skaterStatsFor(league, cur.id);
    const alex = sk.find(s => s.player.lastName === 'Able')!;
    expect([alex.gp, alex.g, alex.a, alex.pts]).toEqual([2, 4, 1, 5]);
    const [g101] = await db.select().from(S.games).where(and(eq(S.games.leagueId, leagueId), eq(S.games.date, '2026-10-03')));
    const d = await gameDetail(league, g101.id);
    expect(d?.goals).toHaveLength(4);
  });

  it('keeps news, recaps and images', async () => {
    const news = await db.select().from(S.news).where(eq(S.news.leagueId, leagueId)).orderBy(S.news.slug);
    const by = new Map(news.map(n => [n.slug, n]));
    const opens = by.get('season-opens')!;
    expect(opens).toMatchObject({ status: 'published', featured: true, kind: 'story', author: 'Office' });
    expect(opens.publishedAt?.toISOString()).toBe('2026-09-01T15:00:00.000Z'); // 08:00 PDT
    expect(opens.imageKey).toMatch(new RegExp(`^leagues/${leagueId}/news/[0-9a-f]{20}\\.png$`));
    expect(opens.body).toBe(`Look: ![opening night](/media/${opens.imageKey})\n\n<img src="/media/${opens.imageKey}">`);
    const recap = by.get('bears-beat-wolves')!;
    const [g101] = await db.select().from(S.games).where(and(eq(S.games.leagueId, leagueId), eq(S.games.date, '2026-10-03')));
    expect(recap).toMatchObject({ kind: 'recap', gameId: g101.id, imageKey: null });
    expect(by.get('coming-soon')!.status).toBe('draft');
    expect(by.get('lost-picture')!.imageKey).toBeNull();
    const [r] = await db.select().from(S.recaps).where(eq(S.recaps.gameId, g101.id));
    expect(r).toMatchObject({ newsId: recap.id, hash: 'abc123', facts: 'f00d', writer: 'template' });
    const sponsors = await db.select().from(S.sponsors).where(eq(S.sponsors.leagueId, leagueId)).orderBy(S.sponsors.sortOrder);
    expect(sponsors[0]).toMatchObject({ name: 'Big Sponsor', url: 'https://www.bigsponsor.test/', tier: 'Gold' });
    expect(sponsors[0].logoKey).toMatch(/\/sponsors\/[0-9a-f]{20}\.svg$/);
    expect(sponsors[1].logoKey).toBeNull(); // a text file
    expect(report.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['image-v1-page', 'image-missing', 'image-not-image']));
  });

  it('keeps lists, the draft, trades, waivers, discipline and awards, with their links', async () => {
    const [pick] = await pool.query(`select p.*, e.first_name entry_first from draft_picks p join drafts d on d.id = p.draft_id
      left join list_entries e on e.id = p.entry_id where d.league_id = $1`, [leagueId]).then(r => r.rows);
    expect(pick).toMatchObject({ player_name: 'Pat Prospect', entry_first: 'Pat', overall: 1 });
    expect(pick.made_at.toISOString()).toBe('2026-06-07T01:05:00.000Z');
    const [draft] = await db.select().from(S.drafts).where(eq(S.drafts.leagueId, leagueId));
    expect(draft.draftAt?.toISOString()).toBe('2026-06-07T01:00:00.000Z'); // 18:00 PDT
    const items = await pool.query(`select i.kind, i.pick_id is not null has_pick, i.player_id is not null has_player from trade_items i
      join trades t on t.id = i.trade_id where t.league_id = $1 order by i.id`, [leagueId]);
    expect(items.rows).toEqual([{ kind: 'player', has_pick: false, has_player: true }, { kind: 'pick', has_pick: true, has_player: false }]);
    const [w] = await db.select().from(S.waivers).where(eq(S.waivers.leagueId, leagueId));
    const [c] = await db.select().from(S.waiverClaims).where(eq(S.waiverClaims.waiverId, w.id));
    expect(w.claimId).toBe(c.id);
    expect(w.placedAt.getTime()).toBe(T0);
    const [s] = await db.select().from(S.suspensions).where(eq(S.suspensions.leagueId, leagueId));
    const [ir] = await db.select().from(S.incidentReports).where(eq(S.incidentReports.leagueId, leagueId));
    expect(ir.suspensionId).toBe(s.id);
    expect(s.eventId).toBe(ir.eventId);
    expect(await count('penalty_reviews', `where event_id = ${s.eventId}`)).toBe(1);
    expect(await count('suspension_moves', `where suspension_id = ${s.id}`)).toBe(1);
    expect(await count('awards', `where league_id = ${leagueId}`)).toBe(1);
    expect(await count('home_dates', `where league_id = ${leagueId}`)).toBe(1);
    expect(await count('roster_moves', `where league_id = ${leagueId}`)).toBe(1);
    const types = await pool.query(`select t.name, c.name class, t.review, t.active from penalty_types t left join penalty_classes c on c.id = t.class_id
      where t.league_id = $1 order by t.name`, [leagueId]);
    expect(types.rows).toEqual([{ name: 'Spearing', class: 'Major', review: true, active: false }, { name: 'Tripping', class: 'Minor', review: false, active: true }]);
    expect(await count('team_follows', `where league_id = ${leagueId}`)).toBe(1);
  });

  it("turns V1's passes into the league's package, purchases and payments", async () => {
    const [pkg] = await db.select().from(S.packages).where(eq(S.packages.ownerLeagueId, leagueId));
    expect(pkg).toMatchObject({ slug: 'fvhl-pass', status: 'active', scope: 'selected', features: ['live', 'replays'] });
    const prices = await db.select().from(S.packagePrices).where(eq(S.packagePrices.packageId, pkg.id)).orderBy(S.packagePrices.sortOrder);
    expect(prices.map(p => [p.label, p.kind, p.amount, p.accessUntil])).toEqual([['Monthly', 'recurring', 1299, null], ['Season pass', 'one_time', 6999, '2027-05-01']]);
    const purchases = await db.select().from(S.purchases).where(eq(S.purchases.leagueId, leagueId)).orderBy(S.purchases.id);
    expect(purchases.map(p => [p.kind, p.status, p.source, p.amount])).toEqual([
      ['game_pass', 'active', 'stripe', 599], ['subscription', 'active', 'stripe', 1299], ['one_time', 'active', 'stripe', 6999],
      ['comp', 'active', 'comp', 0], ['game_pass', 'refunded', 'stripe', 599],
    ]);
    const [game, month, season, comp] = purchases;
    expect(game.gameId).not.toBeNull();
    expect(game).toMatchObject({ email: 'fan@fvhl.test', stripeCheckoutId: 'cs_1', stripePaymentIntentId: 'pi_1', packageId: null });
    expect(month).toMatchObject({ packageId: pkg.id, priceId: prices[0].id, stripeSubscriptionId: 'sub_2', accessUntil: null, cancelAtPeriodEnd: false });
    expect(month.currentPeriodEnd?.getTime()).toBe(T0 + 30 * 86_400_000);
    expect(season).toMatchObject({ packageId: pkg.id, priceId: prices[1].id, email: 'manager@fvhl.test' });
    expect(season.accessUntil?.toISOString()).toBe('2027-05-01T07:00:00.000Z'); // the day after the season, at midnight in Vancouver
    expect(comp).toMatchObject({ packageId: pkg.id, note: 'V1 pass 4: thanks' });
    expect(comp.accessUntil?.getTime()).toBe(T0 + 31 * 86_400_000);
    const payments = await db.select().from(S.payments).where(eq(S.payments.leagueId, leagueId)).orderBy(S.payments.id);
    expect(payments.map(p => [p.kind, p.amount, p.stripeRef])).toEqual([['charge', 599, 'pi_1'], ['charge', 1299, 'pi_2'], ['charge', 6999, 'pi_3']]);
    expect(report.warnings.map(w => w.code)).toContain('pass-renewing');
  });

  it("keeps the league's domains and V1's change history", async () => {
    const domains = await db.select().from(S.leagueDomains).where(eq(S.leagueDomains.leagueId, leagueId));
    const by = new Map(domains.map(d => [d.domain, d]));
    expect(by.get('fvhl.test')).toMatchObject({ isPrimary: true, teamId: null });
    const [bears] = await db.select().from(S.teams).where(and(eq(S.teams.leagueId, leagueId), eq(S.teams.slug, 'north-bears')));
    expect(by.get('bearshockey.test')?.teamId).toBe(bears.id);
    expect(by.get('north-bears.fvhl.test')?.teamId).toBe(bears.id);
    expect(by.get('nbr.fvhl.test')?.teamId).toBe(bears.id);
    expect(by.get('bears.fvhl.test')?.teamId).toBe(bears.id);

    const [a] = await db.select().from(S.auditLog).where(eq(S.auditLog.leagueId, leagueId));
    const [g101] = await db.select().from(S.games).where(and(eq(S.games.leagueId, leagueId), eq(S.games.date, '2026-10-03')));
    expect(a).toMatchObject({ tableName: 'games', op: 'update', rowId: String(g101.id), gameId: g101.id, txId: -7, actorName: 'Office Admin', via: 'V1 POST /admin/games/101' });
    expect(a.newData).toEqual({ home_score: 3, home_team_id: bears.id });
    // the import itself wrote nothing else to the history
    expect(await count('audit_log')).toBe(1);
    expect(report.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['skip-sessions', 'skip-push_subs']));
  });

  it('refuses a slug that is taken, unless asked to replace it', async () => {
    await expect(importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl' })).rejects.toBeInstanceOf(ImportError);
    await expect(importV1({ dbPath: fx.dbPath, slug: 'admin' })).rejects.toThrow(/platform page/);
    const before = { users: await count('users'), games: await count('games'), purchases: await count('purchases'), payments: await count('payments') };
    const r = await importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl', replace: true, ownerEmail: 'boss@fvhl.test' });
    expect(r.replaced).toBe(true);
    expect(r.leagueId).toBe(leagueId);
    expect({ users: await count('users'), games: await count('games'), purchases: await count('purchases'), payments: await count('payments') }).toEqual(before);
    expect(await count('audit_log')).toBe(1);
    expect(await count('packages')).toBe(1);
  });

  it('will not replace a league that has sold something on V2', async () => {
    const [sale] = await db.insert(S.purchases).values({ email: 'new@fan.test', kind: 'one_time', status: 'active', source: 'stripe', leagueId, label: 'Bought on V2' }).returning();
    await expect(importV1({ dbPath: fx.dbPath, slug: 'fvhl', replace: true })).rejects.toThrow(/purchase/);
    await db.delete(S.purchases).where(eq(S.purchases.id, sale.id));
  });

  it('leaves the database untouched when an import fails part way', async () => {
    const before = { leagues: await count('leagues'), users: await count('users'), games: await count('games'), members: await count('league_members') };
    // a failure late in the import, after nearly everything was written
    const failing = new ImportReport(line => {
      if (line.trimStart().startsWith('league_members')) throw new Error('the connection dropped');
    });
    await expect(importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl-two' }, failing)).rejects.toThrow('the connection dropped');
    expect(failing.written('games')).toBe(6);
    expect({ leagues: await count('leagues'), users: await count('users'), games: await count('games'), members: await count('league_members') }).toEqual(before);
    // a bad request is refused before anything is read
    await expect(importV1({ dbPath: fx.dbPath, slug: 'fvhl-two', ownerEmail: 'not an email' })).rejects.toBeInstanceOf(ImportError);
  });

  it('imports a second copy next to the first (cameras and videos stay unique)', async () => {
    const r = await importV1({ dbPath: fx.dbPath, slug: 'fvhl-copy', hidden: true });
    const [l] = await db.select().from(S.leagues).where(eq(S.leagues.id, r.leagueId));
    expect(l).toMatchObject({ status: 'hidden', listed: false });
    const [cam] = await db.select().from(S.cameras).where(eq(S.cameras.leagueId, r.leagueId));
    expect(cam.inputId).toBe('fvhl-copy-demo-1');
    expect(await count('videos', `where league_id = ${r.leagueId}`)).toBe(1);
    // the domains belong to the first import
    expect(await count('league_domains', `where league_id = ${r.leagueId}`)).toBe(0);
    expect(r.report.warnings.map(w => w.code)).toContain('domain-taken');
    // without an uploads folder the images are reported, not fatal
    expect(r.report.warnings.map(w => w.code)).toContain('image-missing');
    expect(await count('users', `where email = 'admin@fvhl.test'`)).toBe(1);
  });

  it('imports an early V1 database (no newer tables or columns)', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = path.join(fx.dir, 'early.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE seasons (id INTEGER PRIMARY KEY, name TEXT NOT NULL, start_date TEXT, end_date TEXT, is_current INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, city TEXT NOT NULL, name TEXT NOT NULL, abbr TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE players (id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL, position TEXT NOT NULL DEFAULT 'F');
      CREATE TABLE roster (id INTEGER PRIMARY KEY, season_id INTEGER, team_id INTEGER, player_id INTEGER, number TEXT, status TEXT DEFAULT 'active');
      CREATE TABLE games (id INTEGER PRIMARY KEY, season_id INTEGER, date TEXT, time TEXT, home_team_id INTEGER, away_team_id INTEGER, status TEXT, home_score INTEGER, away_score INTEGER, final_type TEXT);
      CREATE TABLE game_events (id INTEGER PRIMARY KEY, game_id INTEGER, type TEXT, team_id INTEGER, period INTEGER, elapsed INTEGER, player_id INTEGER, pim INTEGER, infraction TEXT);
      INSERT INTO settings VALUES ('league_name', 'Early League');
      INSERT INTO seasons VALUES (1, '2019-20', NULL, NULL, 1);
      INSERT INTO teams VALUES (1, 'a', 'A', 'Aces', 'ACE', 1), (2, 'b', 'B', 'Bees', 'BEE', 1);
      INSERT INTO players VALUES (1, 'Al', 'Ace', 'F');
      INSERT INTO roster VALUES (1, 1, 1, 1, '7', 'active');
      INSERT INTO games VALUES (1, 1, '2019-10-01', '19:00', 1, 2, 'final', 1, 0, 'REG');
      INSERT INTO game_events VALUES (1, 1, 'goal', 1, 1, 100, 1, NULL, NULL), (2, 1, 'penalty', 2, 2, 50, NULL, 2, 'Hooking');
    `);
    old.close();
    const r = await importV1({ dbPath: file, slug: 'early' });
    expect(r.report.written('games')).toBe(1);
    expect(r.report.written('game_events')).toBe(2);
    expect(await count('penalty_classes', `where league_id = ${r.leagueId}`)).toBe(6); // V2's usual ones
    const [l] = await db.select().from(S.leagues).where(eq(S.leagues.id, r.leagueId));
    expect(l).toMatchObject({ name: 'Early League', abbreviation: 'EL' });
    expect(l.settings).toMatchObject({ video: { access: 'free' } });
  });

  it('says clearly when the file is not a V1 database', async () => {
    const file = path.join(fx.dir, 'not-a-db.db');
    fs.writeFileSync(file, 'hello');
    await expect(importV1({ dbPath: file, slug: 'nope' })).rejects.toThrow(/not a SQLite database/);
    await expect(importV1({ dbPath: path.join(fx.dir, 'missing.db'), slug: 'nope' })).rejects.toThrow(/No file/);
    expect(await count(`leagues where slug = 'nope'`)).toBe(0);
  });
});
