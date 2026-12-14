// The daily report: a morning email from the league office to each team manager (and to the admins
// who chose it, when the league lets its admins have it) with the last day's approved trades, waiver
// moves and suspensions, and what is waiting for them. It goes at the league's hour, once a day,
// and only on days with news. The office can see each team's report and send itself a copy.
import 'server-only';
import { and, asc, eq, gt, gte, inArray, lte, or } from 'drizzle-orm';
import { db } from '@/db';
import { alertsSent, leagues, suspensions, teams, trades, tradeItems, tradeTeams, waiverClaims, waivers } from '@/db/schema';
import { hourLabel, reportSettings, wantsReport } from '@/lib/accounts/alert-settings';
import { claimAlert, deliverable, releaseAlert, unsubscribeToken, unsubscribeUrl } from '@/lib/accounts/alerts';
import { formatDay, localParts } from '@/lib/dates';
import { env } from '@/lib/env';
import { getLeagueById, getCurrentSeason } from '@/lib/leagues';
import { compose, leagueBrand, sendMail, type MessageParts } from '@/lib/mail';
import { officeAttention } from '@/lib/office/attention';
import { leagueStaff, type StaffPerson } from './staff-alerts';
import { whenText } from './waiver-rule';

export interface ReportScope {
  /** the whole league (an admin), or these teams (a team manager) */
  admin: boolean;
  teamIds: number[];
}

export interface Report extends MessageParts {
  subject: string;
  /** nothing happened: not sent */
  empty: boolean;
}

