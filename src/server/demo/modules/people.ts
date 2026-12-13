// Demo data for the people module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
// The first league gets discipline to deal with (a suspension being served, one served, a penalty
// waiting for review, incident reports), a pending invitation, a draft and a scheduled story, and
// a change history: the saves its office made over the last weeks, written as the triggers would
// have recorded them (the demo itself saves as nobody, so the triggers record nothing).
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '@/db';
import {
  auditLog, gameEvents, gameLineups, games, incidentReports, leagueMembers, leagues, news, penaltyClasses, penaltyReviews,
  rosterEntries, seasons, sponsors, suspensions, teams, users, userTokens,
} from '@/db/schema';
import { hashToken, newToken } from '@/lib/auth/tokens';
import { addDays, todayIn, zonedToUtc } from '@/lib/dates';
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

  // ---- the change history ----
  await writeHistory(tx, {
    leagueId, today, at, nameOf, u, season: season.id, settings: (league.settings ?? {}) as Row, tagline: league.tagline,
    s1: snake(s1 as unknown as Row), r1, s2, e3: e3.id, g1, g3,
  });
}

async function writeHistory(tx: Tx, h: {
  leagueId: number; today: string; at: (day: string, time: string) => Date; nameOf: (id: number) => string;
  u: DemoContext['users']; season: number; settings: Row; tagline: string | null;
  s1: Row; r1: typeof incidentReports.$inferSelect; s2: typeof suspensions.$inferSelect; e3: number;
  g1: typeof games.$inferSelect; g3: typeof games.$inferSelect;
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

  // the tagline, this morning
  if (h.tagline) {
    // this morning, or an hour ago when the demo is loaded before then
    save(new Date(Math.min(at(today, '08:15').getTime(), Date.now() - 60 * 60_000)), u.leagueAdminId, 'admin', 'office: settings', [{
      table: 'leagues', rowId: String(leagueId), op: 'update', old: { tagline: 'Junior A hockey' }, new: { tagline: h.tagline },
    }]);
  }
  if (rows.length) await tx.insert(auditLog).values(rows);
}
