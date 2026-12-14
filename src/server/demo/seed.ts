// Demo data: three fictional leagues with a season under way (results, a live game, upcoming
// games), news, cameras and replays, packages for sale, and accounts for each role. Loaded on
// first start with DEMO_DATA=true, or by `npm run db:seed`. Dates follow today's date, so the
// season is always in progress. Every name here is made up.
//
// seedShowcase loads one of these leagues on its own for a live site (DEMO_LEAGUE, or
// `npm run db:demo-league`): no accounts, nothing for sale, free video.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import {
  cameras, divisions, gameEvents, gameLineups, gamePlayerStats, games, gameShots, goalOnIce, leagueBilling, leagueMembers, leagues, news, packageLeagues, packagePrices,
  packages, payments, penaltyClasses, penaltyLinks, penaltyTypes, players, promoCodes, purchases, rookieSeasons, rosterEntries, seasons, seasonTeams, sponsors,
  teamFollows, teams, users, venues, videos,
} from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { hashPassword } from '@/lib/auth/password';
import { invalidateLeague } from '@/lib/cache';
import { addDays, localParts, todayIn, zonedToUtc } from '@/lib/dates';
import { demoCounts } from '@/lib/hockey/demo-counts';
import { createDefaultPenalties, DEFAULT_TYPES } from '@/lib/hockey/penalties';
import { playerSearchName } from '@/lib/text';
import { writeRecap } from '@/lib/scoring/recap';
import type { DemoContext } from './context';
import { seedDemoFans } from './fans';
import { seedDemoLineups, seedDemoShots } from './game-day';
import { seedDemoOfficiating } from './officials';
import { seedDemoRegistration } from './registration';
import { seedDemoRules } from './rules';
import { seedDemoSite } from './site';
import { seedDemoStars, upgradeDemoStars } from './stars';
import { seedDemoSpiideo } from './spiideo';
import * as accountsDemo from './modules/accounts';
import * as billingDemo from './modules/billing';
import * as commerceDemo from './modules/commerce';
import * as officeDemo from './modules/office';
import * as peopleDemo from './modules/people';
import * as scoringDemo from './modules/scoring';
import * as siteDemo from './modules/site';
import * as videoDemo from './modules/video';

export const DEMO_PASSWORD = 'sportnex-demo';

// a small seeded random number generator, so every demo looks the same
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = rng(20261213);
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)];
const chance = (p: number) => rand() < p;
function poisson(lambda: number) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > L);
  return k - 1;
}
function weighted<T>(items: T[], weight: (x: T) => number): T {
  const total = items.reduce((s, x) => s + weight(x), 0);
  let r = rand() * total;
  for (const x of items) {
    r -= weight(x);
    if (r <= 0) return x;
  }
  return items[items.length - 1];
}

const MEN = ['Liam', 'Noah', 'Owen', 'Ethan', 'Lucas', 'Mason', 'Logan', 'Carter', 'Hunter', 'Nolan', 'Brody', 'Cole', 'Tyler', 'Jacob', 'Dylan',
  'Ryan', 'Connor', 'Evan', 'Jack', 'Wyatt', 'Gavin', 'Blake', 'Reid', 'Quinn', 'Mathis', 'Felix', 'Emile', 'Theo', 'Jonah', 'Caleb', 'Declan',
  'Aiden', 'Parker', 'Easton', 'Keegan', 'Rhys', 'Cohen', 'Beckett', 'Landon', 'Zach', 'Samuel', 'Xavier', 'Isaac', 'Henri', 'Malik', 'Arjun'];
const WOMEN = ['Emma', 'Olivia', 'Ava', 'Chloe', 'Maya', 'Sophie', 'Lily', 'Hannah', 'Abby', 'Kate', 'Jordan', 'Brooke', 'Paige', 'Sarah', 'Megan',
  'Alexa', 'Claire', 'Jenna', 'Taylor', 'Rachel', 'Elise', 'Nora', 'Leah', 'Grace', 'Amelie', 'Zoe', 'Rosalie', 'Kiana', 'Priya', 'Mackenzie',
  'Avery', 'Harper', 'Sydney', 'Riley', 'Danielle', 'Camille', 'Jade', 'Isla', 'Tessa', 'Lauren'];
const LAST = ['Anderson', 'Beaulieu', 'Campbell', 'Desjardins', 'Elliott', 'Fraser', 'Gagnon', 'Harper', 'Iverson', 'Jansen', 'Kowalski', 'Lindqvist',
  'MacLeod', 'Novak', 'Olsen', 'Pelletier', 'Quinlan', 'Robichaud', 'Sorensen', 'Tremblay', 'Ungar', 'Vachon', 'Whitfield', 'Yarrow', 'Zimmer',
  'Boucher', 'Chen', 'Dubois', 'Fortier', 'Grayson', 'Halvorsen', 'Kaur', 'Lemieux', 'Mercer', 'Nakamura', 'Ouellet', 'Paquette', 'Reinholt',
  'Sato', 'Thibault', 'Vance', 'Walsh', 'Bergeron', 'Carrier', 'Doyle', 'Eriksen', 'Ferland', 'Gallant', 'Huang', 'Lachance', 'Morrow', 'Patel',
  'Roussel', 'Strand', 'Tanaka', 'Voss', 'Whelan', 'Abernathy', 'Bjornson', 'Castonguay'];
const TOWNS = ['Cedarbrook', 'Maple Hollow', 'Ironwood', 'Lakeport', 'Pine Ridge', 'Stoneham', 'Fairhaven', 'Granite Falls', 'Silver Lake',
  'Northbay Flats', 'Elk Crossing', 'Harbour Point'];

interface LeagueDef {
  slug: string;
  name: string;
  shortName: string;
  abbreviation: string;
  level: string;
  region: string;
  timezone: string;
  primary: string;
  secondary: string;
  tagline: string;
  women?: boolean;
  divisions: { name: string; teams: [string, string, string, string, string][] }[]; // city, name, abbr, primary, secondary
  cycles: number;
  spacing: number;
  settings: LeagueSettings;
}