type ReportLeague = { id: number; slug: string; name: string; shortName: string | null; timezone: string };
const DAY = 86_400_000;
const LAST_HOUR = 22;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The report for one person's view of the league, for the day up to `now`. */
export async function buildReport(l: ReportLeague, scope: ReportScope, now = new Date()): Promise<Report> {
  const since = new Date(now.getTime() - DAY);
  const [teamRows, tradeRows, waiverRows, suspRows] = await Promise.all([
    db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams).where(eq(teams.leagueId, l.id)),
    db.select().from(trades).where(and(eq(trades.leagueId, l.id), eq(trades.status, 'approved'), gte(trades.decidedAt, since), lte(trades.decidedAt, now)))
      .orderBy(asc(trades.decidedAt)),
    db.select().from(waivers).where(and(eq(waivers.leagueId, l.id), or(
      and(gte(waivers.placedAt, since), lte(waivers.placedAt, now)), and(gte(waivers.endedAt, since), lte(waivers.endedAt, now)),
      and(eq(waivers.status, 'on'), gt(waivers.clearsAt, now)),
    ))).orderBy(asc(waivers.placedAt)),
    db.select().from(suspensions).where(and(eq(suspensions.leagueId, l.id), or(
      and(gte(suspensions.createdAt, since), lte(suspensions.createdAt, now)), and(gte(suspensions.endedAt, since), lte(suspensions.endedAt, now)),
    ))).orderBy(asc(suspensions.createdAt)),
  ]);
  const tm = new Map(teamRows.map(t => [t.id, t]));
  const short = (id: number | null | undefined) => (id ? tm.get(id)?.name : null) || 'a team';
  const mine = (id: number | null | undefined) => !!id && scope.teamIds.includes(id);
  const sections: { title: string; items: string[] }[] = [];

  // trades the league approved
  if (tradeRows.length) {
    const ids = tradeRows.map(t => t.id);
    const [sides, items] = await Promise.all([
      db.select().from(tradeTeams).where(inArray(tradeTeams.tradeId, ids)).orderBy(asc(tradeTeams.teamId)),
      db.select().from(tradeItems).where(inArray(tradeItems.tradeId, ids)).orderBy(asc(tradeItems.id)),
    ]);
    sections.push({
      title: 'Trades',
      items: tradeRows.map(t => {
        const parts = sides.filter(s => s.tradeId === t.id).map(s => {
          const got = items.filter(i => i.tradeId === t.id && i.toTeamId === s.teamId).map(i => i.description);
          return `the ${short(s.teamId)} get ${got.length ? got.join(', ') : 'nothing listed'}`;
        });
        const line = parts.join('; ');
        return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
      }),
    });
  }

  // waivers
  if (waiverRows.length) {
    const claims = await db.select().from(waiverClaims).where(inArray(waiverClaims.waiverId, waiverRows.map(w => w.id))).orderBy(asc(waiverClaims.id));
    const out: string[] = [];
    for (const w of waiverRows) {
      const name = `${w.firstName} ${w.lastName}`.trim();
      const label = `${name}${w.position ? ` (${w.position})` : ''}`;
      const ours = claims.filter(c => c.waiverId === w.id && mine(c.teamId));
      const fresh = w.placedAt >= since && w.placedAt <= now;
      const ended = !!w.endedAt && w.endedAt >= since && w.endedAt <= now;
      if (w.status === 'on') {
        const claimed = ours.some(c => c.status === 'pending') ? ' Your team has claimed the player.' : '';
        out.push(`${fresh ? 'New: ' : ''}${label}, from the ${short(w.teamId)}. Claims close ${whenText(w.clearsAt, l.timezone)}.${claimed}`);
      } else if (w.status === 'decide' && fresh) {
        out.push(`${label}, from the ${short(w.teamId)}: claims are closed and the league is deciding.`);
      } else if (ended && w.status === 'claimed') {
        const won = claims.find(c => c.id === w.claimId);
        out.push(`${label} went from the ${short(w.teamId)} to the ${short(won?.teamId)}.`);
      } else if (ended && w.status === 'cleared') {
        out.push(`${label} cleared waivers: no team claimed the player, so the ${short(w.teamId)} released them.`);
      } else if (ended && w.status === 'cancelled') {
        out.push(`Waivers for ${label} were cancelled.`);
      }
    }
    if (out.length) sections.push({ title: 'Waivers', items: out });
  }

  // suspensions (the league's own, not made public, only to the team's managers; an automatic one
  // waiting for the office, only to the admins)
  const visible = suspRows.filter(s => (scope.admin || s.public || mine(s.teamId)) && (scope.admin || s.status !== 'pending'));
  if (visible.length) {
    const out: string[] = [];
    for (const s of visible) {
      const length = s.kind === 'games' ? plural(s.games ?? 0, 'game') : s.kind === 'date' && s.endDate ? `until ${formatDay(s.endDate, 'medium')}` : 'until the league lifts it';
      if (s.createdAt >= since && s.createdAt <= now) {
        out.push(`${s.personName} (${short(s.teamId)}): ${length}, for ${s.infraction}.${s.status === 'pending' ? ' An automatic suspension, waiting for you to confirm or dismiss it.' : ''}`);
      }
      // an automatic suspension the office dismissed was never in effect: nothing was taken back
      const dismissed = s.ruleId != null && s.status === 'rescinded' && !s.public;
      if (s.endedAt && s.endedAt >= since && s.endedAt <= now && s.status !== 'active' && s.status !== 'pending' && !dismissed) {
        out.push(`${s.personName} (${short(s.teamId)}): suspension ${s.status === 'rescinded' ? 'taken back' : 'lifted'}.`);
      }
    }
    if (out.length) sections.push({ title: 'Suspensions', items: out });
  }

  const empty = sections.length === 0;
  // what waits for this person, with the day's news
  if (!empty) {
    const league = await getLeagueById(l.id);
    const a = league ? await officeAttention(league, await getCurrentSeason(l.id)) : null;
    const waiting: string[] = [];
    if (a && scope.admin) {
      if (a.tradesToApprove) waiting.push(`${plural(a.tradesToApprove, 'trade')} to approve`);
      if (a.claimsToDecide) waiting.push(`${plural(a.claimsToDecide, 'waiver claim')} to decide`);
      if (a.reviewPenalties) waiting.push(`${plural(a.reviewPenalties, 'penalty', 'penalties')} to review`);
      if (a.openReports) waiting.push(`${plural(a.openReports, 'incident report')} to decide`);
    } else if (a) {
      const n = (by: Record<number, number>) => scope.teamIds.reduce((s, id) => s + (by[id] ?? 0), 0);
      if (n(a.tradesToAnswer)) waiting.push(`${plural(n(a.tradesToAnswer), 'trade')} waiting for your answer`);
      if (n(a.claimable)) waiting.push(`${plural(n(a.claimable), 'player')} on waivers you can still claim`);
    }
    if (waiting.length) sections.push({ title: 'Waiting for you', items: waiting });
  }
  const day = formatDay(localParts(now, l.timezone).date, 'long');
  const name = l.shortName || l.name;
  return {
    subject: `${name} daily report: ${day}`,
    heading: 'Your daily report',
    lines: [`What happened in the ${l.name} since yesterday morning.`],
    sections,
    button: { label: 'Open the league office', url: `${env.appUrl}/office/${l.slug}` },
    after: ['You get this because you help run the league or one of its teams.'],
    empty,
  };
}

