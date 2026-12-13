// Demo data for the people module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
// The first league gets discipline to deal with (a suspension being served, one served, a penalty
// waiting for review, incident reports), a pending invitation, a draft and a scheduled story, player
// movement (lists, waivers, trades, signings and releases), its season awards, and a change history: the saves its office made over the last weeks, written as the triggers would
// have recorded them (the demo itself saves as nobody, so the triggers record nothing).
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '@/db';
import {
  auditLog, awardTypes, gameEvents, gameLineups, games, incidentReports, leagueMembers, leagues, listEntries, news, penaltyClasses, penaltyReviews,
  playerLists, players, rosterEntries, rosterMoves, seasons, sponsors, suspensions, teams, tradeItems, trades, tradeTeams, users, userTokens,
  waiverClaims, waivers,
} from '@/db/schema';
import { hashToken, newToken } from '@/lib/auth/tokens';
import { addDays, todayIn, zonedToUtc } from '@/lib/dates';
import { AUTO, STARTERS } from '@/lib/people/award-rules';
import { playerItemText } from '@/lib/people/movement-text';
import { canadianHolidays, closesAt, waiverRule } from '@/lib/people/waiver-rule';
import { playerSearchName } from '@/lib/text';
import type { DemoContext } from '../context';

type Row = Record<string, unknown>;

/** A row as the audit trigger keeps it: snake_case columns, dates as text. */
function snake(o: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(o)) out[k.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)] = v instanceof Date ? v.toISOString() : v;
  return out;
}