/** The player stats the showcase league keeps beyond the standard ones (Office → Rules → Player stats). */
const SHOWCASE_STATS: NonNullable<LeagueSettings['playerStats']> = { skater: { hits: true, blk: true, foPct: true }, goalie: { gs: true } };
const LEAGUES: LeagueDef[] = [
  {
    slug: 'gljhl', name: 'Great Lakes Junior Hockey League', shortName: 'Great Lakes JHL', abbreviation: 'GLJHL', level: 'Junior A', region: 'Ontario',
    timezone: 'America/Toronto', primary: '#0b2346', secondary: '#c8102e', tagline: 'Junior A hockey on the north shore',
    divisions: [
      { name: 'East', teams: [
        ['Cedarbrook', 'Timberwolves', 'CED', '#14532d', '#facc15'], ['Lakeport', 'Mariners', 'LKP', '#1e3a8a', '#e2e8f0'],
        ['Stoneham', 'Granite', 'STO', '#334155', '#f97316'], ['Fairhaven', 'Flyers', 'FHV', '#9f1239', '#fde68a'],
      ] },
      { name: 'West', teams: [
        ['Ironwood', 'Miners', 'IRW', '#3f3f46', '#eab308'], ['Pine Ridge', 'Rangers', 'PNR', '#166534', '#bbf7d0'],
        ['Silver Lake', 'Storm', 'SLK', '#0e7490', '#cbd5e1'], ['Granite Falls', 'Grizzlies', 'GRF', '#7c2d12', '#fed7aa'],
      ] },
    ],
    cycles: 4, spacing: 5,
    settings: {
      periods: { count: 3, minutes: 20, otMinutes: 5, playoffOtMinutes: 20, shootout: true }, video: { access: 'package', gamePass: { enabled: true, amount: 799, currency: 'cad' } },
      // a junior league that keeps more: hits, blocked shots, faceoffs and goalies' starts
      playerStats: SHOWCASE_STATS,
    },
  },
  {
    slug: 'pswl', name: 'Prairie Senior Women’s League', shortName: 'Prairie Women’s', abbreviation: 'PSWL', level: 'Senior AAA', region: 'Manitoba',
    timezone: 'America/Winnipeg', primary: '#4c1d95', secondary: '#f59e0b', tagline: 'Elite women’s hockey across the prairies', women: true,
    divisions: [
      { name: 'League', teams: [
        ['Elk Crossing', 'Elks', 'ELK', '#78350f', '#fde68a'], ['Northbay Flats', 'Blizzard', 'NBF', '#1d4ed8', '#e0f2fe'],
        ['Harbour Point', 'Hawks', 'HPT', '#0f172a', '#f43f5e'], ['Maple Hollow', 'Monarchs', 'MPH', '#6b21a8', '#f5d0fe'],
        ['Cedarbrook', 'Comets', 'CBC', '#be123c', '#fecdd3'], ['Lakeport', 'Lynx', 'LPX', '#0f766e', '#ccfbf1'],
      ] },
    ],
    cycles: 5, spacing: 6,
    settings: {
      periods: { count: 3, minutes: 20, otMinutes: 5, playoffOtMinutes: 20, shootout: true }, video: { access: 'package', gamePass: { enabled: true, amount: 599, currency: 'cad' } },
      playerStats: { skater: { evg: true, foPct: true } },
    },
  },
  {
    slug: 'coastal-u15', name: 'Coastal U15 AAA League', shortName: 'Coastal U15', abbreviation: 'CU15', level: 'U15 AAA', region: 'British Columbia',
    timezone: 'America/Vancouver', primary: '#0f766e', secondary: '#f97316', tagline: 'The best U15 hockey on the coast',
    divisions: [
      { name: 'League', teams: [
        ['Harbour Point', 'Orcas', 'HPO', '#0f172a', '#38bdf8'], ['Silver Lake', 'Sockeyes', 'SLS', '#b91c1c', '#fecaca'],
        ['Pine Ridge', 'Cedars', 'PRC', '#15803d', '#d9f99d'], ['Granite Falls', 'Tide', 'GFT', '#1e40af', '#bfdbfe'],
        ['Ironwood', 'Islanders', 'IWI', '#c2410c', '#ffedd5'], ['Fairhaven', 'Falcons', 'FHF', '#57534e', '#fef3c7'],
      ] },
    ],
    cycles: 4, spacing: 7,
    settings: {
      periods: { count: 3, minutes: 15, otMinutes: 5, playoffOtMinutes: 10, shootout: true }, recaps: { mode: 'draft', writer: 'template' }, video: { access: 'package', gamePass: { enabled: true, amount: 499, currency: 'cad' } },
      // a minor league keeps less: no plus/minus, shooting percentage or time on ice
      playerStats: { skater: { pm: false, shPct: false, atoi: false } },
    },
  },
];

type PlayerRow = { id: number; teamId: number; position: string; number: string; first: string; last: string };

/** Round-robin pairings (circle method): rounds of [home, away]. */
function roundRobin(ids: number[]): [number, number][][] {
  const list = [...ids];
  if (list.length % 2) list.push(-1);
  const n = list.length;
  const rounds: [number, number][][] = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs: [number, number][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a !== -1 && b !== -1) pairs.push(r % 2 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    list.splice(1, 0, list.pop()!);
  }
  return rounds;
}

export async function seedDemo(): Promise<void> {
  rand = rng(20261213);
  const t0 = Date.now();
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const recapGames: number[] = [];
  const builtIds: number[] = [];
  await db.transaction(async tx => {
    // ---- people ----
    const mk = async (email: string, name: string, platformRole: string | null = null) => {
      const [u] = await tx.insert(users).values({ email, name, passwordHash, platformRole, emailVerifiedAt: new Date() })
        .onConflictDoNothing().returning({ id: users.id });
      if (u) return u.id;
      const [x] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
      return x.id;
    };
    const ownerId = await mk('owner@example.com', 'Morgan Ellis', 'owner');
    const leagueAdminId = await mk('commissioner@example.com', 'Dana Whitfield');
    const scorekeeperId = await mk('scorekeeper@example.com', 'Sam Okafor');
    const coachId = await mk('coach@example.com', 'Chris Lindqvist');
    const fanId = await mk('fan@example.com', 'Jamie Tremblay');
    const editorId = await mk('editor@example.com', 'Riley Chen');

    const leagueIds: number[] = [];
    let firstTeamOfFirstLeague = 0;
    const followTeams: { teamId: number; leagueId: number }[] = [];

    for (const [li, def] of LEAGUES.entries()) {
      const built = await buildLeague(tx, def, { sortOrder: li, liveAt: li < 2 ? '13:00' : null, editorId, social: true, freeVideo: false, splitRounds: false });
      leagueIds.push(built.leagueId);
      builtIds.push(built.leagueId);
      if (li === 0) firstTeamOfFirstLeague = built.teamIds[0];
      followTeams.push({ teamId: built.teamIds[1], leagueId: built.leagueId });
      if (built.lastFinal) recapGames.push(built.lastFinal);
    }

    // staff roles: the commissioner, an editor and a scorekeeper in the first league; a coach of its first team
    await tx.insert(leagueMembers).values([
      { leagueId: leagueIds[0], userId: leagueAdminId, role: 'admin', createdBy: ownerId },
      { leagueId: leagueIds[1], userId: leagueAdminId, role: 'admin', createdBy: ownerId },
      { leagueId: leagueIds[0], userId: scorekeeperId, role: 'scorekeeper', createdBy: leagueAdminId },
      { leagueId: leagueIds[0], userId: editorId, role: 'editor', createdBy: leagueAdminId },
      { leagueId: leagueIds[0], userId: coachId, role: 'team', teamId: firstTeamOfFirstLeague, createdBy: leagueAdminId },
    ]);
    await tx.insert(teamFollows).values(followTeams.map(f => ({ userId: fanId, ...f })));

    // ---- the store ----
    const until = `${Number(todayIn('America/Toronto').slice(0, 4)) + (Number(todayIn('America/Toronto').slice(5, 7)) >= 8 ? 1 : 0)}-04-30`;
    const [allAccess] = await tx.insert(packages).values({
      slug: 'all-access', name: 'All-Access Pass', tagline: 'Every game in every league, live and on demand.', status: 'active', scope: 'all',
      features: ['live', 'replays', 'premium_stats'], highlight: 'Best value', sortOrder: 0,
      description: 'Watch every game from every league on the platform, live and on demand, on any device. Includes leagues that join later.',
    }).returning();
    const [glPass] = await tx.insert(packages).values({
      slug: 'great-lakes-pass', name: 'Great Lakes League Pass', tagline: 'Every Great Lakes JHL game.', status: 'active', scope: 'selected',
      features: ['live', 'replays'], sortOrder: 1, description: 'All Great Lakes Junior Hockey League games, live and on demand.',
    }).returning();
    const [west] = await tx.insert(packages).values({
      slug: 'western-bundle', name: 'Western Bundle', tagline: 'Prairie Women’s and Coastal U15 together.', status: 'active', scope: 'selected',
      features: ['live', 'replays'], sortOrder: 2, description: 'Two leagues, one price: the Prairie Senior Women’s League and the Coastal U15 AAA League.',
    }).returning();
    const [parent] = await tx.insert(packages).values({
      slug: 'coastal-parent-pass', name: 'Coastal U15 Parent Pass', tagline: 'Four months of every Coastal U15 game.', status: 'active', scope: 'selected',
      ownerLeagueId: leagueIds[2], features: ['live', 'replays', 'downloads'], sortOrder: 3, description: 'Sold by the Coastal U15 AAA League for families: every game for 120 days, with downloads.',
    }).returning();
    await tx.insert(packageLeagues).values([
      { packageId: glPass.id, leagueId: leagueIds[0] },
      { packageId: west.id, leagueId: leagueIds[1] }, { packageId: west.id, leagueId: leagueIds[2] },
      { packageId: parent.id, leagueId: leagueIds[2] },
    ]);
    const [allMonthly] = await tx.insert(packagePrices).values({ packageId: allAccess.id, label: 'Monthly', kind: 'recurring', interval: 'month', amount: 1499, currency: 'cad', trialDays: 7, sortOrder: 0 }).returning();
    await tx.insert(packagePrices).values([
      { packageId: allAccess.id, label: 'Yearly', kind: 'recurring', interval: 'year', amount: 11999, currency: 'cad', sortOrder: 1 },
      { packageId: glPass.id, label: 'Monthly', kind: 'recurring', interval: 'month', amount: 999, currency: 'cad', sortOrder: 0 },
      { packageId: glPass.id, label: 'Season pass', kind: 'one_time', amount: 7999, currency: 'cad', accessUntil: until, sortOrder: 1 },
      { packageId: west.id, label: 'Monthly', kind: 'recurring', interval: 'month', amount: 1199, currency: 'cad', sortOrder: 0 },
      { packageId: parent.id, label: '120 days', kind: 'one_time', amount: 3999, currency: 'cad', accessDays: 120, sortOrder: 0 },
    ]);
    await tx.insert(promoCodes).values({ code: 'FACEOFF20', description: '20% off the first month', percentOff: 20, duration: 'once', packageIds: [], createdBy: ownerId });

    // the demo fan has an All-Access subscription
    const now = new Date();
    const [sub] = await tx.insert(purchases).values({
      userId: fanId, email: 'fan@example.com', kind: 'subscription', status: 'active', source: 'demo', packageId: allAccess.id, priceId: allMonthly.id,
      label: 'All-Access Pass · Monthly', amount: 1499, currency: 'cad', startsAt: new Date(now.getTime() - 20 * 86_400_000),
      currentPeriodEnd: new Date(now.getTime() + 10 * 86_400_000),
    }).returning();
    await tx.insert(payments).values({ purchaseId: sub.id, userId: fanId, packageId: allAccess.id, kind: 'charge', amount: 1499, currency: 'cad', description: 'All-Access Pass · Monthly', occurredAt: sub.startsAt });

    // ---- each module's own demo data ----
    const ctx: DemoContext = {
      tx, leagueIds, users: { ownerId, leagueAdminId, scorekeeperId, editorId, coachId, fanId }, random: () => rand(),
    };
    for (const m of [siteDemo, officeDemo, peopleDemo, scoringDemo, commerceDemo, videoDemo, accountsDemo, billingDemo]) await m.seed(ctx);
  });
  // each league's latest result gets its real recap, by the same writer the console uses
  for (const gameId of recapGames) {
    try {
      await writeRecap(gameId, { create: true });
    } catch (err) {
      console.warn(`[demo] no recap for game ${gameId}: ${(err as Error).message}`);
    }
  }
  // players of the week and month, from the games just played
  for (const id of builtIds) await seedDemoStars(id);
  // what each feature added since keeps for itself: roster limits, officials' pay, lineups, sign-ups...
  for (const [i, id] of builtIds.entries()) {
    const added = await seedExtras(id, LEAGUES[i].slug, { money: true, registration: i === 0, log: '[demo]' });
    if (added.length) console.log(`[demo] ${LEAGUES[i].name}: ${added.join(', ')}`);
  }
  console.log(`[demo] demo leagues loaded in ${Date.now() - t0} ms (sign in as owner@example.com, commissioner@example.com, scorekeeper@example.com, coach@example.com or fan@example.com with the password "${DEMO_PASSWORD}")`);
}

