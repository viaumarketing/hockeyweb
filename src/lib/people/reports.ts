// Incident reports: a referee's or linesman's account of something that happened in a game, for
// the league's discipline review. They are filed from the scoring console (the officials write on
// the scorekeeper's tablet, any console that can score the game) or from the office; both go
// through fileIncidentReport, and the league's admins get an email about each one
// (queueIncidentAlert). Deciding on a report stays in the office (discipline/actions.ts).
import 'server-only';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import {
  alertsSent, gameEvents, gameLineups, gameOfficials, games, incidentReports, leagueMembers, leagues, officials, players,
  rosterEntries, staff, teams, users,
} from '@/db/schema';
import type { AlertPrefs } from '@/db/schema/types';
import { addDays, formatDay, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { defineJob, enqueue } from '@/lib/jobs';
import { sendMail } from '@/lib/mail';
import { fold } from '@/lib/text';
import type { ConsoleReport } from '@/lib/scoring/types';
import { REPORT_KINDS } from './suspensions';

/** A report that can't be filed as it is: the message, and the form field it is about. */
export class ReportError extends Error {
  field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = 'ReportError';
    this.field = field;
  }
}

export interface ReportInput {
  gameId: number;
  /** one of REPORT_KINDS */
  kind: string;
  /** what happened, in the official's words */
  body: string;
  /** who wrote it: an official of the league, or a name (matched to the game's crew when it can be) */
  officialId?: number | null;
  reporter?: string | null;
  /** who it is about: a player or staff member of either team, a team, or someone named */
  teamId?: number | null;
  playerId?: number | null;
  staffId?: number | null;
  personName?: string | null;
  /** the penalty it is about (left out when it is not one of the game's penalties) */
  eventId?: number | null;
  /** the account filing it */
  createdBy: number | null;
}