export async function seed(ctx: DemoContext): Promise<void> {
  const { tx, leagueIds, users: u, random } = ctx;
  const leagueId = leagueIds[0];
  // the demo saves as nobody: no history from the triggers
  await tx.execute(sql`select set_config('hw.actor_id', '', true)`);
  const [league] = await tx.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  const [season] = await tx.select().from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
  if (!league || !season) return;
  const tz = league.timezone;
  const today = todayIn(tz);
  const at = (day: string, time: string) => zonedToUtc(day, time, tz);
  const pick = <T,>(a: T[]): T => a[Math.floor(random() * a.length)];

  const finals = await tx.select().from(games)
    .where(and(eq(games.leagueId, leagueId), eq(games.status, 'final'), ne(games.gameType, 'exhibition')))
    .orderBy(asc(games.date), asc(games.id));
  if (finals.length < 8) return;
  const classes = new Map((await tx.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId))).map(c => [c.name, c]));
  const gm = classes.get('Game misconduct');
  const match = classes.get('Match penalty');
  if (!gm || !match) return;
  const people = await tx.select({ id: users.id, name: users.name }).from(users)
    .where(inArray(users.id, [u.leagueAdminId, u.editorId, u.scorekeeperId, u.coachId]));
  const nameOf = (id: number) => people.find(p => p.id === id)?.name ?? 'Someone';
  const lastOnOrBefore = (day: string) => [...finals].reverse().find(g => g.date <= day) ?? finals[0];
  const skaterOf = async (gameId: number, teamId: number) => {
    const rows = await tx.select({ id: gameLineups.playerId }).from(gameLineups)
      .where(and(eq(gameLineups.gameId, gameId), eq(gameLineups.teamId, teamId), eq(gameLineups.starter, false)))
      .orderBy(asc(gameLineups.playerId));
    if (rows.length) return pick(rows).id;
    const roster = await tx.select({ id: rosterEntries.playerId }).from(rosterEntries)
      .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, teamId))).orderBy(asc(rosterEntries.id));
    return pick(roster).id;
  };
  const penalty = async (g: (typeof finals)[number], teamId: number, playerId: number, infraction: string, cls: { id: number; minutes: number }, period: number) => {
    const [e] = await tx.insert(gameEvents).values({
      leagueId, gameId: g.id, type: 'penalty', teamId, period, elapsed: 120 + Math.floor(random() * 900), playerId, infraction,
      penaltyClassId: cls.id, pim: cls.minutes,
    }).returning();
    return e;
  };

  // ---- discipline ----
  // a suspension being served: checking from behind, five days ago
  const g1 = lastOnOrBefore(addDays(today, -5));
  const p1 = await skaterOf(g1.id, g1.homeTeamId);
  const e1 = await penalty(g1, g1.homeTeamId, p1, 'Checking from Behind', gm, 3);
  const p1name = await tx.execute<{ name: string }>(sql`select first_name || ' ' || last_name as name from players where id = ${p1}`).then(r => r.rows[0]?.name ?? 'A player');
  const s1At = at(addDays(g1.date, 1), '10:12');
  const [s1] = await tx.insert(suspensions).values({
    leagueId, seasonId: season.id, personType: 'player', playerId: p1, personName: p1name, teamId: g1.homeTeamId, gameId: g1.id, eventId: e1.id,
    infraction: 'Checking from behind (game misconduct)', kind: 'games', games: 3, startDate: g1.date, public: true,
    notes: 'Second checking-from-behind penalty this season. Video reviewed with the referee in chief.', createdBy: u.leagueAdminId, createdAt: s1At,
  }).returning();
  const [r1] = await tx.insert(incidentReports).values({
    leagueId, gameId: g1.id, eventId: e1.id, teamId: g1.homeTeamId, playerId: p1, personName: p1name, kind: 'Injury on a hit',
    reporter: 'Jordan Price, referee', status: 'closed', decision: 'suspension', suspensionId: s1.id, decidedBy: u.leagueAdminId, decidedAt: s1At,
    body: `At 3rd period, ${p1name} hit an opponent from behind into the end boards near the visitors’ bench. The player stayed down and left the game with the trainer.\n\nA game misconduct was assessed. I recommend the league review the video.`,
    createdBy: u.leagueAdminId, createdAt: at(g1.date, '22:40'),
  }).returning();

  // one already served, earlier in the season
  const g2 = finals[Math.max(0, Math.floor(finals.length * 0.35))];
  const p2 = await skaterOf(g2.id, g2.awayTeamId);
  const e2 = await penalty(g2, g2.awayTeamId, p2, 'Abuse of Officials', gm, 2);
  const p2name = await tx.execute<{ name: string }>(sql`select first_name || ' ' || last_name as name from players where id = ${p2}`).then(r => r.rows[0]?.name ?? 'A player');
  const [s2] = await tx.insert(suspensions).values({
    leagueId, seasonId: season.id, personType: 'player', playerId: p2, personName: p2name, teamId: g2.awayTeamId, gameId: g2.id, eventId: e2.id,
    infraction: 'Abuse of officials', kind: 'games', games: 2, startDate: g2.date, public: true, createdBy: u.leagueAdminId,
    createdAt: at(addDays(g2.date, 1), '09:30'),
  }).returning();

  // a penalty reviewed and let go
  const g3 = lastOnOrBefore(addDays(today, -8));
  const p3 = await skaterOf(g3.id, g3.awayTeamId);
  const e3 = await penalty(g3, g3.awayTeamId, p3, 'Head Contact', match, 1);
  const r3At = at(addDays(g3.date, 1), '11:05');
  await tx.insert(penaltyReviews).values({ eventId: e3.id, decidedBy: u.leagueAdminId, decidedAt: r3At, note: 'Incidental contact on the video: no further games.' });

  // the latest game: a game misconduct waiting for the league, with the referee's report
  const g4 = [...finals].reverse().find(g => g.id !== g1.id && g.id !== g2.id) ?? finals[finals.length - 1];
  const p4 = await skaterOf(g4.id, g4.awayTeamId);
  const e4 = await penalty(g4, g4.awayTeamId, p4, 'Game Misconduct', gm, 3);
  const p4name = await tx.execute<{ name: string }>(sql`select first_name || ' ' || last_name as name from players where id = ${p4}`).then(r => r.rows[0]?.name ?? 'A player');
  await tx.insert(incidentReports).values({
    leagueId, gameId: g4.id, eventId: e4.id, teamId: g4.awayTeamId, playerId: p4, personName: p4name, kind: 'Game misconduct',
    reporter: 'Sam Leduc, referee',
    body: `After the whistle at the end of the 3rd period, ${p4name} skated to the referee crease and used abusive language toward the linesman, and kept on after a warning. A game misconduct was assessed.\n\nBoth linesmen saw it and can add to this report.`,
    createdBy: u.scorekeeperId, createdAt: new Date(Math.min(Date.now() - 60_000, at(g4.date, '22:55').getTime())),
  });

  // ---- an invitation not yet answered ----
  const [secondTeam] = await tx.select({ id: teams.id }).from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.sortOrder), asc(teams.id)).offset(1).limit(1);
  if (secondTeam) {
    // The same row issueUserToken writes (that module is server-only, so it can't load here).
    await tx.insert(userTokens).values({
      tokenHash: hashToken(newToken()), kind: 'invite', email: 'trainer@example.com',
      data: { leagueId, role: 'team', teamId: secondTeam.id, invitedBy: u.leagueAdminId, invitedByName: nameOf(u.leagueAdminId) },
      expiresAt: new Date(Date.now() + 12 * 24 * 60 * 60_000),
    });
  }

  // ---- a draft and a scheduled story ----
  await tx.insert(news).values([
    {
      leagueId, slug: 'awards-night', title: 'Awards night: tickets on sale soon', status: 'draft', author: nameOf(u.editorId), createdBy: u.editorId,
      summary: 'The league’s awards night honours the season’s best players, coaches and volunteers.',
      body: 'Details to come: the venue, the date and the award finalists.\n\n## Nominations\n\nTeams send their nominations to the league office.',
    },
    {
      leagueId, slug: 'showcase-weekend', title: 'Showcase weekend: every team, one rink', status: 'published', author: nameOf(u.editorId), createdBy: u.editorId,
      summary: 'Scouts from across the province come to see every team play on one weekend.', publishedAt: at(addDays(today, 2), '09:00'),
      body: 'Every team plays twice over the showcase weekend. The schedule shows the games; the scouts’ list opens on the Friday.',
    },
  ]);

  // ---- player movement and awards ----
  const mv = await seedMovement(tx, { leagueId, league, season, today, at, random, u, suspended: [p1, p2].filter(Boolean) });

  // ---- the change history ----
  await writeHistory(tx, {
    leagueId, today, at, nameOf, u, season: season.id, settings: (league.settings ?? {}) as Row, tagline: league.tagline,
    s1: snake(s1 as unknown as Row), r1, s2, e3: e3.id, g1, g3, mv,
  });
}

