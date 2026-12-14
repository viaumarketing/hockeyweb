// What needs the league office's attention right now, for the counts in the office menu and the
// dashboard: trades waiting for the league or a team, waiver claims to decide or to make, the next
// playoff round, incident reports, game sheets left unsigned, players of the week or month to
// approve, a live draft and fans watching live.
// One cached read per league (kept a minute, dropped when the league changes).
import 'server-only';
import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import { drafts, games, starPicks, teams, trades, tradeTeams, videoViews, waiverClaims, waivers } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import type { League, SeasonRow } from '@/lib/leagues';
import { openReportCount, pendingSuspensionCount, reviewQueue } from '@/lib/people/discipline';
import type { ActionItem } from './dashboard';
import { crewsWithAwayOfficial } from './officials';
import { playoffState } from './playoffs';
import { problemsByTeam } from './roster-limits';
import { signupsToReview } from '@/lib/registration/counts';

export interface Attention {
  /** trades every team accepted, waiting for the league */
  tradesToApprove: number;
  /** by team: trades waiting for that team's answer */
  tradesToAnswer: Record<number, number>;
  /** waivers whose claims closed with claims waiting */
  claimsToDecide: number;
  /** by team: players on waivers the team may still claim */
  claimable: Record<number, number>;
  openReports: number;
  /** penalties on the review list */
  reviewPenalties: number;
  /** final games of this season left unsigned more than a week (leagues that sign their sheets) */
  unsignedSheets: number;
  /** every series of the last round is over and no champion yet */
  nextRound: boolean;
  /** weeks and months whose players of the week (or month) wait for the league's approval */
  starsToApprove: { week: number; month: number };
  liveDraft: { id: number; name: string; slug: string } | null;
  /** people watching live video now */
  watching: number;
  /** teams over one of the league's roster limits this season, with what they are over (roster-limits.ts) */
  overRosterLimits: { teamId: number; name: string; abbr: string; problems: string[] }[];
  /** automatic suspensions waiting for the office to confirm them (status pending) */
  suspensionsToConfirm: number;
  /** registrations sent (and paid) that the league hasn't decided on (src/lib/registration) */
  registrationsToReview: number;
  /** games of the next two weeks with an official on the crew who marked the day away (officials.ts) */
  officialsAway: number;
}

const UNSIGNED_AFTER_DAYS = 7;