const oneLine = (v: string | null | undefined, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const sameName = (a: string, b: string) => fold(a).replace(/\s+/g, ' ').trim() === fold(b).replace(/\s+/g, ' ').trim();

/**
 * File a report about a game (live or final) of the league, checked against the game: the team is
 * one of its two, the player dressed or is on either roster, the staff member is with either team.
 * Run it in the caller's transaction (withActor), so the change history names who filed it.
 */
export async function fileIncidentReport(ex: Executor, leagueId: number, r: ReportInput): Promise<number> {
  const [g] = r.gameId
    ? await ex.select().from(games).where(and(eq(games.id, r.gameId), eq(games.leagueId, leagueId))).limit(1)
    : [];
  if (!g) throw new ReportError('Pick the game.', 'gameId');
  if (g.status !== 'live' && g.status !== 'final') throw new ReportError('A report is written once the game has started.', 'gameId');
  const both = [g.homeTeamId, g.awayTeamId];

  const kind = oneLine(r.kind, 60);
  if (!REPORT_KINDS.includes(kind)) throw new ReportError('Pick what it is about.', 'kind');
  const body = String(r.body ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 10_000);
  if (!body) throw new ReportError('Write what happened.', 'body');

  // who it is about
  let teamId = r.teamId ?? null;
  if (teamId && !both.includes(teamId)) throw new ReportError('Pick one of the two teams of the game.', 'teamId');
  let playerId: number | null = null;
  let staffId: number | null = null;
  let personName = oneLine(r.personName, 80) || null;
  if (r.playerId) {
    const [p] = await ex.select({ id: players.id, first: players.firstName, last: players.lastName }).from(players)
      .where(and(eq(players.id, r.playerId), eq(players.leagueId, leagueId))).limit(1);
    if (!p) throw new ReportError('That player isn’t in this league.', 'person');
    const [dressed] = await ex.select({ teamId: gameLineups.teamId }).from(gameLineups)
      .where(and(eq(gameLineups.gameId, g.id), eq(gameLineups.playerId, p.id))).limit(1);
    const rostered = dressed ? [] : await ex.select({ teamId: rosterEntries.teamId }).from(rosterEntries)
      .where(and(eq(rosterEntries.seasonId, g.seasonId), eq(rosterEntries.playerId, p.id), inArray(rosterEntries.teamId, both)))
      .orderBy(desc(rosterEntries.id));
    const playerTeam = dressed?.teamId ?? (rostered.find(x => x.teamId === teamId) ?? rostered[0])?.teamId ?? null;
    if (!playerTeam) throw new ReportError(`${p.first} ${p.last} isn’t on either team in this game.`, 'person');
    if (teamId && teamId !== playerTeam) throw new ReportError(`${p.first} ${p.last} isn’t on that team.`, 'person');
    playerId = p.id;
    teamId = playerTeam;
    personName = `${p.first} ${p.last}`.trim();
  } else if (r.staffId) {
    const [m] = await ex.select({ id: staff.id, teamId: staff.teamId, name: staff.name }).from(staff)
      .where(and(eq(staff.id, r.staffId), eq(staff.leagueId, leagueId), inArray(staff.teamId, both))).limit(1);
    if (!m) throw new ReportError('That person isn’t on either team’s staff.', 'person');
    if (teamId && teamId !== m.teamId) throw new ReportError(`${m.name} isn’t with that team.`, 'person');
    staffId = m.id;
    teamId = m.teamId;
    personName = m.name;
  }

  // the penalty it is about: one of this game's, or none
  let eventId: number | null = null;
  if (r.eventId && r.eventId > 0) {
    const [e] = await ex.select({ id: gameEvents.id, teamId: gameEvents.teamId, playerId: gameEvents.playerId }).from(gameEvents)
      .where(and(eq(gameEvents.id, r.eventId), eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'penalty'))).limit(1);
    if (e && (!teamId || e.teamId === teamId) && (!playerId || !e.playerId || e.playerId === playerId)) {
      eventId = e.id;
      teamId = e.teamId;
      if (!playerId && !staffId && !personName && e.playerId) {
        const [p] = await ex.select({ first: players.firstName, last: players.lastName }).from(players).where(eq(players.id, e.playerId)).limit(1);
        if (p) {
          playerId = e.playerId;
          personName = `${p.first} ${p.last}`.trim();
        }
      }
    }
  }

  // who wrote it: an official picked from the crew, or a name typed in (matched to an official)
  let officialId: number | null = null;
  let reporter = oneLine(r.reporter, 120);
  if (r.officialId) {
    const [o] = await ex.select({ id: officials.id, first: officials.firstName, last: officials.lastName }).from(officials)
      .where(and(eq(officials.id, r.officialId), eq(officials.leagueId, leagueId))).limit(1);
    if (!o) throw new ReportError('That official was not found.', 'reporter');
    officialId = o.id;
    reporter = `${o.first} ${o.last}`.trim();
  } else if (reporter) {
    const crew = await ex.select({ id: officials.id, first: officials.firstName, last: officials.lastName })
      .from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId)).where(eq(gameOfficials.gameId, g.id));
    officialId = crew.find(o => sameName(`${o.first} ${o.last}`, reporter))?.id ?? null;
  }
  if (reporter.length < 2) throw new ReportError('Say who wrote the report.', 'reporter');

  const [row] = await ex.insert(incidentReports).values({
    leagueId, gameId: g.id, eventId, teamId, playerId, staffId, personName, kind, body, reporter, officialId, createdBy: r.createdBy,
  }).returning({ id: incidentReports.id });
  return row.id;
}

// ---------------------------------------------------------------------------------------------
// What the console shows about the reports already sent (never what they say)
// ---------------------------------------------------------------------------------------------

/** The reports about a game; createdBy: only the ones this account filed (a team manager's console). */
export async function reportsForGame(ex: Executor, gameId: number, createdBy?: number | null): Promise<ConsoleReport[]> {
  const rows = await ex.select({
    id: incidentReports.id, kind: incidentReports.kind, personName: incidentReports.personName, teamId: incidentReports.teamId,
    reporter: incidentReports.reporter, createdAt: incidentReports.createdAt, city: teams.city, name: teams.name,
  }).from(incidentReports).leftJoin(teams, eq(teams.id, incidentReports.teamId))
    .where(and(eq(incidentReports.gameId, gameId), createdBy === undefined ? undefined : createdBy === null ? isNull(incidentReports.createdBy) : eq(incidentReports.createdBy, createdBy)))
    .orderBy(asc(incidentReports.createdAt), asc(incidentReports.id));
  return rows.map(r => ({
    id: r.id, kind: r.kind, teamId: r.teamId, reporter: r.reporter, at: r.createdAt.getTime(),
    about: r.personName || (r.name ? `${r.city ?? ''} ${r.name}`.trim() : 'the game'),
  }));
}

/**
 * Why this person can't file a report about the game from the console (null: they can). The league
 * office always can; anyone else who can open the console can while the game is on and for two
 * days after it ("reports about older games go to the league office").
 */