async function writeHistory(tx: Tx, h: {
  leagueId: number; today: string; at: (day: string, time: string) => Date; nameOf: (id: number) => string;
  u: DemoContext['users']; season: number; settings: Row; tagline: string | null;
  s1: Row; r1: typeof incidentReports.$inferSelect; s2: typeof suspensions.$inferSelect; e3: number;
  g1: typeof games.$inferSelect; g3: typeof games.$inferSelect; mv: MovementFacts | null;
}) {
  const { leagueId, today, at, nameOf, u } = h;
  const txid = Number((await tx.execute<{ id: number }>(sql`select txid_current() as id`)).rows[0]?.id ?? 1);
  let n = 0;
  type Entry = { table: string; rowId: string; op: 'insert' | 'update' | 'delete'; old?: Row | null; new?: Row | null; gameId?: number | null; playerId?: number | null; teamId?: number | null; seasonId?: number | null };
  const rows: (typeof auditLog.$inferInsert)[] = [];
  // a save: its own transaction number (negative, so it never meets a real one)
  const save = (when: Date, userId: number, role: string, via: string, entries: Entry[]) => {
    const txId = -(txid * 1000 + ++n);
    for (const e of entries) {
      rows.push({
        at: when, txId, userId, actorName: nameOf(userId), actorRole: role, via, leagueId, tableName: e.table, rowId: e.rowId, op: e.op,
        gameId: e.gameId ?? null, playerId: e.playerId ?? null, teamId: e.teamId ?? null, seasonId: e.seasonId ?? null,
        oldData: e.old ?? null, newData: e.new ?? null,
      });
    }
  };
  const members = await tx.select().from(leagueMembers).where(eq(leagueMembers.leagueId, leagueId));
  const editor = members.find(m => m.userId === u.editorId);
  const scorer = members.find(m => m.userId === u.scorekeeperId);
  if (editor) save(h.at(addDays(today, -24), '16:20'), u.leagueAdminId, 'admin', 'office: staff', [{ table: 'league_members', rowId: String(editor.id), op: 'insert', new: snake(editor as unknown as Row) }]);
  if (scorer) save(h.at(addDays(today, -24), '16:24'), u.leagueAdminId, 'admin', 'office: staff', [{ table: 'league_members', rowId: String(scorer.id), op: 'insert', new: snake(scorer as unknown as Row) }]);

  // the rules: clinch marks turned on again (stored settings keep only what differs from the defaults)
  save(at(addDays(today, -19), '20:41'), u.leagueAdminId, 'admin', 'office: rules', [{
    table: 'leagues', rowId: String(leagueId), op: 'update',
    old: { settings: { ...h.settings, clinch: { show: false }, reviewMinutes: 25 } }, new: { settings: h.settings },
  }]);

  // a story written and published
  const [pow] = await tx.select().from(news).where(and(eq(news.leagueId, leagueId), eq(news.slug, 'players-of-the-week'))).limit(1);
  if (pow?.publishedAt) {
    save(new Date(pow.publishedAt.getTime() - 40 * 60_000), u.editorId, 'editor', 'office: news', [{
      table: 'news', rowId: String(pow.id), op: 'insert',
      new: snake({ id: pow.id, title: pow.title, slug: pow.slug, status: 'published', publishedAt: pow.publishedAt, author: pow.author, featured: false, kind: 'story', summary: pow.summary }),
    }]);
  }

  // the referee's report, then the suspension that settled it
  save(h.r1.createdAt, u.leagueAdminId, 'admin', 'office: discipline', [{
    table: 'incident_reports', rowId: String(h.r1.id), op: 'insert', gameId: h.g1.id, playerId: h.r1.playerId, teamId: h.r1.teamId,
    new: snake({ id: h.r1.id, gameId: h.r1.gameId, kind: h.r1.kind, reporter: h.r1.reporter, personName: h.r1.personName, teamId: h.r1.teamId, playerId: h.r1.playerId, status: 'open' }),
  }]);
  save(h.s2.createdAt, u.leagueAdminId, 'admin', 'office: discipline', [{
    table: 'suspensions', rowId: String(h.s2.id), op: 'insert', gameId: h.s2.gameId, playerId: h.s2.playerId, teamId: h.s2.teamId, seasonId: h.s2.seasonId,
    new: snake(h.s2 as unknown as Row),
  }]);
  save(new Date(String(h.s1.created_at)), u.leagueAdminId, 'admin', 'office: discipline', [
    { table: 'suspensions', rowId: String(h.s1.id), op: 'insert', gameId: h.g1.id, playerId: Number(h.s1.player_id), teamId: Number(h.s1.team_id), seasonId: h.season, new: h.s1 },
    { table: 'incident_reports', rowId: String(h.r1.id), op: 'update', gameId: h.g1.id, playerId: h.r1.playerId, teamId: h.r1.teamId,
      old: { status: 'open', decision: null, suspension_id: null }, new: { status: 'closed', decision: 'suspension', suspension_id: h.s1.id } },
  ]);
  save(new Date(at(addDays(h.g3.date, 1), '11:05')), u.leagueAdminId, 'admin', 'office: discipline', [{
    table: 'penalty_reviews', rowId: String(h.e3), op: 'insert', gameId: null,
    new: { event_id: h.e3, decided_by: u.leagueAdminId, note: 'Incidental contact on the video: no further games.' },
  }]);

  // the scorekeeper fixes an assist after a game
  const [goal] = await tx.select().from(gameEvents)
    .where(and(eq(gameEvents.leagueId, leagueId), eq(gameEvents.type, 'goal'), lte(gameEvents.gameId, h.g1.id), sql`${gameEvents.assist1Id} is not null and ${gameEvents.assist2Id} is not null`))
    .orderBy(desc(gameEvents.gameId), desc(gameEvents.id)).limit(1);
  if (goal) {
    const [g] = await tx.select({ date: games.date }).from(games).where(eq(games.id, goal.gameId)).limit(1);
    save(at(addDays(g?.date ?? today, 1), '09:47'), u.scorekeeperId, 'scorekeeper', 'console', [{
      table: 'game_events', rowId: String(goal.id), op: 'update', gameId: goal.gameId, playerId: goal.playerId, teamId: goal.teamId,
      old: { assist1_id: goal.assist2Id, assist2_id: goal.assist1Id }, new: { assist1_id: goal.assist1Id, assist2_id: goal.assist2Id },
    }]);
  }

  // the sponsors put in a new order
  const sp = await tx.select().from(sponsors).where(eq(sponsors.leagueId, leagueId)).orderBy(asc(sponsors.sortOrder)).limit(2);
  if (sp.length === 2) {
    save(at(addDays(today, -3), '14:02'), u.editorId, 'editor', 'office: sponsors', [
      { table: 'sponsors', rowId: String(sp[0].id), op: 'update', old: { sort_order: sp[1].sortOrder }, new: { sort_order: sp[0].sortOrder } },
      { table: 'sponsors', rowId: String(sp[1].id), op: 'update', old: { sort_order: sp[0].sortOrder }, new: { sort_order: sp[1].sortOrder } },
    ]);
  }

  // a team manager fixes a sweater number
  const [mine] = await tx.select().from(rosterEntries)
    .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, h.season), sql`${rosterEntries.number} is not null`,
      sql`${rosterEntries.teamId} = (select team_id from league_members where league_id = ${leagueId} and user_id = ${u.coachId} and role = 'team' limit 1)`))
    .orderBy(asc(rosterEntries.id)).limit(1);
  if (mine?.number) {
    save(at(addDays(today, -1), '18:30'), u.coachId, 'team', 'office: players', [{
      table: 'roster_entries', rowId: String(mine.id), op: 'update', playerId: mine.playerId, teamId: mine.teamId, seasonId: mine.seasonId,
      old: { number: mine.number === '99' ? '98' : '99' }, new: { number: mine.number },
    }]);
  }

  // player movement: the lists, a trade recorded and approved, a player put on waivers and claimed
  if (h.mv) {
    const { lists, trade, tradeItemsRows, waiver, claim } = h.mv;
    save(at(addDays(today, -75), '10:05'), u.leagueAdminId, 'admin', 'office: movement/lists', lists.map(l => ({ table: 'player_lists', rowId: String(l.id), op: 'insert' as const, new: snake(l as unknown as Row) })));
    if (trade) {
      save(trade.decidedAt ?? trade.createdAt, u.leagueAdminId, 'admin', 'office: movement/trades', [
        { table: 'trades', rowId: String(trade.id), op: 'insert', seasonId: trade.seasonId, new: snake({ ...trade, executed: undefined } as unknown as Row) },
        ...tradeItemsRows.map(i => ({ table: 'trade_items', rowId: String(i.id), op: 'insert' as const, playerId: i.playerId, new: snake(i as unknown as Row) })),
      ]);
    }
    if (waiver && claim) {
      save(waiver.placedAt, u.leagueAdminId, 'admin', `office: movement/lists/${waiver.listId}`, [{ table: 'waivers', rowId: String(waiver.id), op: 'insert', teamId: waiver.teamId, seasonId: waiver.seasonId, new: snake(waiver as unknown as Row) }]);
      save(claim.createdAt, u.leagueAdminId, 'admin', `office: movement/waivers/${waiver.id}`, [{ table: 'waiver_claims', rowId: String(claim.id), op: 'insert', teamId: claim.teamId, new: snake(claim as unknown as Row) }]);
    }
  }

  // the tagline, this morning
  if (h.tagline) {
    // this morning, or an hour ago when the demo is loaded before then
    save(new Date(Math.min(at(today, '08:15').getTime(), Date.now() - 60 * 60_000)), u.leagueAdminId, 'admin', 'office: settings', [{
      table: 'leagues', rowId: String(leagueId), op: 'update', old: { tagline: 'Junior A hockey' }, new: { tagline: h.tagline },
    }]);
  }
  if (rows.length) await tx.insert(auditLog).values(rows);
}