/** The demo leagues a public demo can be (DEMO_LEAGUE, npm run db:demo-league). */
export const DEMO_LEAGUE_SLUGS = LEAGUES.map(l => l.slug);

/** how long a public demo's season is: about twelve weeks played, four months to come */
const SHOWCASE_DAYS = 210;
/** pg advisory lock key: one public demo loading at a time (instances starting together) */
const SHOWCASE_LOCK = 730_194_712;

/**
 * A public demo league, for a live site: one of the demo leagues with its season under way (results,
 * a live game, the schedule into the spring), video, news, sponsors and officials, but no accounts and
 * nothing for sale. Its video is free to watch, it is on a free (comp) plan, and the platform owner
 * runs it from the console like any league. Games come two days in three, and the demo simulator
 * plays each one live at its time. Loads nothing when a league already has the slug, so it can run at
 * every start.
 */
export async function seedShowcase(slug: string): Promise<{ loaded: boolean; leagueId: number }> {
  const base = LEAGUES.find(l => l.slug === slug);
  if (!base) throw new Error(`There is no demo league "${slug}". Choose one of: ${DEMO_LEAGUE_SLUGS.join(', ')}.`);
  const teamCount = base.divisions.reduce((n, d) => n + d.teams.length, 0);
  const spacing = 3;
  const def: LeagueDef = { ...base, spacing, cycles: Math.ceil(SHOWCASE_DAYS / spacing / (teamCount % 2 ? teamCount : teamCount - 1)) };
  rand = rng(20261213);
  const t0 = Date.now();
  const built = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SHOWCASE_LOCK})`);
    const [had] = await tx.select({ id: leagues.id }).from(leagues).where(eq(leagues.slug, slug)).limit(1);
    if (had) return { loaded: false, leagueId: had.id, lastFinal: undefined };
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(leagues);
    const b = await buildLeague(tx, def, {
      sortOrder: n, liveAt: liveStart(def.timezone), editorId: null, social: false, freeVideo: true, splitRounds: true,
    });
    const ctx = { tx, leagueIds: [b.leagueId], random: () => rand() };
    // settings.demo, so the simulator plays its games, and recaps published as games end
    await scoringDemo.seed(ctx);
    // its officials, with crews for the last two weeks and the next few days
    await officeDemo.seed(ctx);
    // a free plan: every feature, nothing to pay
    await tx.insert(leagueBilling).values({
      leagueId: b.leagueId, planId: null, status: 'active', source: 'comp', amount: 0, currency: 'cad', note: 'Demo league: free, to show the platform.',
    });
    return { loaded: true, ...b };
  });
  if (!built.loaded) {
    // loaded by an earlier version: its finished games get the player stats added since
    const n = await upgradeShowcase(built.leagueId, def);
    if (n) console.log(`[demo-league] ${def.name}: player stats filled in for ${n} games in ${Date.now() - t0} ms`);
    // and its rosters and penalties what came after them
    const t1 = Date.now();
    const roles = await upgradeShowcaseRoles(built.leagueId);
    if (roles) console.log(`[demo-league] ${def.name}: ${roles.rookies} rookies, ${roles.assistants} assistant captains and ${roles.fights} fight misconducts added in ${Date.now() - t1} ms`);
    const t2 = Date.now();
    const stars = await upgradeDemoStars(built.leagueId).catch(err => { console.warn(`[demo-league] no players of the week: ${(err as Error).message}`); return null; });
    if (stars) console.log(`[demo-league] ${def.name}: players of the week and month picked for ${stars} weeks and months in ${Date.now() - t2} ms`);
    const t3 = Date.now();
    const added = await seedExtras(built.leagueId, slug, { money: false, registration: true, log: '[demo-league]' });
    if (added.length) console.log(`[demo-league] ${def.name}: ${added.join(', ')} in ${Date.now() - t3} ms`);
    return { loaded: false, leagueId: built.leagueId };
  }
  if (built.lastFinal) {
    await writeRecap(built.lastFinal, { create: true })
      .catch(err => console.warn(`[demo-league] no recap for game ${built.lastFinal}: ${(err as Error).message}`));
  }
  await seedDemoStars(built.leagueId).catch(err => console.warn(`[demo-league] no players of the week: ${(err as Error).message}`));
  const added = await seedExtras(built.leagueId, slug, { money: false, registration: true, log: '[demo-league]' });
  console.log(`[demo-league] ${def.name} loaded at /${slug} in ${Date.now() - t0} ms${added.length ? ` (${added.join(', ')})` : ''}`);
  return { loaded: true, leagueId: built.leagueId };
}

/**
 * The demo data of the features added after a league is built, each safe to run again (a league
 * loaded by an earlier version gets what it lacks at the next start): roster limits and automatic
 * suspension rules (the junior league), officials' fees and pay, shot locations, a lineup sent by a
 * team, a camp with registrations, pages, staff bios and a photo album, fan voting, a Spiideo
 * camera, and the English and French switch. A step that fails is logged and the others still run.
 * `money: false` keeps pretend payments out (the public demo league sells nothing). Returns what was
 * added, in words.
 */
async function seedExtras(leagueId: number, slug: string, o: { money: boolean; registration: boolean; log: string }): Promise<string[]> {
  const added: string[] = [];
  const now = Date.now();
  const step = async <T>(what: string, run: () => Promise<T>, said: (r: T) => unknown) => {
    try {
      const words = said(await run());
      if (typeof words === 'string' && words) added.push(words);
    } catch (err) {
      console.warn(`${o.log} no ${what}: ${(err as Error).message}`);
    }
  };
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  if (slug === 'gljhl') {
    await step('roster limits', () => seedDemoRules(leagueId), r => (r.limits || r.rules) && `roster limits and ${n(r.rules, 'automatic suspension rule')}`);
  }
  await step('officials’ pay', () => seedDemoOfficiating(leagueId, now), r => (r.fees || r.paid) && `officials’ fees${r.paid ? ` and ${n(r.paid, 'crew assignment')} paid` : ''}`);
  await step('shot locations', () => seedDemoShots(leagueId), r => r > 0 && `shot locations in ${n(r, 'game')}`);
  await step('lineup', () => seedDemoLineups(leagueId, now), r => r != null && 'a lineup sent by a team');
  if (o.registration) {
    await step('registration', () => seedDemoRegistration(leagueId, now, { money: o.money }), r => r.created && `a camp with ${n(r.registrations, 'registration')}`);
  }
  await step('pages and photos', () => seedDemoSite(leagueId, now), r => (r.pages || r.photos || r.bios) && `${n(r.pages, 'page')}, ${n(r.bios, 'staff bio')} and ${n(r.photos, 'photo')}`);
  await step('fan voting', () => seedDemoFans(leagueId, now), r => (r.games || r.ballotId) && `fan votes in ${n(r.games, 'game')}${r.ballotId ? ' and an all-star ballot' : ''}`);
  await step('Spiideo camera', () => seedDemoSpiideo(leagueId), r => r != null && 'a Spiideo camera');
  await step('language switch', () => demoLanguages(leagueId), r => r && 'the English and French switch');
  return added;
}

/** A demo league's site offers English and French, for visitors to switch, unless it has chosen. */
async function demoLanguages(leagueId: number): Promise<boolean> {
  const languages: NonNullable<LeagueSettings['languages']> = { default: 'en', switcher: true };
  const done = await db.update(leagues)
    .set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || ${JSON.stringify({ languages })}::jsonb` })
    .where(and(eq(leagues.id, leagueId), sql`(${leagues.settings} ->> 'demo') = 'true'`, sql`${leagues.settings} -> 'languages' is null`))
    .returning({ id: leagues.id });
  if (done.length) invalidateLeague(leagueId);
  return done.length > 0;
}