export function reportLockFor(g: { status: string; date: string }, office: boolean, today: string): string | null {
  if (g.status !== 'live' && g.status !== 'final') return 'A report is written once the game has started.';
  if (!office && g.date < addDays(today, -2)) return 'Reports about older games go to the league office.';
  return null;
}

/** The league's time zone, for "today" there. */
export async function leagueTimezone(leagueId: number): Promise<string> {
  const [l] = await db.select({ tz: leagues.timezone }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  return l?.tz || 'America/Toronto';
}

export const leagueToday = async (leagueId: number) => todayIn(await leagueTimezone(leagueId));

// ---------------------------------------------------------------------------------------------
// The email to the league's admins
// ---------------------------------------------------------------------------------------------

/**
 * Office emails go to staff who haven't turned them off. V1 kept this choice per person
 * (email.office); the importer carries it over as alertPrefs.staffEmail.
 */
export const wantsOfficeEmail = (prefs: AlertPrefs | null | undefined) => prefs?.staffEmail !== false;

interface AlertJob {
  reportId: number;
  /** who filed it: not told about their own report */
  actorId: number | null;
}

/** Tell the league's admins about a new report (in the background, once per report). */
export async function queueIncidentAlert(reportId: number, actorId: number | null): Promise<void> {
  try {
    await enqueue<AlertJob>('people.incident-alert', { reportId, actorId });
  } catch (err) {
    console.error(`[reports] couldn’t queue the alert for report ${reportId}:`, (err as Error).message);
  }
}

/** Send the alert now. Returns how many admins were emailed. */
export async function sendIncidentAlert(reportId: number, actorId: number | null): Promise<number> {
  const [r] = await db.select({
    id: incidentReports.id, leagueId: incidentReports.leagueId, gameId: incidentReports.gameId, kind: incidentReports.kind,
    personName: incidentReports.personName, teamId: incidentReports.teamId, reporter: incidentReports.reporter, status: incidentReports.status,
    date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, slug: leagues.slug,
  }).from(incidentReports)
    .innerJoin(games, eq(games.id, incidentReports.gameId))
    .innerJoin(leagues, eq(leagues.id, incidentReports.leagueId))
    .where(eq(incidentReports.id, reportId)).limit(1);
  if (!r || r.status !== 'open') return 0;
  const names = new Map((await db.select({ id: teams.id, abbr: teams.abbr, city: teams.city, name: teams.name }).from(teams)
    .where(inArray(teams.id, [r.homeTeamId, r.awayTeamId]))).map(t => [t.id, t]));
  const abbr = (id: number | null) => (id ? names.get(id)?.abbr || names.get(id)?.name || '?' : '');
  const team = r.teamId ? names.get(r.teamId) : null;
  const about = r.personName ? `${r.personName}${team ? ` (${abbr(r.teamId)})` : ''}` : team ? `${team.city} ${team.name}`.trim() : 'the game';
  const title = `${r.kind}: ${about}`;

  // once per report, however many times the job runs
  const [fresh] = await db.insert(alertsSent).values({ key: `incident-report:${r.id}`, leagueId: r.leagueId, kind: 'incident-report', title, gameId: r.gameId })
    .onConflictDoNothing().returning({ key: alertsSent.key });
  if (!fresh) return 0;

  const admins = await db.selectDistinct({ id: users.id, email: users.email, prefs: users.alertPrefs })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, r.leagueId), eq(leagueMembers.role, 'admin'), isNull(users.disabledAt)));
  const to = admins.filter(a => a.id !== actorId && wantsOfficeEmail(a.prefs));
  for (const a of to) {
    await sendMail({
      to: a.email, userId: a.id, leagueId: r.leagueId, kind: 'discipline',
      subject: `Incident report: ${title}`,
      heading: 'An incident report needs the league’s decision',
      lines: [
        `${title}, ${abbr(r.awayTeamId)} at ${abbr(r.homeTeamId)} on ${formatDay(r.date, 'medium')}. Written by ${r.reporter}.`,
        'It waits on the discipline page: suspend, send a warning, or close it with no further action.',
      ],
      button: { label: 'Open the report', url: `${env.appUrl}/office/${r.slug}/discipline/reports/${r.id}` },
    });
  }
  if (to.length) await db.update(alertsSent).set({ emails: to.length }).where(eq(alertsSent.key, fresh.key));
  return to.length;
}

defineJob<AlertJob>({
  name: 'people.incident-alert',
  retryLimit: 2,
  async run({ reportId, actorId }) {
    await sendIncidentAlert(reportId, actorId);
  },
});