// ---------------------------------------------------------------------------------------------
// Player movement: the waiver rule, a protected list and an affiliate list with each team's
// prospects, players on waivers (one now, one claimed, one released), signings, a call-up and a
// release, an approved trade (recorded as approving it would have), one waiting for the league and
// one waiting for a team, and the season's awards.
// ---------------------------------------------------------------------------------------------

const FIRST = ['Liam', 'Noah', 'Owen', 'Ethan', 'Lucas', 'Jacob', 'Logan', 'Nathan', 'Carter', 'Mason', 'Hunter', 'Cole', 'Tyler', 'Félix', 'Samuel',
  'Mathis', 'Zachary', 'Ryan', 'Dylan', 'Brody', 'Kieran', 'Jonah', 'Elliot', 'Cédric', 'Xavier', 'Gabriel', 'Isaac', 'Rhys', 'Declan', 'Wyatt'];
const LAST = ['Tremblay', 'Gagnon', 'Côté', 'Bouchard', 'Gauthier', 'Morin', 'Lavoie', 'Fortin', 'Ouellet', 'Pelletier', 'Bélanger', 'Lévesque',
  'Bergeron', 'Paquette', 'Girard', 'Simard', 'Caron', 'Beaulieu', 'Cloutier', 'Dubé', 'Poirier', 'Lapointe', 'Leclerc', 'Poulin', 'Thibault',
  'Nadeau', 'Landry', 'Martel', 'Bédard', 'Grenier', 'Lessard', 'Bernier', 'MacDonald', 'Campbell', 'Fraser', 'Stewart', 'Henderson', 'Kowalski',
  'Novak', 'Lindqvist', 'Kerr', 'Doherty', 'Sutherland', 'McKenna', 'Okafor', 'Brennan', 'Halvorsen', 'Petrov'];