/**
 * A showcase league loaded before its player stats grew gets them, once: for each finished game the
 * numbers typed in after it (shots and time on ice where missing, hits, blocked shots, faceoffs,
 * takeaways, giveaways) and who was on the ice for its goals, and the league keeps the showcase's
 * choice of stats unless it has made its own. Only ever a demo league (settings.demo). Returns how
 * many games got numbers.
 */
async function upgradeShowcase(leagueId: number, def: LeagueDef): Promise<number> {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SHOWCASE_LOCK})`);
    const [lg] = await tx.select({ settings: leagues.settings, demo: sql<boolean>`coalesce((${leagues.settings} ->> 'demo') = 'true', false)` })
      .from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    if (!lg?.demo) return 0;
    const [had] = await tx.select({ n: sql<number>`count(*)::int` }).from(gamePlayerStats)
      .innerJoin(games, eq(games.id, gamePlayerStats.gameId))
      .where(and(eq(games.leagueId, leagueId), sql`${gamePlayerStats.hits} is not null`));
    if (had.n > 0) return 0;
    if (!lg.settings?.playerStats && def.settings.playerStats) {
      await tx.update(leagues).set({ settings: { ...lg.settings, playerStats: def.settings.playerStats } }).where(eq(leagues.id, leagueId));
    }
    const finals = await tx.select({ id: games.id, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
      .from(games).where(and(eq(games.leagueId, leagueId), eq(games.status, 'final'))).orderBy(games.id);
    if (!finals.length) return 0;
    const ids = finals.map(g => g.id);
    const lineups = await tx.select({ gameId: gameLineups.gameId, teamId: gameLineups.teamId, playerId: gameLineups.playerId, position: players.position })
      .from(gameLineups).innerJoin(players, eq(players.id, gameLineups.playerId)).where(inArray(gameLineups.gameId, ids));
    const goals = await tx.select({
      id: gameEvents.id, gameId: gameEvents.gameId, teamId: gameEvents.teamId, playerId: gameEvents.playerId,
      assist1Id: gameEvents.assist1Id, assist2Id: gameEvents.assist2Id, strength: gameEvents.strength,
    }).from(gameEvents).where(and(inArray(gameEvents.gameId, ids), eq(gameEvents.type, 'goal'))).orderBy(gameEvents.period, gameEvents.elapsed, gameEvents.id);
    const shots = await tx.select({ gameId: gameShots.gameId, teamId: gameShots.teamId, n: sql<number>`sum(${gameShots.shots})::int` })
      .from(gameShots).where(inArray(gameShots.gameId, ids)).groupBy(gameShots.gameId, gameShots.teamId);
    const counted = new Set((await tx.selectDistinct({ eventId: goalOnIce.eventId }).from(goalOnIce)
      .innerJoin(gameEvents, eq(gameEvents.id, goalOnIce.eventId)).where(inArray(gameEvents.gameId, ids))).map(r => r.eventId));

    const statRows: (typeof gamePlayerStats.$inferInsert)[] = [];
    const onIceRows: (typeof goalOnIce.$inferInsert)[] = [];
    const gameSeconds = (def.settings.periods?.count ?? 3) * (def.settings.periods?.minutes ?? 20) * 60;
    for (const g of finals) {
      const sk = lineups.filter(l => l.gameId === g.id && l.position !== 'G');
      if (!sk.length) continue;
      const mine = goals.filter(x => x.gameId === g.id);
      const r = rng(g.id * 7919 + 13);
      // the players on the ice for each goal: those in on it, two defencemen, then the rest
      const onIce = (tid: number, must: (number | null)[], n: number) => {
        const out = new Set(must.filter((x): x is number => !!x));
        const team = sk.filter(l => l.teamId === tid);
        const d = team.filter(l => l.position === 'D');
        while (d.filter(l => out.has(l.playerId)).length < 2 && d.some(l => !out.has(l.playerId)) && out.size < n) {
          const left = d.filter(l => !out.has(l.playerId));
          out.add(left[Math.floor(r() * left.length)].playerId);
        }
        while (out.size < n && team.some(l => !out.has(l.playerId))) {
          const left = team.filter(l => !out.has(l.playerId));
          out.add(left[Math.floor(r() * left.length)].playerId);
        }
        return [...out];
      };
      for (const x of mine) {
        if (counted.has(x.id)) continue;
        const opp = x.teamId === g.homeTeamId ? g.awayTeamId : g.homeTeamId;
        for (const pid of onIce(x.teamId, [x.playerId, x.assist1Id, x.assist2Id], x.strength === 'SH' ? 4 : 5)) onIceRows.push({ eventId: x.id, teamId: x.teamId, playerId: pid });
        for (const pid of onIce(opp, [], x.strength === 'PP' ? 4 : 5)) onIceRows.push({ eventId: x.id, teamId: opp, playerId: pid });
      }
      const goalsBy = new Map<number, number>();
      for (const x of mine) if (x.playerId) goalsBy.set(x.playerId, (goalsBy.get(x.playerId) || 0) + 1);
      const shotsByTeam = new Map(shots.filter(x => x.gameId === g.id).map(x => [x.teamId, x.n]));
      const teamOf = new Map(sk.map(l => [l.playerId, l.teamId]));
      for (const [playerId, c] of demoCounts(sk, r, { gameSeconds, shotsByTeam, goalsBy })) {
        statRows.push({ gameId: g.id, playerId, teamId: teamOf.get(playerId)!, ...c });
      }
    }
    for (let i = 0; i < onIceRows.length; i += 2000) await tx.insert(goalOnIce).values(onIceRows.slice(i, i + 2000)).onConflictDoNothing();
    for (let i = 0; i < statRows.length; i += 1000) {
      // numbers already kept (the simulator keeps shots shot by shot) stay as they are
      await tx.insert(gamePlayerStats).values(statRows.slice(i, i + 1000)).onConflictDoUpdate({
        target: [gamePlayerStats.gameId, gamePlayerStats.playerId],
        set: {
          shots: sql`coalesce(${gamePlayerStats.shots}, excluded.shots)`, toiSeconds: sql`coalesce(${gamePlayerStats.toiSeconds}, excluded.toi_seconds)`,
          hits: sql`excluded.hits`, blocks: sql`excluded.blocks`, faceoffsWon: sql`excluded.faceoffs_won`, faceoffsLost: sql`excluded.faceoffs_lost`,
          takeaways: sql`excluded.takeaways`, giveaways: sql`excluded.giveaways`,
        },
      });
    }
    return new Set(statRows.map(x => x.gameId)).size;
  });
}

/**
 * A showcase league loaded before rookies and connected penalties gets them, once: its fighting
 * majors come with a game misconduct (10 minutes) as most leagues keep them, the fights already played
 * get theirs, and each team gets two assistant captains and its rookies. Only ever a demo league, and
 * only one that has none of these yet (so nothing the league changed since comes back). Returns what
 * it added, or null.
 */
async function upgradeShowcaseRoles(leagueId: number): Promise<{ rookies: number; assistants: number; fights: number } | null> {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SHOWCASE_LOCK})`);
    const [lg] = await tx.select({ demo: sql<boolean>`coalesce((${leagues.settings} ->> 'demo') = 'true', false)` })
      .from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    if (!lg?.demo) return null;
    const [used] = await tx.select({
      rookies: sql<boolean>`exists (select 1 from ${rookieSeasons} where ${rookieSeasons.leagueId} = ${leagueId})`,
      links: sql<boolean>`exists (select 1 from ${penaltyLinks} where ${penaltyLinks.leagueId} = ${leagueId})`,
      linked: sql<boolean>`exists (select 1 from ${gameEvents} where ${gameEvents.leagueId} = ${leagueId} and ${gameEvents.linkedToId} is not null)`,
    }).from(leagues).where(eq(leagues.id, leagueId));
    if (used.rookies || used.links || used.linked) return null;
    const [season] = await tx.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
    if (!season) return null;

    // fights: the link, then a game misconduct for each fighting major of a finished game
    let fights = 0;
    const link = await connectFights(tx, leagueId);
    if (link) {
      const majors = await tx.select({
        id: gameEvents.id, gameId: gameEvents.gameId, teamId: gameEvents.teamId, period: gameEvents.period, elapsed: gameEvents.elapsed,
        playerId: gameEvents.playerId, infraction: gameEvents.infraction,
      }).from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
        .where(and(
          eq(games.leagueId, leagueId), eq(games.status, 'final'), eq(gameEvents.type, 'penalty'), eq(gameEvents.penaltyClassId, link.majorId),
          sql`lower(${gameEvents.infraction}) = 'fighting'`,
        ));
      const rows = majors.map(m => ({
        leagueId, gameId: m.gameId, type: 'penalty', teamId: m.teamId, period: m.period, elapsed: m.elapsed, playerId: m.playerId,
        infraction: m.infraction, penaltyClassId: link.gm.id, pim: link.gm.minutes, linkedToId: m.id,
      }));
      for (let i = 0; i < rows.length; i += 1000) await tx.insert(gameEvents).values(rows.slice(i, i + 1000));
      fights = rows.length;
    }

    // captains and rookies
    const roster = await tx.select({
      id: rosterEntries.id, playerId: rosterEntries.playerId, teamId: rosterEntries.teamId, position: players.position,
      birthdate: players.birthdate, letter: rosterEntries.letter,
    }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, season.id), eq(rosterEntries.status, 'active')))
      .orderBy(rosterEntries.id);
    const roles = demoRoles(roster);
    let assistants = 0;
    for (const r of roster) {
      if (roles.letters.get(r.playerId) === 'A' && !r.letter) {
        await tx.update(rosterEntries).set({ letter: 'A' }).where(eq(rosterEntries.id, r.id));
        assistants++;
      }
    }
    if (roles.rookies.length) await tx.insert(rookieSeasons).values(roles.rookies.map(playerId => ({ leagueId, seasonId: season.id, playerId }))).onConflictDoNothing();
    return { rookies: roles.rookies.length, assistants, fights };
  });
}

