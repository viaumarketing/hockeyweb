// What the office dashboard shows: today's games, what needs doing, the season so far and the
// latest changes. Team managers see their own teams' games and rosters only.
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  auditLog, gameEvents, gameOfficials, games, news, officials, penaltyReviews, players, rosterEntries, suspensions,
} from '@/db/schema';
import { addDays, todayIn } from '@/lib/dates';
import { needsReview, penaltyRules } from '@/lib/hockey/penalties';
import { scheduleFor, seasonTeamList, type ScheduleGame } from '@/lib/hockey/queries';
import type { SeasonRow } from '@/lib/leagues';
import type { Office } from './context';
import { teamGamesWhere } from './games';

export interface ActionItem {
  key: string;
  tone: 'danger' | 'warning' | 'info';
  title: string;
  detail: string;
  href: string;
  count: number;
}

export interface Change {
  txId: number | null;
  at: Date;
  who: string;
  role: string | null;
  via: string | null;
  what: string;
}

const NOUNS: Record<string, [string, string]> = {
  games: ['game', 'games'], game_events: ['scoresheet entry', 'scoresheet entries'], teams: ['team', 'teams'], players: ['player', 'players'],
  roster_entries: ['roster entry', 'roster entries'], roster_moves: ['roster move', 'roster moves'], seasons: ['season', 'seasons'],
  divisions: ['division', 'divisions'], season_teams: ['season alignment', 'season alignments'], venues: ['venue', 'venues'],
  officials: ['official', 'officials'], game_officials: ['crew assignment', 'crew assignments'], playoff_series: ['playoff series', 'playoff series'],
  playoff_teams: ['playoff seed', 'playoff seeds'], home_dates: ['home date', 'home dates'], news: ['story', 'stories'], staff: ['staff member', 'staff'],
  sponsors: ['sponsor', 'sponsors'], suspensions: ['suspension', 'suspensions'], leagues: ['league setting', 'league settings'],
  league_members: ['staff role', 'staff roles'], game_lineups: ['lineup entry', 'lineup entries'], game_shots: ['shot count', 'shot counts'],
  penalty_reviews: ['penalty review', 'penalty reviews'], incident_reports: ['incident report', 'incident reports'],
  suspension_moves: ['suspension update', 'suspension updates'], media_files: ['media file', 'media files'], recaps: ['recap', 'recaps'],
  cameras: ['camera', 'cameras'], videos: ['video', 'videos'], award_types: ['award', 'awards'], awards: ['award winner', 'award winners'],
  trades: ['trade', 'trades'], trade_teams: ['trade detail', 'trade details'], trade_items: ['trade detail', 'trade details'],
  waivers: ['waiver', 'waivers'], waiver_claims: ['waiver claim', 'waiver claims'], player_lists: ['list', 'lists'], list_entries: ['list entry', 'list entries'],
  drafts: ['draft', 'drafts'], draft_picks: ['draft pick', 'draft picks'], draft_order: ['draft slot', 'draft slots'], draft_prospects: ['prospect', 'prospects'],
  packages: ['package', 'packages'], package_prices: ['price', 'prices'], package_leagues: ['package league', 'package leagues'],
  purchases: ['purchase', 'purchases'], payments: ['payment', 'payments'], penalty_classes: ['penalty class', 'penalty classes'],
  penalty_types: ['penalty type', 'penalty types'], game_signoffs: ['sign-off', 'sign-offs'], shootout_attempts: ['shootout attempt', 'shootout attempts'],
  goal_on_ice: ['on-ice entry', 'on-ice entries'], game_player_stats: ['player stat line', 'player stat lines'], league_domains: ['domain', 'domains'],
};

/** "a penalty review" / "an incident report" */
const withArticle = (noun: string) => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
const VERB: Record<string, string> = { insert: 'added', update: 'changed', delete: 'removed' };

