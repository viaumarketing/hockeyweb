// Automatic suspensions: when a game is final (and again when its result is made official), each of
// its penalties with a player is counted against the league's rules (suspension_rules): the player's
// matching penalties this season, every game type, in game order. A penalty that reaches a rule's
// count brings a suspension, once per rule and penalty: served from the day after the game, or
// waiting for the office to confirm it (status pending, not on the site, the player may play) when
// the rule says so. The league's admins hear about each one; the team's managers hear when one
// starts, since they must not dress the player. A job in src/server/tasks/people.ts runs it. The
// counting and the words are in suspension-rules.ts.
import 'server-only';
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { inTx } from '@/db/actor';
import { gameEvents, games, leagues, penaltyClasses, players, suspensionRules, suspensions, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { addDays, formatDay, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { getLeagueById, type League } from '@/lib/leagues';
import { getSuspension } from './discipline';
import { adminsOf, leagueStaff, managersOf, toStaff } from './staff-alerts';
import { ordinal, pickRule, ruleSentence, ruleWhat, type PenaltyFacts } from './suspension-rules';

export type SuspensionRule = typeof suspensionRules.$inferSelect;

// one run per game at a time (the final-game job and the official-result sweep can meet)
const LOCK = 730_194_713;

export interface AppliedRules {
  /** the suspensions made */
  created: number[];
  /** suspensions waiting for the office whose penalty was taken off the game sheet, removed */
  removed: number;
}

interface Made {
  id: number;
  rule: SuspensionRule;
  n: number;
  pending: boolean;
  playerName: string;
  teamId: number;
  className: string | null;
}

/** The league's rules in their order (turned-off ones too, for the office's page). */
export function leagueRules(leagueId: number): Promise<SuspensionRule[]> {
  return db.select().from(suspensionRules).where(eq(suspensionRules.leagueId, leagueId))
    .orderBy(asc(suspensionRules.sortOrder), asc(suspensionRules.id));
}

/**
 * Count a final game's penalties against the league's rules and make the suspensions they bring.
 * Safe to run again: a penalty that has a suspension already (automatic or not) gets no other.
 * A rule never reaches back: it counts the penalties of games played from the day it was made.
 */
export async function applySuspensionRules(gameId: number): Promise<AppliedRules> {
  const [g] = await db.select({
    id: games.id, leagueId: games.leagueId, seasonId: games.seasonId, status: games.status, date: games.date, time: games.time,
    homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(games).where(eq(games.id, gameId)).limit(1);
  if (!g || g.status !== 'final') return { created: [], removed: 0 };
  const league = await getLeagueById(g.leagueId);
  if (!league) return { created: [], removed: 0 };
  const rules = (await leagueRules(g.leagueId)).filter(r => r.active && todayIn(league.timezone, r.createdAt) <= g.date);

  const out = await inTx(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK}, ${g.id})`);
    // waiting for the office, and its penalty is gone from the game sheet: it was never in effect
    const removed = await tx.delete(suspensions).where(and(
      eq(suspensions.leagueId, g.leagueId), eq(suspensions.gameId, g.id), isNotNull(suspensions.ruleId), isNull(suspensions.eventId), eq(suspensions.status, 'pending'),
    )).returning({ id: suspensions.id });
    const made: Made[] = [];
    if (!rules.length) return { removed: removed.length, made };
    const pens = await tx.select({
      id: gameEvents.id, playerId: gameEvents.playerId, teamId: gameEvents.teamId, penaltyClassId: gameEvents.penaltyClassId,
      infraction: gameEvents.infraction, period: gameEvents.period, elapsed: gameEvents.elapsed, first: players.firstName, last: players.lastName,
    }).from(gameEvents).innerJoin(players, eq(players.id, gameEvents.playerId))
      .where(and(eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'penalty'), isNotNull(gameEvents.playerId)));
    if (!pens.length) return { removed: removed.length, made };
    // one query at a time: a transaction has one connection
    const season = await tx.select({
      id: gameEvents.id, playerId: gameEvents.playerId, penaltyClassId: gameEvents.penaltyClassId, infraction: gameEvents.infraction,
      gameId: gameEvents.gameId, date: games.date, time: games.time, period: gameEvents.period, elapsed: gameEvents.elapsed,
    }).from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
      .where(and(
        eq(games.leagueId, g.leagueId), eq(games.seasonId, g.seasonId), eq(games.status, 'final'), eq(gameEvents.type, 'penalty'),
        inArray(gameEvents.playerId, [...new Set(pens.map(p => p.playerId!))]),
      ));
    const handled = await tx.select({ eventId: suspensions.eventId }).from(suspensions)
      .where(and(eq(suspensions.leagueId, g.leagueId), inArray(suspensions.eventId, pens.map(p => p.id))));
    const classes = await tx.select({ id: penaltyClasses.id, name: penaltyClasses.name }).from(penaltyClasses).where(eq(penaltyClasses.leagueId, g.leagueId));
    const done = new Set(handled.map(h => h.eventId));
    const className = (id: number | null) => (id ? classes.find(c => c.id === id)?.name ?? null : null);
    for (const p of pens) {
      if (done.has(p.id)) continue;
      const facts: PenaltyFacts = { ...p, gameId: g.id, date: g.date, time: g.time };
      const pick = pickRule(facts, rules, season as PenaltyFacts[]);
      if (!pick) continue;
      const pending = pick.rule.review;
      const playerName = `${p.first} ${p.last}`.trim();
      const [row] = await tx.insert(suspensions).values({
        leagueId: g.leagueId, seasonId: g.seasonId, personType: 'player', playerId: p.playerId, personName: playerName, teamId: p.teamId,
        gameId: g.id, eventId: p.id, infraction: p.infraction || className(p.penaltyClassId) || pick.rule.name,
        kind: pick.kind, games: pick.games, startDate: addDays(g.date, 1), status: pending ? 'pending' : 'active', public: !pending,
        ruleId: pick.rule.id, notes: `Automatic: ${pick.rule.name}`,
      }).onConflictDoNothing().returning({ id: suspensions.id });
      if (row) made.push({ id: row.id, rule: pick.rule, n: pick.n, pending, playerName, teamId: p.teamId, className: className(pick.rule.penaltyClassId) });
    }
    return { removed: removed.length, made };
  });

  if (out.made.length || out.removed) invalidateLeague(g.leagueId);
  if (out.made.length && league.status === 'active') {
    try {
      await tellAdmins(league, g, out.made);
      for (const m of out.made) if (!m.pending) await tellManagers(league, m.id);
    } catch (err) {
      console.error(`[auto-suspensions] alerts for game ${g.id} failed:`, (err as Error).message);
    }
  }
  return { created: out.made.map(m => m.id), removed: out.removed };
}

/** Games of leagues with rules whose result was made official in the last minutes (the referee's signature, or the office). */
export async function recentlyOfficialGames(now: Date = new Date(), minutes = 15): Promise<number[]> {
  const rows = await db.select({ id: games.id }).from(games)
    .innerJoin(leagues, eq(leagues.id, games.leagueId))
    .where(and(
      eq(games.status, 'final'), gte(games.officialAt, new Date(now.getTime() - minutes * 60_000)), eq(leagues.status, 'active'),
      sql`exists (select 1 from ${suspensionRules} r where r.league_id = ${games.leagueId} and r.active)`,
    ));
  return rows.map(r => r.id);
}

/**
 * The first day a suspension the office confirms counts from: its own first day, or today if that
 * has passed (games played while it waited don't count: the player could play them), or tomorrow
 * when the team already played today.
 */
export async function confirmedStart(leagueId: number, timezone: string, teamId: number, startDate: string, now: Date | number = Date.now()): Promise<string> {
  const today = todayIn(timezone, now);
  if (startDate > today) return startDate;
  const [played] = await db.select({ id: games.id }).from(games).where(and(
    eq(games.leagueId, leagueId), eq(games.date, today), inArray(games.status, ['live', 'final']),
    sql`(${games.homeTeamId} = ${teamId} or ${games.awayTeamId} = ${teamId})`,
  )).limit(1);
  return played ? addDays(today, 1) : today;
}

// ---------------------------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lengthOf = (s: { kind: string; games: number | null; endDate?: string | null }) => (s.kind === 'games' ? plural(s.games ?? 0, 'game')
  : s.kind === 'date' && s.endDate ? `until ${formatDay(s.endDate, 'medium')}` : 'until the league lifts it');
const suspensionUrl = (slug: string, id: number) => `${env.appUrl}/office/${slug}/discipline/suspensions/${id}`;

async function teamNames(leagueId: number) {
  const rows = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(eq(teams.leagueId, leagueId));
  const m = new Map(rows.map(t => [t.id, t]));
  return {
    full: (id: number) => { const t = m.get(id); return t ? `${t.city || ''} ${t.name}`.trim() : 'a team'; },
    abbr: (id: number) => { const t = m.get(id); return t ? t.abbr || t.name : '?'; },
  };
}

/** The league's admins hear about each suspension a rule made: to confirm, or in effect already. */
async function tellAdmins(league: League, g: { id: number; date: string; homeTeamId: number; awayTeamId: number }, made: Made[]): Promise<void> {
  const admins = adminsOf(await leagueStaff(league.id));
  if (!admins.length) return;
  const t = await teamNames(league.id);
  for (const m of made) {
    const s = await getSuspension(league.id, m.id);
    if (!s) continue;
    const len = lengthOf(s);
    const who = `${m.playerName} (${t.abbr(m.teamId)})`;
    await toStaff(admins, {
      key: `auto-susp:${m.id}`, kind: 'office-auto-suspension', leagueId: league.id, gameId: g.id,
      subject: m.pending ? `Suspension to confirm: ${who}, ${len}` : `Automatic suspension: ${who}, ${len}`,
      heading: m.pending ? 'An automatic suspension waits for you' : `${m.playerName} is suspended automatically`,
      lines: [
        `${m.playerName} (${t.full(m.teamId)}) got the season’s ${ordinal(m.n)} ${ruleWhat(m.rule, m.className)} in ${t.abbr(g.awayTeamId)} at ${t.abbr(g.homeTeamId)}, ${formatDay(g.date, 'medium')}.`,
        `${m.rule.name}: ${ruleSentence(m.rule, m.className)}.`,
        m.pending
          ? 'Confirm it to put it in effect and on the league site, or dismiss it. Until then the player may play.'
          : `It is in effect from ${formatDay(s.startDate, 'medium')} and shows on the league site. Change, lift or rescind it in the office.`,
      ],
      button: { label: m.pending ? 'Confirm or dismiss' : 'See the suspension', url: suspensionUrl(league.slug, m.id) },
      push: { title: m.pending ? 'Suspension to confirm' : 'Automatic suspension', body: `${who}: ${len}` },
    });
  }
}

/**
 * A suspension starts: the managers of the team serving it hear that the player can't dress, once
 * (the office alert sweep uses the same key, so nobody hears it twice). notTo: whoever started it.
 */
export async function tellManagers(league: Pick<League, 'id' | 'slug' | 'name' | 'status'>, suspensionId: number, notTo: (number | null | undefined)[] = []): Promise<boolean> {
  if (league.status !== 'active') return false;
  const s = await getSuspension(league.id, suspensionId);
  if (!s || s.status !== 'active' || !s.current) return false;
  const managers = managersOf(await leagueStaff(league.id), [s.servingTeamId]);
  if (!managers.length) return false;
  const t = await teamNames(league.id);
  const next = s.covered.find(c => !c.served);
  const [ng] = next ? await db.select({ home: games.homeTeamId, away: games.awayTeamId }).from(games).where(eq(games.id, next.id)).limit(1) : [];
  const first = s.personName.split(' ')[0] || s.personName;
  const len = lengthOf(s);
  return toStaff(managers, {
    key: `susp:${s.id}`, kind: 'office-suspension', leagueId: league.id, gameId: s.gameId,
    subject: `${s.personName} is suspended: ${len}`,
    heading: `Don’t dress ${s.personName}`,
    lines: [
      `The ${league.name} suspended ${s.personName} (${t.full(s.servingTeamId)}): ${len}, for ${s.infraction}.`,
      next && ng ? `${first} can’t play until it is served, starting with ${t.abbr(ng.away)} at ${t.abbr(ng.home)}, ${formatDay(next.date, 'medium')}.` : `${first} can’t play until it is served.`,
      'The games are counted from the schedule; the game sheets and rosters show who can’t play.',
    ],
    button: { label: 'See the suspension', url: suspensionUrl(league.slug, s.id) },
    push: { title: `${s.personName} is suspended`, body: `${len}: don’t dress ${first}.` },
  }, notTo);
}