/** How each person sees the league in the report, or null when they don't get it. */
function scopeOf(rows: StaffPerson[], adminsToo: boolean): ReportScope | null {
  const admin = rows.some(r => r.role === 'admin');
  const teamIds = rows.filter(r => r.role === 'team' && r.teamId).map(r => r.teamId!);
  const prefs = rows[0].alertPrefs;
  if (admin && adminsToo && wantsReport(prefs, true)) return { admin: true, teamIds };
  if (teamIds.length && wantsReport(prefs, false)) return { admin: false, teamIds };
  return null;
}

/**
 * Runs every 15 minutes: each league's report goes from its hour (league time) until 10 at night,
 * once a day per person (a retried or repeated run sends nothing twice).
 */
export async function sendDailyReports(now = new Date()): Promise<{ sent: number }> {
  const ls = await db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, timezone: leagues.timezone, settings: leagues.settings })
    .from(leagues).where(eq(leagues.status, 'active'));
  let sent = 0;
  for (const l of ls) {
    const s = reportSettings(l.settings);
    const local = localParts(now, l.timezone);
    const hour = Number(local.time.slice(0, 2));
    if (!s.on || hour < s.hour || hour >= LAST_HOUR) continue;
    try {
      sent += await leagueReports(l, s.admins, local.date, now);
    } catch (err) {
      console.error(`[daily-report] league ${l.id}:`, (err as Error).message);
    }
  }
  return { sent };
}

async function leagueReports(l: ReportLeague, adminsToo: boolean, date: string, now: Date): Promise<number> {
  const byUser = new Map<number, StaffPerson[]>();
  for (const p of await leagueStaff(l.id)) byUser.set(p.id, [...(byUser.get(p.id) ?? []), p]);
  const due = [...byUser.values()]
    .map(rows => ({ p: rows[0], scope: scopeOf(rows, adminsToo), key: `report:${l.id}:${date}:u${rows[0].id}` }))
    .filter((x): x is { p: StaffPerson; scope: ReportScope; key: string } => !!x.scope && deliverable(x.p.email));
  if (!due.length) return 0;
  const done = new Set((await db.select({ key: alertsSent.key }).from(alertsSent).where(inArray(alertsSent.key, due.map(d => d.key)))).map(r => r.key));
  const built = new Map<string, Report>();
  let sent = 0;
  for (const d of due) {
    if (done.has(d.key)) continue;
    const k = d.scope.admin ? 'admin' : [...d.scope.teamIds].sort((a, b) => a - b).join(',');
    const r = built.get(k) ?? (await buildReport(l, d.scope, now));
    built.set(k, r);
    if (r.empty) continue;
    if (!(await claimAlert(d.key, { kind: 'report', leagueId: l.id, title: r.subject }))) continue;
    try {
      await sendMail({ ...r, to: d.p.email, userId: d.p.id, leagueId: l.id, kind: 'report', unsubscribe: unsubscribeUrl(await unsubscribeToken(d.p.id, 'report')) });
      sent++;
    } catch (err) {
      await releaseAlert(d.key);
      throw err;
    }
  }
  return sent;
}

/** The report as an email, for the office's preview. */
export async function reportPreview(leagueId: number, scope: ReportScope, now = new Date()): Promise<{ report: Report; html: string } | null> {
  const league = await getLeagueById(leagueId);
  if (!league) return null;
  const report = await buildReport(league, scope, now);
  return { report, html: compose(await leagueBrand(leagueId), report).html };
}

/** "7 am, league time" */
export const reportHourText = (settings: unknown) => `${hourLabel(reportSettings(settings).hour)}, league time`;