/**
 * A demo league's fights: a fighting major comes with a game misconduct, counted as 10 minutes as
 * most leagues keep it. Returns the two lengths, or null when the league lacks them.
 */
async function connectFights(tx: Tx, leagueId: number): Promise<{ majorId: number; gm: { id: number; minutes: number } } | null> {
  const classes = await tx.select({ id: penaltyClasses.id, name: penaltyClasses.name, minutes: penaltyClasses.minutes })
    .from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId));
  const [fighting] = await tx.select({ id: penaltyTypes.id }).from(penaltyTypes)
    .where(and(eq(penaltyTypes.leagueId, leagueId), sql`lower(${penaltyTypes.name}) = 'fighting'`)).limit(1);
  const major = classes.find(c => c.name === 'Major');
  const gm = classes.find(c => c.name === 'Game misconduct');
  if (!major || !gm || !fighting) return null;
  if (gm.minutes !== 10) {
    await tx.update(penaltyClasses).set({ minutes: 10 }).where(eq(penaltyClasses.id, gm.id));
    gm.minutes = 10;
  }
  await tx.insert(penaltyLinks).values({ leagueId, typeId: fighting.id, classId: major.id, addClassId: gm.id, addTypeId: null });
  return { majorId: major.id, gm };
}

/**
 * Who wears a letter and who is a rookie on demo rosters (in roster order): a team's first skater is
 * its captain (unless it has one), its first defenceman and next forward its assistants (unless it has
 * some), and its four to six youngest players without a letter are rookies.
 */