async function compute(league: League, season: SeasonRow | null, now: Date): Promise<Attention> {
  const today = todayIn(league.timezone, now);
  const [approve, answer, decide, open, teamRows, reports, reviews, live, watching, unsigned, signedAny, playoffs, stars] = await Promise.all([
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(trades).where(and(eq(trades.leagueId, league.id), eq(trades.status, 'league'))),
    db.select({ teamId: tradeTeams.teamId, n: sql<number>`count(*)`.mapWith(Number) }).from(tradeTeams).innerJoin(trades, eq(trades.id, tradeTeams.tradeId))
      .where(and(eq(trades.leagueId, league.id), eq(trades.status, 'pending'), eq(tradeTeams.status, 'pending'))).groupBy(tradeTeams.teamId),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(waivers).where(and(
      eq(waivers.leagueId, league.id), inArray(waivers.status, ['on', 'decide']), lte(waivers.clearsAt, now),
      sql`exists (select 1 from ${waiverClaims} c where c.waiver_id = ${waivers.id} and c.status = 'pending')`,
    )),
    db.select({ id: waivers.id, teamId: waivers.teamId, claimed: sql<number[]>`coalesce((select array_agg(c.team_id) from ${waiverClaims} c where c.waiver_id = ${waivers.id}), '{}')` })
      .from(waivers).where(and(eq(waivers.leagueId, league.id), eq(waivers.status, 'on'), gt(waivers.clearsAt, now))),
    db.select({ id: teams.id }).from(teams).where(and(eq(teams.leagueId, league.id), eq(teams.active, true))),
    openReportCount(league.id),
    reviewQueue(league).then(r => r.length).catch(() => 0),
    db.select({ id: drafts.id, name: drafts.name, slug: drafts.slug }).from(drafts).where(and(eq(drafts.leagueId, league.id), eq(drafts.status, 'live'))).limit(1),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(videoViews)
      .where(and(eq(videoViews.leagueId, league.id), eq(videoViews.kind, 'live'), gte(videoViews.lastPingAt, new Date(now.getTime() - 2 * 60_000)))),
    season ? db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(games).where(and(
      eq(games.seasonId, season.id), eq(games.status, 'final'), isNull(games.officialAt),
      lt(games.date, addDays(today, -UNSIGNED_AFTER_DAYS)), gte(games.date, addDays(today, -120)),
    )) : [],
    season ? db.select({ id: games.id }).from(games).where(and(eq(games.seasonId, season.id), isNotNull(games.officialAt))).limit(1) : [],
    season ? playoffState(league, season).catch(() => null) : null,
    db.selectDistinct({ period: starPicks.period, start: starPicks.startsOn }).from(starPicks)
      .where(and(eq(starPicks.leagueId, league.id), isNull(starPicks.approvedAt), isNotNull(starPicks.playerId), gte(starPicks.endsOn, addDays(today, -60)))),
  ]);
  // the roster limits and the automatic suspensions
  const [overLimits, suspensionsToConfirm] = await Promise.all([
    season ? problemsByTeam(league, season).catch(() => new Map<number, never[]>()) : new Map<number, never[]>(),
    pendingSuspensionCount(league.id).catch(() => 0),
  ]);
  const overNames = overLimits.size
    ? await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams)
      .where(and(eq(teams.leagueId, league.id), inArray(teams.id, [...overLimits.keys()])))
    : [];
  const overRosterLimits = overNames.map(t => ({
    teamId: t.id, name: `${t.city || ''} ${t.name}`.trim(), abbr: t.abbr || t.name, problems: (overLimits.get(t.id) ?? []).map(p => p.message),
  })).sort((x, y) => x.name.localeCompare(y.name));
  const claimable: Record<number, number> = {};
  for (const w of open) {
    for (const t of teamRows) if (t.id !== w.teamId && !(w.claimed ?? []).includes(t.id)) claimable[t.id] = (claimable[t.id] ?? 0) + 1;
  }
  return {
    tradesToApprove: approve[0]?.n ?? 0,
    tradesToAnswer: Object.fromEntries(answer.map(r => [r.teamId, r.n])),
    claimsToDecide: decide[0]?.n ?? 0,
    claimable,
    openReports: reports,
    reviewPenalties: reviews,
    unsignedSheets: signedAny.length ? unsigned[0]?.n ?? 0 : 0,
    nextRound: !!playoffs && playoffs.started && playoffs.roundDone && !playoffs.champion,
    starsToApprove: {
      week: league.settings?.stars?.week === false ? 0 : stars.filter(r => r.period === 'week').length,
      month: league.settings?.stars?.month === false ? 0 : stars.filter(r => r.period === 'month').length,
    },
    liveDraft: live[0] ?? null,
    watching: watching[0]?.n ?? 0,
    overRosterLimits,
    suspensionsToConfirm,
    registrationsToReview: await signupsToReview(league.id).catch(() => 0),
    officialsAway: await crewsWithAwayOfficial(league.id, today).catch(() => 0),
  };
}

/** The league's counts, one cheap cached read per page load. */
export function officeAttention(league: League, season: SeasonRow | null): Promise<Attention> {
  return cached(`office:attention:${league.id}:${season?.id ?? 0}`, [scopes.league(league.id), scopes.results(league.id)], () => compute(league, season, new Date()), 60_000);
}

export interface Who {
  isAdmin: boolean;
  isScorekeeper: boolean;
  teamIds: number[];
}

const sum = (ids: number[], by: Record<number, number>) => ids.reduce((n, id) => n + (by[id] ?? 0), 0);