const TOWNS = ['Kemptville, ON', 'Smiths Falls, ON', 'Brockville, ON', 'Cornwall, ON', 'Pembroke, ON', 'Arnprior, ON', 'Kingston, ON', 'Belleville, ON',
  'Hawkesbury, ON', 'Perth, ON', 'Gatineau, QC', 'Lévis, QC', 'Sherbrooke, QC', 'Rimouski, QC', 'Moncton, NB', 'Truro, NS', 'Massena, NY', 'Winnipeg, MB'];
const SPOTS = ['C', 'LW', 'RW', 'D', 'D', 'G'];

interface MovementFacts {
  lists: Array<typeof playerLists.$inferSelect>;
  trade: typeof trades.$inferSelect | null;
  tradeItemsRows: Array<typeof tradeItems.$inferSelect>;
  waiver: typeof waivers.$inferSelect | null;
  claim: typeof waiverClaims.$inferSelect | null;
}

async function seedMovement(tx: Tx, m: {
  leagueId: number; league: typeof leagues.$inferSelect; season: typeof seasons.$inferSelect; today: string;
  at: (day: string, time: string) => Date; random: () => number; u: DemoContext['users']; suspended: number[];
}): Promise<MovementFacts | null> {
  const { leagueId, league, season, today, at, random, u } = m;
  const tz = league.timezone;
  const now = Date.now();
  const before = (d: Date, slackMin = 5) => new Date(Math.min(d.getTime(), now - slackMin * 60_000));
  const pick = <T,>(a: T[]): T => a[Math.floor(random() * a.length)];
  const tm = await tx.select().from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.sortOrder), asc(teams.id));
  if (tm.length < 6) return null;
  const full = (t: { city: string; name: string }) => `${t.city} ${t.name}`.trim();

  // the waiver rule: Ontario and Quebec players aged 15 to 17, two business days, the standings decide
  const year = Number(today.slice(0, 4));
  const holidays = [...canadianHolidays(year), ...canadianHolidays(year + 1)];
  const settings = { on: true, places: ['ON', 'QC'], ageMin: 15, ageMax: 17, ageOn: 'season' as const, days: 2, hour: 17, order: 'standings' as const, holidays };
  await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || jsonb_build_object('waivers', ${JSON.stringify(settings)}::jsonb)` }).where(eq(leagues.id, leagueId));
  const rule = waiverRule(settings, { seasonStart: season.startDate, today });

  const lists = await tx.insert(playerLists).values([
    {
      leagueId, name: 'Protected list', slug: 'protected-list', kind: 'protected', maxSize: 20, exclusive: true, public: true, sortOrder: 10,
      description: 'Each team holds the rights to up to 20 players not yet on its roster. A released Ontario or Quebec player aged 15 to 17 goes on waivers for two business days.',
    },
    {
      leagueId, name: 'Affiliate list', slug: 'affiliate-list', kind: 'affiliate', maxSize: 12, exclusive: true, public: false, sortOrder: 20,
      description: 'The players each team may call up to play as affiliates (AP), up to 12.',
    },
  ]).returning();
  const [prot, aff] = lists;

  // each team's prospects: names nobody else has
  const taken = new Set((await tx.select({ f: players.firstName, l: players.lastName }).from(players).where(eq(players.leagueId, leagueId))).map(p => `${p.f} ${p.l}`));
  const person = (born: [number, number]) => {
    let first = '', last = '';
    for (let i = 0; i < 50; i++) {
      first = pick(FIRST); last = pick(LAST);
      if (!taken.has(`${first} ${last}`)) break;
    }
    taken.add(`${first} ${last}`);
    const y = born[0] + Math.floor(random() * (born[1] - born[0] + 1));
    const birthdate = `${y}-${String(1 + Math.floor(random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(random() * 28)).padStart(2, '0')}`;
    return { firstName: first, lastName: last, position: pick(SPOTS), birthdate, hometown: pick(TOWNS) };
  };
  const minor = ['U18 AAA', 'U18 AA', 'U16 AAA', 'Midget AAA', 'High school prep'];
  const entryRows: (typeof listEntries.$inferInsert)[] = [];
  tm.forEach((t, ti) => {
    for (let k = 0; k < 5; k++) {
      const p = person([2009, 2011]);
      entryRows.push({
        leagueId, listId: prot.id, teamId: t.id, ...p, currentTeam: `${p.hometown.split(',')[0]} ${pick(minor)}`,
        notes: k === 0 ? 'Top prospect: invite to the spring camp.' : null, addedBy: u.leagueAdminId, addedAt: before(at(addDays(today, -70 + ti * 3 + k), '19:30')),
      });
    }
    for (let k = 0; k < 3; k++) {
      const p = person([2007, 2009]);
      entryRows.push({
        leagueId, listId: aff.id, teamId: t.id, ...p, currentTeam: `${p.hometown.split(',')[0]} ${pick(['Junior B', 'Junior C', 'U18 AAA'])}`,
        addedBy: u.leagueAdminId, addedAt: before(at(addDays(today, -60 + ti * 2 + k), '20:10')),
      });
    }
  });
  const entries = await tx.insert(listEntries).values(entryRows).returning();
  const protectedOf = (teamId: number) => entries.filter(e => e.listId === prot.id && e.teamId === teamId);

  // ---- waivers ----
  const placeOn = async (teamIdx: number, placed: Date, ontario = true) => {
    const e = protectedOf(tm[teamIdx].id)[1];
    if (ontario) {
      e.hometown = 'Kemptville, ON';
      e.birthdate = `${rule.year - 16}-03-14`;
      await tx.update(listEntries).set({ hometown: e.hometown, birthdate: e.birthdate }).where(eq(listEntries.id, e.id));
    }
    const clears = closesAt(placed, rule, tz).at;
    const [w] = await tx.insert(waivers).values({
      leagueId, entryId: e.id, listId: prot.id, teamId: e.teamId, seasonId: season.id, firstName: e.firstName!, lastName: e.lastName!, position: e.position,
      birthdate: e.birthdate, hometown: e.hometown, reason: 'From Ontario, age 16', placedAt: placed, placedBy: u.leagueAdminId, clearsAt: clears, status: 'on',
    }).returning();
    return { w, e, clears };
  };
  // on waivers now, with a claim
  const w1 = await placeOn(2, before(at(addDays(today, -1), '10:30')));
  const [c1] = await tx.insert(waiverClaims).values({
    waiverId: w1.w.id, teamId: tm[5].id, status: 'pending', note: 'Has skated with our U18 affiliate all fall.', createdBy: u.leagueAdminId,
    createdAt: before(new Date(w1.w.placedAt.getTime() + 3 * 3600_000)),
  }).returning();
  // claimed off waivers twelve days ago
  const w2 = await placeOn(3, at(addDays(today, -12), '11:00'));
  const claims2 = await tx.insert(waiverClaims).values([
    { waiverId: w2.w.id, teamId: tm[6].id, status: 'approved', createdBy: u.leagueAdminId, createdAt: new Date(w2.w.placedAt.getTime() + 2 * 3600_000), decidedBy: u.leagueAdminId, decidedAt: new Date(w2.clears.getTime() + 25 * 60_000) },
    { waiverId: w2.w.id, teamId: tm[0].id, status: 'closed', createdBy: u.leagueAdminId, createdAt: new Date(w2.w.placedAt.getTime() + 5 * 3600_000), decidedAt: new Date(w2.clears.getTime() + 25 * 60_000) },
  ]).returning();
  await tx.update(listEntries).set({ teamId: tm[6].id, notes: `Claimed off waivers from the ${full(tm[3])}`, addedAt: new Date(w2.clears.getTime() + 25 * 60_000) }).where(eq(listEntries.id, w2.e.id));
  await tx.update(waivers).set({ status: 'claimed', claimId: claims2[0].id, endedAt: new Date(w2.clears.getTime() + 25 * 60_000), endedBy: u.leagueAdminId }).where(eq(waivers.id, w2.w.id));
  // nobody claimed this one: released
  const w3 = await placeOn(4, at(addDays(today, -20), '15:00'));
  await tx.delete(listEntries).where(eq(listEntries.id, w3.e.id));
  await tx.update(waivers).set({ status: 'cleared', endedAt: w3.clears }).where(eq(waivers.id, w3.w.id));

  // ---- roster moves: a signing, a call-up and a release ----
  const [finalDay] = (await tx.execute<{ d: string | null }>(sql`select max(date)::text as d from games where league_id = ${leagueId} and status in ('final', 'live')`)).rows;
  const lastPlayed = finalDay?.d ?? today;
  const busy = new Set((await tx.execute<{ id: number }>(sql`
    select distinct l.player_id as id from game_lineups l join games g on g.id = l.game_id
    where g.league_id = ${leagueId} and g.status in ('final', 'live') and g.date >= ${addDays(today, -1)}`)).rows.map(r => Number(r.id)));
  const rosterOf = async (teamId: number) => tx.select({ id: rosterEntries.id, playerId: rosterEntries.playerId, number: rosterEntries.number, status: rosterEntries.status, letter: rosterEntries.letter, position: players.position, first: players.firstName, last: players.lastName })
    .from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, teamId), eq(rosterEntries.status, 'active'))).orderBy(asc(rosterEntries.id));
  const used = new Set<number>(m.suspended);
  const freeNumber = (rows: { number: string | null }[], want: string) => {
    const nums = new Set(rows.map(r => r.number));
    for (const n of [want, '27', '34', '36', '38', '41', '44', '47', '52', '55', '58', '61']) if (!nums.has(n)) return n;
    return null;
  };
  const sign = async (teamIdx: number, status: 'active' | 'ap', day: string) => {
    const t = tm[teamIdx];
    const p = person(status === 'ap' ? [2008, 2009] : [2005, 2007]);
    const [pl] = await tx.insert(players).values({ leagueId, firstName: p.firstName, lastName: p.lastName, searchName: playerSearchName(p.firstName, p.lastName), position: p.position === 'G' ? 'C' : p.position, birthdate: p.birthdate, hometown: p.hometown }).returning();
    await tx.insert(rosterEntries).values({ leagueId, seasonId: season.id, teamId: t.id, playerId: pl.id, number: freeNumber(await rosterOf(t.id), '29'), status, createdAt: at(day, '12:00') });
    await tx.insert(rosterMoves).values({ leagueId, seasonId: season.id, teamId: t.id, playerId: pl.id, kind: status === 'ap' ? 'ap' : 'added', date: day, createdBy: u.leagueAdminId, createdAt: before(at(day, '12:00')) });
    used.add(pl.id);
  };
  await sign(2, 'active', addDays(today, -9));
  await sign(5, 'ap', addDays(today, -4));
  const relTeam = await rosterOf(tm[7].id);
  const rel = [...relTeam].reverse().find(r => r.position !== 'G' && !used.has(r.playerId) && !busy.has(r.playerId) && !r.letter);
  if (rel) {
    const [lp] = (await tx.execute<{ d: string | null }>(sql`select max(g.date)::text as d from game_lineups l join games g on g.id = l.game_id where l.player_id = ${rel.playerId} and g.status in ('final', 'live')`)).rows;
    const day = lp?.d && lp.d >= addDays(today, -6) ? (lp.d < today ? addDays(lp.d, 1) : today) : addDays(today, -6);
    await tx.update(rosterEntries).set({ status: 'released' }).where(eq(rosterEntries.id, rel.id));
    await tx.insert(rosterMoves).values({ leagueId, seasonId: season.id, teamId: tm[7].id, playerId: rel.playerId, kind: 'released', date: day, createdBy: u.leagueAdminId, createdAt: before(at(day, '13:15')) });
    used.add(rel.playerId);
  }

  // ---- trades ----
  const choose = async (teamIdx: number, want: (pos: string) => boolean) => {
    const rows = await rosterOf(tm[teamIdx].id);
    // a player without a letter: a team keeps its captain and assistants
    const free = (x: (typeof rows)[number]) => !used.has(x.playerId) && !busy.has(x.playerId) && !x.letter;
    const r = rows.find(x => want(x.position) && free(x)) ?? rows.find(x => x.position !== 'G' && free(x)) ?? rows.find(x => !used.has(x.playerId) && x.position !== 'G');
    if (r) used.add(r.playerId);
    return r ?? null;
  };
  const itemText = (r: { position: string; first: string; last: string }) => playerItemText({ position: r.position, firstName: r.first, lastName: r.last });
  const rightsText = (e: { firstName: string | null; lastName: string | null }) => `Rights to ${e.firstName} ${e.lastName} (${prot.name})`;

  // approved, effective the day after the last game played (today at the latest)
  const eff = lastPlayed < today ? addDays(lastPlayed, 1) : today;
  const x = await choose(0, pos => pos !== 'D' && pos !== 'G');
  const y = await choose(1, pos => pos === 'D');
  const right = protectedOf(tm[1].id)[3];
  let trade: typeof trades.$inferSelect | null = null;
  let tradeItemsRows: Array<typeof tradeItems.$inferSelect> = [];
  if (x && y && right) {
    const decided = before(at(eff, '11:20'), 30);
    const created = new Date(decided.getTime() - 26 * 3600_000);
    const done = { date: eff, seasonId: season.id, rosters: [] as Array<Record<string, unknown>>, moves: [] as number[], picks: [], entries: [{ id: right.id, teamId: tm[1].id }], suspensionMoves: [] };
    for (const [r, from, to] of [[x, tm[0], tm[1]], [y, tm[1], tm[0]]] as const) {
      done.rosters.push({ id: r.id, before: { status: r.status, letter: r.letter, number: r.number } });
      await tx.update(rosterEntries).set({ status: 'traded', letter: null }).where(eq(rosterEntries.id, r.id));
      const there = await rosterOf(to.id);
      const [n] = await tx.insert(rosterEntries).values({ leagueId, seasonId: season.id, teamId: to.id, playerId: r.playerId, number: there.some(z => z.number === r.number) ? null : r.number, status: 'active', createdAt: decided }).returning({ id: rosterEntries.id });
      done.rosters.push({ id: n.id, created: true });
      const [mv] = await tx.insert(rosterMoves).values({ leagueId, seasonId: season.id, teamId: to.id, playerId: r.playerId, kind: 'moved', otherTeamId: from.id, date: eff, createdBy: u.leagueAdminId, createdAt: decided }).returning({ id: rosterMoves.id });
      done.moves.push(mv.id);
    }
    await tx.update(listEntries).set({ teamId: tm[0].id }).where(eq(listEntries.id, right.id));
    [trade] = await tx.insert(trades).values({
      leagueId, status: 'approved', seasonId: season.id, createdBy: u.leagueAdminId, createdAt: created, decidedBy: u.leagueAdminId, decidedAt: decided,
      effectiveDate: eff, executed: done, notes: 'Agreed by both general managers on the phone; confirmed by email.',
    }).returning();
    await tx.insert(tradeTeams).values([tm[0], tm[1]].map(t => ({ tradeId: trade!.id, teamId: t.id, status: 'accepted', decidedBy: u.leagueAdminId, decidedAt: decided })));
    tradeItemsRows = await tx.insert(tradeItems).values([
      { tradeId: trade.id, fromTeamId: tm[0].id, toTeamId: tm[1].id, kind: 'player', playerId: x.playerId, description: itemText(x) },
      { tradeId: trade.id, fromTeamId: tm[1].id, toTeamId: tm[0].id, kind: 'player', playerId: y.playerId, description: itemText(y) },
      { tradeId: trade.id, fromTeamId: tm[1].id, toTeamId: tm[0].id, kind: 'list', entryId: right.id, description: rightsText(right) },
    ]).returning();
  }

  // every team agreed: waiting for the league
  const a = await choose(3, pos => pos === 'D');
  const b2 = await choose(5, pos => pos !== 'G' && pos !== 'D');
  if (a && b2) {
    const created = before(at(addDays(today, -2), '15:40'));
    const [t2] = await tx.insert(trades).values({ leagueId, status: 'league', seasonId: season.id, createdBy: u.leagueAdminId, createdAt: created, notes: 'Both teams confirmed by email.' }).returning();
    await tx.insert(tradeTeams).values([tm[3], tm[5]].map(t => ({ tradeId: t2.id, teamId: t.id, status: 'accepted', decidedBy: u.leagueAdminId, decidedAt: before(new Date(created.getTime() + 20 * 3600_000)) })));
    await tx.insert(tradeItems).values([
      { tradeId: t2.id, fromTeamId: tm[3].id, toTeamId: tm[5].id, kind: 'player', playerId: a.playerId, description: itemText(a) },
      { tradeId: t2.id, fromTeamId: tm[5].id, toTeamId: tm[3].id, kind: 'player', playerId: b2.playerId, description: itemText(b2) },
    ]);
  }

  // waiting for a team's answer
  const c = await choose(2, pos => pos !== 'G');
  const rights5 = protectedOf(tm[4].id)[2];
  if (c && rights5) {
    const created = before(at(addDays(today, -1), '14:05'));
    const [t3] = await tx.insert(trades).values({ leagueId, status: 'pending', seasonId: season.id, createdBy: u.leagueAdminId, createdAt: created }).returning();
    await tx.insert(tradeTeams).values([
      { tradeId: t3.id, teamId: tm[2].id, status: 'accepted', decidedBy: u.leagueAdminId, decidedAt: before(new Date(created.getTime() + 2 * 3600_000)) },
      { tradeId: t3.id, teamId: tm[4].id, status: 'pending' },
    ]);
    await tx.insert(tradeItems).values([
      { tradeId: t3.id, fromTeamId: tm[2].id, toTeamId: tm[4].id, kind: 'player', playerId: c.playerId, description: itemText(c) },
      { tradeId: t3.id, fromTeamId: tm[4].id, toTeamId: tm[2].id, kind: 'list', entryId: rights5.id, description: rightsText(rights5) },
      { tradeId: t3.id, fromTeamId: tm[4].id, toTeamId: tm[2].id, kind: 'other', description: 'Future considerations' },
    ]);
  }

  // ---- the season's awards (the usual ones; the stats fill some in) ----
  await tx.insert(awardTypes).values(STARTERS.map((s, i) => ({
    leagueId, name: s.name || AUTO[s.auto!].name, description: s.description ?? null, auto: s.auto ?? null,
    winner: s.auto ? AUTO[s.auto].winner : s.winner ?? 'player', sortOrder: (i + 1) * 10, active: true,
  })));
  await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || '{"awardsReady": true}'::jsonb` }).where(eq(leagues.id, leagueId));

  return { lists, trade, tradeItemsRows, waiver: w1.w, claim: c1 };
}