export function demoRoles(roster: { playerId: number; teamId: number; position: string; birthdate: string | null; letter?: string | null }[]): { letters: Map<number, string>; rookies: number[] } {
  const letters = new Map<number, string>();
  const rookies: number[] = [];
  const byTeam = new Map<number, typeof roster>();
  for (const r of roster) byTeam.set(r.teamId, [...(byTeam.get(r.teamId) || []), r]);
  for (const [teamId, rs] of byTeam) {
    for (const r of rs) if (r.letter) letters.set(r.playerId, r.letter);
    const free = (r: (typeof rs)[number]) => r.position !== 'G' && !letters.has(r.playerId);
    if (!rs.some(r => r.letter === 'C')) {
      const c = rs.find(free);
      if (c) letters.set(c.playerId, 'C');
    }
    if (!rs.some(r => r.letter === 'A')) {
      const d = rs.find(r => free(r) && r.position === 'D');
      if (d) letters.set(d.playerId, 'A');
      const f = rs.find(r => free(r) && r.position !== 'D');
      if (f) letters.set(f.playerId, 'A');
    }
    const young = rs.filter(r => !letters.has(r.playerId) && r.birthdate)
      .sort((x, y) => y.birthdate!.localeCompare(x.birthdate!) || x.playerId - y.playerId);
    rookies.push(...young.slice(0, 4 + (teamId % 3)).map(r => r.playerId));
  }
  return { letters, rookies };
}

/** Puck drop of the live game in a demo loaded now: about fifty minutes ago, when that is today and after 11:00. */
export function liveStart(tz: string, now = Date.now()): string | null {
  const then = localParts(now - 50 * 60_000, tz);
  if (then.date !== todayIn(tz, now)) return null;
  const [h, m] = then.time.split(':').map(Number);
  if (h < 11) return null;
  return `${String(h).padStart(2, '0')}:${String(m - (m % 5)).padStart(2, '0')}`;
}

interface BuildOptions {
  sortOrder: number;
  /** today's first game is live, from this local time ('13:00'); null: no live game */
  liveAt: string | null;
  /** who wrote the news (null: the league office, no account) */
  editorId: number | null;
  /** the made-up social links of the local demo (left out of a public demo: real accounts may have them) */
  social: boolean;
  /** video is free to watch, with nothing for sale: the settings and the news say so */
  freeVideo: boolean;
  /** each round's games over two days instead of one, so most days have games */
  splitRounds: boolean;
}

/**
 * One demo league: its season (started so that a game day falls on today), teams, venues, players,
 * games (results, today's live game, the rest of the schedule), a camera and replays, news and sponsors.
 */