/** The counts on the office menu, by the menu item's path (movement, playoffs, discipline...). */
export function officeBadges(a: Attention, who: Who): Record<string, string | number> {
  const b: Record<string, string | number> = {};
  const movement = who.isAdmin ? a.tradesToApprove + a.claimsToDecide : sum(who.teamIds, a.tradesToAnswer) + sum(who.teamIds, a.claimable);
  if (movement) b.movement = movement;
  if (who.isAdmin) {
    if (a.nextRound) b.playoffs = '!';
    if (a.openReports + a.reviewPenalties) b.discipline = a.openReports + a.reviewPenalties;
    if (a.starsToApprove.week + a.starsToApprove.month) b.awards = a.starsToApprove.week + a.starsToApprove.month;
    if (a.suspensionsToConfirm) b.discipline = Number(b.discipline ?? 0) + a.suspensionsToConfirm;
    if (a.registrationsToReview) b.registration = a.registrationsToReview;
  }
  if ((who.isAdmin || who.isScorekeeper) && a.unsignedSheets) b.games = a.unsignedSheets;
  if ((who.isAdmin || who.isScorekeeper) && a.officialsAway) b.officials = a.officialsAway;
  if (a.liveDraft) b.drafts = 'Live';
  return b;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The dashboard's "needs attention" items these counts make (penalties to review are there already). */
export function attentionItems(a: Attention, who: Who, base: string): ActionItem[] {
  const items: ActionItem[] = [];
  if (who.isAdmin && a.tradesToApprove) {
    items.push({ key: 'trades', tone: 'warning', count: a.tradesToApprove, href: `${base}/movement`,
      title: `${plural(a.tradesToApprove, 'trade')} to approve`, detail: 'Every team in them has accepted: approve or turn them down.' });
  }
  const answer = sum(who.teamIds, a.tradesToAnswer);
  if (!who.isAdmin && answer) {
    items.push({ key: 'trades-answer', tone: 'warning', count: answer, href: `${base}/movement`,
      title: `${plural(answer, 'trade')} waiting for your answer`, detail: 'Accept or turn down what another team proposed.' });
  }
  if (who.isAdmin && a.claimsToDecide) {
    items.push({ key: 'claims', tone: 'warning', count: a.claimsToDecide, href: `${base}/movement`,
      title: `${plural(a.claimsToDecide, 'waiver claim')} to decide`, detail: 'Claims have closed: approve one, in waiver order, or turn them down.' });
  }
  const claimable = sum(who.teamIds, a.claimable);
  if (!who.isAdmin && claimable) {
    items.push({ key: 'waivers', tone: 'info', count: claimable, href: `${base}/movement`,
      title: `${plural(claimable, 'player')} on waivers`, detail: 'Your team can still put in a claim.' });
  }
  if (who.isAdmin && a.nextRound) {
    items.push({ key: 'round', tone: 'info', count: 1, href: `${base}/playoffs`, title: 'The next playoff round is ready', detail: 'Every series of this round is over: set up the next one.' });
  }
  if (who.isAdmin && a.openReports) {
    items.push({ key: 'reports', tone: 'warning', count: a.openReports, href: `${base}/discipline`,
      title: `${plural(a.openReports, 'incident report')} to decide`, detail: 'Read them and decide: a suspension, a warning or nothing more.' });
  }
  if ((who.isAdmin || who.isScorekeeper) && a.unsignedSheets) {
    items.push({ key: 'unsigned', tone: 'warning', count: a.unsignedSheets, href: `${base}/games?status=unsigned`,
      title: `${plural(a.unsignedSheets, 'game sheet')} not signed`, detail: `Final for more than ${UNSIGNED_AFTER_DAYS} days and still waiting for the sign-off.` });
  }
  if ((who.isAdmin || who.isScorekeeper) && a.officialsAway) {
    items.push({ key: 'officials-away', tone: 'warning', count: a.officialsAway, href: `${base}/officials/availability`,
      title: `${plural(a.officialsAway, 'crew')} with an official who’s away`, detail: 'In the next two weeks, an official on these crews marked the day as one they can’t work: find a replacement.' });
  }
  for (const period of ['week', 'month'] as const) {
    const n = a.starsToApprove[period];
    if (!who.isAdmin || !n) continue;
    items.push({ key: `stars-${period}`, tone: 'info', count: n, href: `${base}/awards/stars${period === 'month' ? '?period=month' : ''}`,
      title: n === 1 ? `Players of the ${period} to approve` : `Players of the ${period} to approve: ${n} ${period}s`,
      detail: 'The stats picked them: check them, swap any you like, and approve them for the site.' });
  }
  if (who.isAdmin && a.suspensionsToConfirm) {
    items.push({ key: 'auto-suspensions', tone: 'warning', count: a.suspensionsToConfirm, href: `${base}/discipline/suspensions`,
      title: 'Automatic suspensions to confirm', detail: 'A rule suspended these players: confirm or dismiss each one. Until then they may play.' });
  }
  if (who.isAdmin && a.registrationsToReview) {
    items.push({ key: 'registrations', tone: 'warning', count: a.registrationsToReview, href: `${base}/registration`,
      title: 'Registrations to review', detail: 'People registered on the website: approve each one, put them on the waiting list, or decline.' });
  }
  // a team manager: their own teams
  const overTeams = who.isAdmin ? a.overRosterLimits : a.overRosterLimits.filter(t => who.teamIds.includes(t.teamId));
  if (overTeams.length) {
    items.push({ key: 'roster-limits', tone: 'warning', count: overTeams.length,
      href: overTeams.length === 1 ? `${base}/teams/${overTeams[0].teamId}/roster` : `${base}/teams`,
      title: 'Teams over a roster limit',
      detail: overTeams.map(t => `${t.abbr}: ${t.problems.join(', ')}`).join(' · ') });
  }
  if (a.liveDraft) {
    items.push({ key: 'draft', tone: 'info', count: 1, href: `${base}/drafts`, title: `${a.liveDraft.name} is live`, detail: 'The draft is on now.' });
  }
  if (who.isAdmin && a.watching) {
    items.push({ key: 'watching', tone: 'info', count: a.watching, href: `${base}/video`,
      title: `${plural(a.watching, 'fan')} watching live`, detail: 'On the league’s live video right now.' });
  }
  return items;
}