/** "changed 2 games and added a player" from the rows of one save. */
export function describeChange(rows: { tableName: string; op: string }[]): string {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(`${r.op}|${r.tableName}`, (counts.get(`${r.op}|${r.tableName}`) || 0) + 1);
  const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => {
    const [op, table] = k.split('|');
    const plural = table.replace(/_/g, ' ');
    const [one, many] = NOUNS[table] || [plural.replace(/ies$/, 'y').replace(/(?<!s)s$/, ''), plural];
    return `${VERB[op] || op} ${n === 1 ? withArticle(one) : `${n} ${many}`}`;
  });
  const extra = counts.size > 3 ? ' and more' : '';
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}${extra}` : `${parts[0] || 'saved'}${extra}`;
}

/** The latest saves in the league (or about one game), newest first. */
export async function recentChanges(leagueId: number, limit = 8, about: { gameId?: number } = {}): Promise<Change[]> {
  const rows = await db.select({
    txId: auditLog.txId, at: auditLog.at, actorName: auditLog.actorName, actorRole: auditLog.actorRole, via: auditLog.via, tableName: auditLog.tableName, op: auditLog.op,
  }).from(auditLog)
    .where(and(eq(auditLog.leagueId, leagueId), about.gameId ? eq(auditLog.gameId, about.gameId) : undefined))
    .orderBy(desc(auditLog.id)).limit(300);
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = r.txId != null ? String(r.txId) : `${r.at.getTime()}:${r.actorName}`;
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  return [...groups.values()].slice(0, limit).map(list => ({
    txId: list[0].txId, at: list[0].at, who: list[0].actorName || 'The platform', role: list[0].actorRole, via: list[0].via?.replace(/^office: /, '') || null,
    what: describeChange(list),
  }));
}

export interface Dashboard {
  today: string;
  todayGames: ScheduleGame[];
  next: ScheduleGame[];
  items: ActionItem[];
  summary: { teams: number; players: number; played: number; remaining: number; live: number; postponed: number } | null;
}

export async function dashboardData(o: Office, season: SeasonRow | null): Promise<Dashboard> {
  const today = todayIn(o.league.timezone);
  const mineOnly = !o.isAdmin && !o.isScorekeeper && !o.isEditor;
  const teamFilter = (list: ScheduleGame[]) => (mineOnly ? list.filter(g => o.teamIds.includes(g.homeTeamId) || o.teamIds.includes(g.awayTeamId)) : list);
  if (!season) return { today, todayGames: [], next: [], items: [], summary: null };

  const [todayList, upcoming] = await Promise.all([
    scheduleFor(o.league, season.id, { from: today, to: today }),
    scheduleFor(o.league, season.id, { from: addDays(today, 1), to: addDays(today, 10), status: 'scheduled', limit: 40 }),
  ]);
  const todayGames = teamFilter(todayList);
  const next = teamFilter(upcoming).slice(0, 6);
  const items: ActionItem[] = [];
  const base = o.base;
  const teamWhere = mineOnly ? teamGamesWhere(o.teamIds) : undefined;

  // games that should have a result by now
  const late = await db.select({ id: games.id }).from(games).where(and(
    eq(games.seasonId, season.id), inArray(games.status, ['scheduled', 'live']), eq(games.autoCancelled, false),
    or(lt(games.date, today), and(eq(games.date, today), sql`${games.time} is not null`, sql`${games.startsAt} < now() - interval '3 hours'`)),
    teamWhere,
  )).orderBy(asc(games.date)).limit(100);
  if (late.length) {
    items.push({
      key: 'late', tone: 'danger', count: late.length, href: `${base}/games?view=late`,
      title: `${late.length} game${late.length === 1 ? '' : 's'} without a final score`,
      detail: 'Their start time has passed. Score them, or postpone or cancel them.',
    });
  }

  if (o.isScorekeeper) {
    const [hasOfficials] = await db.select({ n: count() }).from(officials).where(and(eq(officials.leagueId, o.league.id), eq(officials.active, true)));
    if (Number(hasOfficials?.n) > 0) {
      const [noCrew] = await db.select({ n: count() }).from(games).where(and(
        eq(games.seasonId, season.id), eq(games.status, 'scheduled'), eq(games.autoCancelled, false), gte(games.date, today), lte(games.date, addDays(today, 7)),
        sql`not exists (select 1 from ${gameOfficials} where ${gameOfficials.gameId} = ${games.id})`,
      ));
      const n = Number(noCrew?.n ?? 0);
      if (n) {
        items.push({
          key: 'crews', tone: 'warning', count: n, href: `${base}/officials/assign`,
          title: `${n} game${n === 1 ? '' : 's'} this week without officials`, detail: 'Assign crews, or let the office suggest them.',
        });
      }
    }
  }

  if (o.isAdmin || o.teamIds.length) {
    const teamsIn = (await seasonTeamList(o.league.id, season.id)).filter(t => t.active && (o.isAdmin || o.teamIds.includes(t.id)));
    if (teamsIn.length) {
      const goalieRows = await db.select({ teamId: rosterEntries.teamId, n: count() }).from(rosterEntries)
        .innerJoin(players, eq(players.id, rosterEntries.playerId))
        .where(and(eq(rosterEntries.seasonId, season.id), eq(players.position, 'G'), inArray(rosterEntries.status, ['active', 'ap']), inArray(rosterEntries.teamId, teamsIn.map(t => t.id))))
        .groupBy(rosterEntries.teamId);
      const have = new Map(goalieRows.map(r => [r.teamId, Number(r.n)]));
      const short = teamsIn.filter(t => (have.get(t.id) || 0) < 2);
      if (short.length) {
        items.push({
          key: 'goalies', tone: 'warning', count: short.length,
          href: short.length === 1 ? `${base}/teams/${short[0].id}/roster` : `${base}/teams`,
          title: short.length === 1 ? `${short[0].city} ${short[0].name} have fewer than two goalies` : `${short.length} rosters have fewer than two goalies`,
          detail: short.length === 1 ? `${have.get(short[0].id) || 0} active goalie on the roster.` : short.map(t => t.abbr || t.name).join(', '),
        });
      }
    }
  }

  if (o.isAdmin) {
    const rules = await penaltyRules(o.league.id);
    const pens = await db.select({ id: gameEvents.id, penaltyClassId: gameEvents.penaltyClassId, pim: gameEvents.pim, infraction: gameEvents.infraction })
      .from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
      .leftJoin(penaltyReviews, eq(penaltyReviews.eventId, gameEvents.id))
      .where(and(eq(games.seasonId, season.id), eq(gameEvents.type, 'penalty'), isNull(penaltyReviews.eventId),
        sql`not exists (select 1 from ${suspensions} where ${suspensions.eventId} = ${gameEvents.id})`))
      .limit(500);
    const pending = pens.filter(p => needsReview(rules, p)).length;
    if (pending) {
      items.push({
        key: 'reviews', tone: 'warning', count: pending, href: `${base}/discipline`,
        title: `${pending} penalt${pending === 1 ? 'y' : 'ies'} to review`, detail: 'Decide whether each needs a suspension.',
      });
    }
  }

  if (o.isEditor) {
    const [drafts] = await db.select({ n: count() }).from(news).where(and(eq(news.leagueId, o.league.id), eq(news.kind, 'recap'), eq(news.status, 'draft')));
    const n = Number(drafts?.n ?? 0);
    if (n) {
      items.push({
        key: 'recaps', tone: 'info', count: n, href: `${base}/news`,
        title: `${n} game recap${n === 1 ? '' : 's'} waiting`, detail: 'Read them over and publish them.',
      });
    }
  }

  let summary: Dashboard['summary'] = null;
  if (!mineOnly) {
    const [teamsIn, [rostered], [counts]] = await Promise.all([
      seasonTeamList(o.league.id, season.id),
      db.select({ n: sql<number>`count(distinct ${rosterEntries.playerId})` }).from(rosterEntries)
        .where(and(eq(rosterEntries.seasonId, season.id), notInArray(rosterEntries.status, ['released', 'traded']))),
      db.select({
        played: sql<number>`count(*) filter (where ${games.status} = 'final')`,
        remaining: sql<number>`count(*) filter (where ${games.status} = 'scheduled' and not ${games.autoCancelled})`,
        live: sql<number>`count(*) filter (where ${games.status} = 'live')`,
        postponed: sql<number>`count(*) filter (where ${games.status} = 'postponed')`,
      }).from(games).where(and(eq(games.seasonId, season.id), ne(games.gameType, 'exhibition'))),
    ]);
    summary = {
      teams: teamsIn.filter(t => t.active).length, players: Number(rostered?.n ?? 0), played: Number(counts?.played ?? 0),
      remaining: Number(counts?.remaining ?? 0), live: Number(counts?.live ?? 0), postponed: Number(counts?.postponed ?? 0),
    };
    if (summary.postponed) {
      items.push({
        key: 'postponed', tone: 'info', count: summary.postponed, href: `${base}/games?status=postponed`,
        title: `${summary.postponed} postponed game${summary.postponed === 1 ? '' : 's'} to reschedule`, detail: 'Give them a new date.',
      });
    }
  }
  return { today, todayGames, next, items, summary };
}