async function buildLeague(tx: Tx, def: LeagueDef, o: BuildOptions): Promise<{ leagueId: number; teamIds: number[]; lastFinal: number | undefined }> {
  const today = todayIn(def.timezone);
  const [league] = await tx.insert(leagues).values({
    slug: def.slug, name: def.name, shortName: def.shortName, abbreviation: def.abbreviation, level: def.level, region: def.region,
    country: 'Canada', timezone: def.timezone, primaryColor: def.primary, secondaryColor: def.secondary, tagline: def.tagline,
    about: `The ${def.name} is a demo league on this platform. Its teams, players and games are made up, and its games are played live, by a simulator, at their scheduled times.\n\n## Our league\n\n- ${def.divisions.reduce((n, d) => n + d.teams.length, 0)} teams\n- ${def.level} hockey\n- Live scores, stats and video for every game`,
    contactEmail: `office@${def.slug}.example.com`,
    social: o.social ? { instagram: `https://instagram.com/${def.slug}`, youtube: `https://youtube.com/@${def.slug}` } : {},
    settings: o.freeVideo ? { ...def.settings, video: { access: 'free' } } : def.settings, sortOrder: o.sortOrder,
  }).returning();
  await createDefaultPenalties(tx, league.id);
  const fights = await connectFights(tx, league.id);

  // season: started so that a game day falls on today
  const daysBack = Math.floor(86 / def.spacing) * def.spacing;
  const start = addDays(today, -daysBack);
  const y = Number(start.slice(0, 4));
  const [season] = await tx.insert(seasons).values({
    leagueId: league.id, name: `${y}–${String(y + 1).slice(2)}`, startDate: start, isCurrent: true,
    playoffFormat: def.divisions.length > 1 ? { qualify: 'division', perGroup: 2, bracket: 'league', rounds: [] } : { qualify: 'league', total: 4, bracket: 'league', rounds: [] },
  }).returning();

  // teams, venues, divisions
  const teamRows: (typeof teams.$inferSelect)[] = [];
  for (const [di, d] of def.divisions.entries()) {
    const [div] = await tx.insert(divisions).values({ leagueId: league.id, name: d.name, sortOrder: di }).returning();
    for (const [city, name, abbr, primary, secondary] of d.teams) {
      const [venue] = await tx.insert(venues).values({ leagueId: league.id, name: `${city} Memorial Arena`, city }).returning();
      const [team] = await tx.insert(teams).values({
        leagueId: league.id, slug: `${city}-${name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'), city, name, abbr, primaryColor: primary, secondaryColor: secondary,
        homeVenueId: venue.id, sortOrder: teamRows.length, founded: String(1960 + int(0, 55)),
        about: `The ${city} ${name} play their home games at ${city} Memorial Arena.`,
      }).returning();
      await tx.insert(seasonTeams).values({ seasonId: season.id, teamId: team.id, leagueId: league.id, divisionId: div.id });
      teamRows.push(team);
    }
  }

  // players and rosters: 13 forwards, 7 defence, 2 goalies a team
  const roster: PlayerRow[] = [];
  const born = new Map<number, string>();
  const firsts = def.women ? WOMEN : MEN;
  for (const team of teamRows) {
    const used = new Set<number>();
    const num = (lo: number, hi: number) => {
      let n = int(lo, hi);
      while (used.has(n)) n = int(1, 98);
      used.add(n);
      return String(n);
    };
    const spots: [string, number, number][] = [
      ...Array.from({ length: 13 }, (_, i) => [pick(['C', 'LW', 'RW', 'C', 'LW', 'RW', 'F']), 7, 29 + i] as [string, number, number]),
      ...Array.from({ length: 7 }, () => ['D', 2, 55] as [string, number, number]),
      ['G', 1, 1], ['G', 30, 35],
    ];
    for (const [position, lo, hi] of spots) {
      const first = pick(firsts);
      const last = pick(LAST);
      const birthYear = def.level.startsWith('U15') ? 2011 + int(0, 1) : def.level.startsWith('Junior') ? 2005 + int(0, 3) : 1990 + int(0, 14);
      const birthdate = `${birthYear}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
      const [p] = await tx.insert(players).values({
        leagueId: league.id, firstName: first, lastName: last, searchName: playerSearchName(first, last), position,
        shoots: position === 'G' ? null : pick(['L', 'R', 'L']), birthdate,
        hometown: `${pick(TOWNS)}, ${pick(['ON', 'MB', 'BC', 'AB', 'SK', 'QC'])}`, height: `${int(5, 6)}'${int(0, 11)}"`, weight: int(def.women ? 135 : 160, def.women ? 175 : 210),
      }).returning({ id: players.id });
      const number = num(lo, hi);
      roster.push({ id: p.id, teamId: team.id, position, number, first, last });
      born.set(p.id, birthdate);
    }
  }
  // a captain and two assistants a team, and its youngest players are rookies
  const roles = demoRoles(roster.map(r => ({ playerId: r.id, teamId: r.teamId, position: r.position, birthdate: born.get(r.id) ?? null })));
  await tx.insert(rosterEntries).values(roster.map(r => ({
    leagueId: league.id, seasonId: season.id, teamId: r.teamId, playerId: r.id, number: r.number, status: 'active', letter: roles.letters.get(r.id) ?? null,
  })));
  if (roles.rookies.length) await tx.insert(rookieSeasons).values(roles.rookies.map(playerId => ({ leagueId: league.id, seasonId: season.id, playerId })));
  const byTeam = new Map<number, PlayerRow[]>();
  for (const r of roster) byTeam.set(r.teamId, [...(byTeam.get(r.teamId) || []), r]);

  // the schedule
  const base = roundRobin(teamRows.map(t => t.id));
  const rounds: [number, number][][] = [];
  for (let c = 0; c < def.cycles; c++) for (const r of base) rounds.push(c % 2 ? r.map(([h, a]) => [a, h] as [number, number]) : r);
  const plen = (def.settings.periods?.minutes ?? 20) * 60;
  const classes = await tx.query.penaltyClasses.findMany({ where: (pc, { eq: e }) => e(pc.leagueId, league.id) });
  const classByName = new Map(classes.map(c => [c.name, c]));
  let liveMade = false;
  const recentFinals: number[] = [];
  let gameNo = 0;
  for (const [ri, pairs] of rounds.entries()) {
    for (const [pi, [h, a]] of pairs.entries()) {
      // a round on one day, or over two (its second half the next day)
      const date = addDays(start, ri * def.spacing + (o.splitRounds && pi >= pairs.length / 2 ? 1 : 0));
      const weekend = [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
      gameNo++;
      const homeTeam = teamRows.find(t => t.id === h)!;
      let time = weekend ? pick(['14:00', '16:30', '19:00']) : pick(['19:00', '19:30', '19:30', '20:00']);
      const isToday = date === today;
      let status = date < today ? 'final' : 'scheduled';
      if (isToday && !liveMade && o.liveAt) {
        status = 'live';
        liveMade = true;
        time = o.liveAt;
      } else if (isToday) {
        time = pi % 2 ? '19:30' : '17:00';
      }
      const [g] = await tx.insert(games).values({
        leagueId: league.id, seasonId: season.id, gameType: 'regular', gameNumber: String(gameNo), date, time,
        startsAt: zonedToUtc(date, time, def.timezone), homeTeamId: h, awayTeamId: a, venueId: homeTeam.homeVenueId, status,
      }).returning();
      if (status === 'scheduled') continue;
      await simulateGame(tx, g, byTeam, plen, classByName, status === 'live', fights?.gm ?? null);
      if (status === 'final') recentFinals.push(g.id);
    }
  }

  // cameras and replays: the latest finals have video, the live game is being recorded (the camera is in its rink)
  const live = liveMade ? await tx.query.games.findFirst({ where: (gm, { and: an, eq: e }) => an(e(gm.leagueId, league.id), e(gm.status, 'live')) }) : undefined;
  const camTeam = teamRows.find(t => t.id === live?.homeTeamId) ?? teamRows[0];
  const [cam] = await tx.insert(cameras).values({ leagueId: league.id, venueId: camTeam.homeVenueId, name: `${camTeam.city} Memorial Arena – Centre ice`, provider: 'demo', inputId: `demo-${def.slug}`, state: live ? 'on' : 'off', stateAt: new Date() }).returning();
  for (const gid of recentFinals.slice(-8)) {
    await tx.insert(videos).values({ leagueId: league.id, provider: 'demo', videoId: `sample-${gid}`, cameraId: cam.id, gameId: gid, matched: 'auto', status: 'ready', durationSec: 7200 + int(0, 1800), readyAt: new Date() });
  }
  if (live) {
    await tx.update(games).set({ cameraId: cam.id }).where(eq(games.id, live.id));
    await tx.insert(videos).values({ leagueId: league.id, provider: 'demo', videoId: `live-${live.id}`, cameraId: cam.id, gameId: live.id, matched: 'auto', status: 'recording', startedAt: new Date(Date.now() - 50 * 60_000) });
  }

  // news
  const lastFinal = recentFinals.at(-1);
  const stories = [
    { slug: 'season-preview', title: `${season.name} season preview: who will win the ${def.shortName}?`, summary: 'Every team, its new faces and what to expect this season.', featured: true, days: daysBack - 3 },
    { slug: 'players-of-the-week', title: 'Players of the week', summary: 'Three standouts from the last week of games.', featured: false, days: 6 },
    { slug: 'video-is-here', title: 'Watch every game live and on demand', summary: o.freeVideo ? 'Every game is now streamed live with full replays, free for everyone.' : 'Every game is now streamed live with full replays. Packages start at $9.99 a month.', featured: false, days: 2 },
  ];
  for (const s of stories) {
    await tx.insert(news).values({
      leagueId: league.id, slug: s.slug, title: s.title, summary: s.summary, featured: s.featured, status: 'published', author: 'League office',
      publishedAt: new Date(Date.now() - s.days * 86_400_000), createdBy: o.editorId,
      body: `${s.summary}\n\n## The details\n\nThis is a demo story for the ${def.name}. League staff write stories in the office with a simple editor, and they appear here and on the home page.\n\n> "It's going to be a great season." — League commissioner\n\n**Follow your team** to get alerts for goals and final scores.`,
    });
  }
  await tx.insert(sponsors).values([
    { leagueId: league.id, name: 'Northshore Credit Union', url: 'https://example.com', sortOrder: 0 },
    { leagueId: league.id, name: 'Blue Line Sports', url: 'https://example.com', sortOrder: 1 },
    { leagueId: league.id, name: 'Iceworks Rinks', url: 'https://example.com', sortOrder: 2 },
  ]);
  // (its recap is written from the game sheet once the demo is saved)
  return { leagueId: league.id, teamIds: teamRows.map(t => t.id), lastFinal };
}

async function simulateGame(
  tx: Tx,
  g: typeof games.$inferSelect,
  byTeam: Map<number, PlayerRow[]>,
  plen: number,
  classByName: Map<string, { id: number; minutes: number }>,
  live: boolean,
  fightGm: { id: number; minutes: number } | null,
) {
  const H = g.homeTeamId;
  const A = g.awayTeamId;
  const goalieOf = (tid: number) => {
    const gs = byTeam.get(tid)!.filter(p => p.position === 'G');
    return chance(0.72) ? gs[0] : gs[1];
  };
  const gh = goalieOf(H);
  const ga = goalieOf(A);
  // how far a live game has got: the middle of the 2nd period
  const liveUpTo = live ? plen + Math.floor(plen * 0.45) : Infinity;
  const events: (typeof gameEvents.$inferInsert)[] = [
    { leagueId: g.leagueId, gameId: g.id, type: 'goalie', teamId: H, period: 1, elapsed: 0, playerId: gh.id },
    { leagueId: g.leagueId, gameId: g.id, type: 'goalie', teamId: A, period: 1, elapsed: 0, playerId: ga.id },
  ];
  const goalsFor = (tid: number, lambda: number) => Array.from({ length: Math.min(8, poisson(lambda)) }, () => {
    const abs = int(5, 3 * plen - 2);
    return { tid, period: Math.floor(abs / plen) + 1, elapsed: abs % plen, abs };
  });
  let goals = [...goalsFor(H, 3.25), ...goalsFor(A, 2.95)].filter(x => x.abs < liveUpTo).sort((x, y) => x.abs - y.abs);
  let finalType: string | null = live ? null : 'REG';
  const count = (tid: number) => goals.filter(x => x.tid === tid).length;
  let soWinner: number | null = null;
  if (!live && count(H) === count(A)) {
    if (chance(0.55)) {
      const el = int(10, 299);
      goals = [...goals, { tid: chance(0.5) ? H : A, period: 4, elapsed: el, abs: 3 * plen + el }];
      finalType = 'OT';
    } else {
      soWinner = chance(0.5) ? H : A;
      finalType = 'SO';
    }
  }
  const skaters = (tid: number) => byTeam.get(tid)!.filter(p => p.position !== 'G');
  for (const gl of goals) {
    const sk = skaters(gl.tid);
    const scorer = weighted(sk, p => (p.position === 'D' ? 1 : 3.2));
    const others = sk.filter(p => p.id !== scorer.id);
    const a1 = chance(0.92) ? weighted(others, p => (p.position === 'D' ? 1.6 : 2.4)) : null;
    const a2 = a1 && chance(0.72) ? weighted(others.filter(p => p.id !== a1.id), p => (p.position === 'D' ? 1.8 : 2)) : null;
    const strength = gl.period > 3 ? 'EV' : chance(0.19) ? 'PP' : chance(0.035) ? 'SH' : 'EV';
    events.push({
      leagueId: g.leagueId, gameId: g.id, type: 'goal', teamId: gl.tid, period: gl.period, elapsed: gl.elapsed,
      playerId: scorer.id, assist1Id: a1?.id ?? null, assist2Id: a2?.id ?? null, strength,
    });
  }
  // penalties
  const minor = classByName.get('Minor')!;
  const major = classByName.get('Major')!;
  const minors = DEFAULT_TYPES.filter(([, c]) => c === 'Minor').map(([n]) => n);
  for (const tid of [H, A]) {
    for (let i = 0; i < poisson(4.2); i++) {
      const abs = int(30, 3 * plen - 30);
      if (abs >= liveUpTo) continue;
      const p = pick(skaters(tid));
      events.push({
        leagueId: g.leagueId, gameId: g.id, type: 'penalty', teamId: tid, period: Math.floor(abs / plen) + 1, elapsed: abs % plen,
        playerId: p.id, infraction: pick(minors), penaltyClassId: minor.id, pim: minor.minutes,
      });
    }
  }
  if (chance(0.12)) {
    const abs = int(60, 3 * plen - 60);
    if (abs < liveUpTo) {
      for (const tid of [H, A]) {
        events.push({
          leagueId: g.leagueId, gameId: g.id, type: 'penalty', teamId: tid, period: Math.floor(abs / plen) + 1, elapsed: abs % plen,
          playerId: pick(skaters(tid)).id, infraction: 'Fighting', penaltyClassId: major.id, pim: major.minutes,
        });
      }
    }
  }
  const saved = await tx.insert(gameEvents).values(events).returning({ id: gameEvents.id });
  // each fighting major's game misconduct, connected to it as the scoring console keeps them
  const misconducts = fightGm ? events.flatMap((e, i) => (e.type === 'penalty' && e.infraction === 'Fighting' && e.penaltyClassId === major.id ? [{
    leagueId: g.leagueId, gameId: g.id, type: 'penalty', teamId: e.teamId, period: e.period, elapsed: e.elapsed, playerId: e.playerId,
    infraction: e.infraction, penaltyClassId: fightGm.id, pim: fightGm.minutes, linkedToId: saved[i].id,
  }] : [])) : [];
  if (misconducts.length) await tx.insert(gameEvents).values(misconducts);

  // who was on the ice for each goal (plus/minus): the players in on it, then two defencemen and forwards
  const crand = rng(g.id * 7919 + 13);
  const onIce = (tid: number, must: (number | null | undefined)[], n: number) => {
    const out = new Set(must.filter((x): x is number => !!x));
    const sk = skaters(tid);
    const d = sk.filter(p => p.position === 'D');
    while (d.filter(p => out.has(p.id)).length < 2 && d.some(p => !out.has(p.id)) && out.size < n) {
      const left = d.filter(p => !out.has(p.id));
      out.add(left[Math.floor(crand() * left.length)].id);
    }
    while (out.size < n && sk.some(p => !out.has(p.id))) {
      const left = sk.filter(p => !out.has(p.id));
      out.add(left[Math.floor(crand() * left.length)].id);
    }
    return [...out];
  };
  const onIceRows: (typeof goalOnIce.$inferInsert)[] = [];
  events.forEach((e, i) => {
    if (e.type !== 'goal') return;
    const opp = e.teamId === H ? A : H;
    for (const pid of onIce(e.teamId, [e.playerId, e.assist1Id, e.assist2Id], e.strength === 'SH' ? 4 : 5)) onIceRows.push({ eventId: saved[i].id, teamId: e.teamId, playerId: pid });
    for (const pid of onIce(opp, [], e.strength === 'PP' ? 4 : 5)) onIceRows.push({ eventId: saved[i].id, teamId: opp, playerId: pid });
  });
  if (onIceRows.length) await tx.insert(goalOnIce).values(onIceRows);

  // shots by period (never fewer than the goals scored)
  const lastPeriod = live ? 2 : finalType === 'OT' || finalType === 'SO' ? 4 : 3;
  const shotRows: (typeof gameShots.$inferInsert)[] = [];
  for (const tid of [H, A]) {
    for (let p = 1; p <= lastPeriod; p++) {
      const inP = goals.filter(x => x.tid === tid && x.period === p).length;
      const partial = live && p === 2 ? 0.45 : 1;
      const base = p > 3 ? int(0, 3) : Math.round((7 + int(0, 8)) * partial);
      shotRows.push({ gameId: g.id, teamId: tid, period: p, shots: Math.max(inP, base + inP) });
    }
  }
  await tx.insert(gameShots).values(shotRows);
  await tx.insert(gameLineups).values([H, A].flatMap(tid => byTeam.get(tid)!.map(p => ({
    gameId: g.id, teamId: tid, playerId: p.id, number: p.number, starter: p.id === gh.id || p.id === ga.id,
  }))));
  // what the scorekeeper typed in after the game: shots, time on ice, hits, blocks, faceoffs, ...
  if (!live) {
    const goalsBy = new Map<number, number>();
    for (const e of events) if (e.type === 'goal' && e.playerId) goalsBy.set(e.playerId, (goalsBy.get(e.playerId) || 0) + 1);
    const shotsByTeam = new Map([H, A].map(tid => [tid, shotRows.filter(x => x.teamId === tid).reduce((n, x) => n + (x.shots ?? 0), 0)]));
    const counts = demoCounts([H, A].flatMap(tid => skaters(tid).map(p => ({ playerId: p.id, teamId: tid, position: p.position }))), crand, { gameSeconds: 3 * plen, shotsByTeam, goalsBy });
    await tx.insert(gamePlayerStats).values([...counts].map(([playerId, c]) => ({ gameId: g.id, playerId, teamId: skaters(H).some(p => p.id === playerId) ? H : A, ...c })));
  }

  let hs = count(H);
  let as = count(A);
  if (soWinner === H) hs++;
  if (soWinner === A) as++;
  // three stars: the most points, the winning goalie
  const pts = new Map<number, number>();
  for (const e of events) {
    if (e.type !== 'goal') continue;
    for (const id of [e.playerId, e.assist1Id, e.assist2Id]) if (id) pts.set(id, (pts.get(id) || 0) + (id === e.playerId ? 1.1 : 1));
  }
  const top = [...pts.entries()].sort((x, y) => y[1] - x[1]).map(([id]) => id);
  const winnerGoalie = hs > as ? gh.id : ga.id;
  const stars = live ? [null, null, null] : [top[0] ?? null, top[1] ?? winnerGoalie, top[0] === winnerGoalie || top[1] === winnerGoalie ? top[2] ?? null : winnerGoalie];
  await tx.update(games).set({
    homeScore: hs, awayScore: as, finalType, soWinnerTeamId: soWinner, attendance: live ? null : int(350, 2400),
    star1Id: stars[0], star2Id: stars[1], star3Id: stars[2],
    ...(live ? {
      period: 2, clockMode: 'run', clockRemainingMs: Math.round(plen * 0.55 * 1000), clockRunning: true, clockStartedAt: new Date(), intermission: false,
    } : { period: lastPeriod, clockRemainingMs: 0, clockRunning: false, officialAt: new Date(), version: 1 }),
  }).where(eq(games.id, g.id));
}
