// League office alerts: an email, and a phone alert on the devices they turned alerts on for, to the
// people who run a league and its teams, about trades, waivers, suspensions and penalties to review.
//
// Trades, waivers and suspensions are told from what the database says changed in the last day (a
// job every minute), not from the page that made the change: whichever page, job or person moved a
// trade or a waiver along (the office, a team manager's own pages, the waivers job), the right people
// hear about it once, and never the person who did it. alerts_sent keeps one row per alert.
// Everyone gets these unless they turn them off (account → Following & alerts, or the email's link).
import 'server-only';
import { and, asc, type Column, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  alertsSent, games, leagueMembers, leagues, penaltyReviews, suspensions, teams, trades, tradeItems, tradeTeams, users, waiverClaims, waivers,
} from '@/db/schema';
import { wantsStaffEmail, wantsStaffPush } from '@/lib/accounts/alert-settings';
import { claimAlert, deliverable, releaseAlert, unsubscribeToken, unsubscribeUrl } from '@/lib/accounts/alerts';
import { notePush, pushTo } from '@/lib/accounts/push';
import { addDays, formatDay, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { sendMail } from '@/lib/mail';
import { penaltyToReview } from './discipline';
import { whenText } from './waiver-rule';

// ---------------------------------------------------------------------------------------------
// Who, and sending
// ---------------------------------------------------------------------------------------------

export interface StaffPerson {
  id: number;
  email: string;
  name: string | null;
  alertPrefs: unknown;
  role: string;
  teamId: number | null;
}

/** The league's admins and team managers (accounts still on). */
export async function leagueStaff(leagueId: number): Promise<StaffPerson[]> {
  return db.select({ id: users.id, email: users.email, name: users.name, alertPrefs: users.alertPrefs, role: leagueMembers.role, teamId: leagueMembers.teamId })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), inArray(leagueMembers.role, ['admin', 'team']), isNull(users.disabledAt)));
}

export const adminsOf = (s: StaffPerson[]) => s.filter(p => p.role === 'admin');
export const managersOf = (s: StaffPerson[], teamIds: (number | null | undefined)[]) =>
  s.filter(p => p.role === 'team' && p.teamId != null && teamIds.includes(p.teamId));

export interface StaffAlert {
  /** once per key */
  key: string;
  /** office-trade, office-waiver, office-suspension, office-review... */
  kind: string;
  leagueId: number;
  gameId?: number | null;
  subject: string;
  heading: string;
  lines: string[];
  sections?: { title: string; items: string[] }[];
  button: { label: string; url: string };
  /** the phone alert: the subject and the first line unless given */
  push?: { title: string; body: string };
}

const WHY = 'You get this because you help run the league or one of its teams.';

/** One office alert, once: email to each person who gets office emails, a phone alert to each who gets those. */
export async function toStaff(people: StaffPerson[], a: StaffAlert, notTo: (number | null | undefined)[] = []): Promise<boolean> {
  const skip = new Set(notTo.filter((x): x is number => !!x));
  const uniq = new Map<number, StaffPerson>();
  for (const p of people) if (!skip.has(p.id) && !uniq.has(p.id)) uniq.set(p.id, p);
  const list = [...uniq.values()];
  const mail = list.filter(p => wantsStaffEmail(p.alertPrefs) && deliverable(p.email));
  const phones = list.filter(p => wantsStaffPush(p.alertPrefs)).map(p => p.id);
  if (!(await claimAlert(a.key, { kind: a.kind, leagueId: a.leagueId, gameId: a.gameId ?? null, title: a.subject, emails: 0 }))) return false;
  try {
    let emails = 0;
    for (const p of mail) {
      const id = await sendMail({
        to: p.email, userId: p.id, leagueId: a.leagueId, kind: a.kind, subject: a.subject, heading: a.heading,
        lines: a.lines, sections: a.sections, button: a.button, after: [WHY], unsubscribe: unsubscribeUrl(await unsubscribeToken(p.id, 'office')),
      });
      if (id) emails++;
    }
    if (emails) await db.update(alertsSent).set({ emails }).where(eq(alertsSent.key, a.key));
    if (phones.length) {
      const r = await pushTo(phones, { title: a.push?.title ?? a.subject, body: a.push?.body ?? a.lines[0] ?? '', url: a.button.url, tag: a.key.slice(0, 64) }, { ttl: 24 * 3600 });
      await notePush(a.key, r);
    }
    return true;
  } catch (err) {
    await releaseAlert(a.key); // the next run tries again
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// What changed in the last day
// ---------------------------------------------------------------------------------------------

const DAY = 86_400_000;
type League = { id: number; slug: string; name: string; timezone: string };
type TeamBits = { id: number; city: string | null; name: string; active: boolean };
interface Candidate {
  key: string;
  send: () => Promise<boolean>;
}

export const tradeUrl = (slug: string, id: number) => `${env.appUrl}/office/${slug}/movement/trades/${id}`;
export const waiverUrl = (slug: string, id: number) => `${env.appUrl}/office/${slug}/movement/waivers/${id}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Office alerts for what changed in the last day (the alerts not sent yet). Runs every minute;
 * with a league, looks at that league only. Changes from before a league was imported never count.
 */
export async function sweepOfficeAlerts(now = new Date(), onlyLeague?: number | null): Promise<number> {
  const since = new Date(now.getTime() - DAY);
  const ids = new Set<number>();
  const add = (rows: { leagueId: number }[]) => rows.forEach(r => ids.add(r.leagueId));
  const only = (col: Column) => (onlyLeague ? eq(col, onlyLeague) : undefined);
  add(await db.selectDistinct({ leagueId: trades.leagueId }).from(trades).where(and(only(trades.leagueId), or(gte(trades.createdAt, since), gte(trades.decidedAt, since)))));
  add(await db.selectDistinct({ leagueId: trades.leagueId }).from(tradeTeams).innerJoin(trades, eq(trades.id, tradeTeams.tradeId))
    .where(and(only(trades.leagueId), gte(tradeTeams.decidedAt, since))));
  add(await db.selectDistinct({ leagueId: waivers.leagueId }).from(waivers).where(and(only(waivers.leagueId), or(
    gte(waivers.placedAt, since), gte(waivers.endedAt, since), and(eq(waivers.status, 'decide'), gte(waivers.clearsAt, since)),
  ))));
  add(await db.selectDistinct({ leagueId: waivers.leagueId }).from(waiverClaims).innerJoin(waivers, eq(waivers.id, waiverClaims.waiverId))
    .where(and(only(waivers.leagueId), gte(waiverClaims.decidedAt, since))));
  add(await db.selectDistinct({ leagueId: suspensions.leagueId }).from(suspensions).where(and(only(suspensions.leagueId), gte(suspensions.createdAt, since))));
  if (!ids.size) return 0;
  const ls = await db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, timezone: leagues.timezone, status: leagues.status, createdAt: leagues.createdAt })
    .from(leagues).where(inArray(leagues.id, [...ids]));
  let sent = 0;
  for (const l of ls) {
    if (l.status !== 'active') continue;
    const from = new Date(Math.max(since.getTime(), l.createdAt.getTime()));
    try {
      sent += await leagueSweep(l, from);
    } catch (err) {
      console.error(`[office-alerts] league ${l.id}:`, (err as Error).message);
    }
  }
  return sent;
}

async function leagueSweep(l: League, from: Date): Promise<number> {
  const [tradeRows, waiverRows, suspRows] = await Promise.all([
    db.select().from(trades).where(and(eq(trades.leagueId, l.id), or(
      gte(trades.createdAt, from), gte(trades.decidedAt, from),
      sql`exists (select 1 from ${tradeTeams} x where x.trade_id = ${trades.id} and x.decided_at >= ${from})`,
    ))),
    db.select().from(waivers).where(and(eq(waivers.leagueId, l.id), or(
      gte(waivers.placedAt, from), gte(waivers.endedAt, from), and(eq(waivers.status, 'decide'), gte(waivers.clearsAt, from)),
      sql`exists (select 1 from ${waiverClaims} c where c.waiver_id = ${waivers.id} and c.decided_at >= ${from})`,
    ))),
    db.select().from(suspensions).where(and(eq(suspensions.leagueId, l.id), gte(suspensions.createdAt, from), eq(suspensions.status, 'active'))),
  ]);
  if (!tradeRows.length && !waiverRows.length && !suspRows.length) return 0;
  const tIds = tradeRows.map(t => t.id);
  const wIds = waiverRows.map(w => w.id);
  const [sides, items, claims, teamRows, staff] = await Promise.all([
    tIds.length ? db.select().from(tradeTeams).where(inArray(tradeTeams.tradeId, tIds)).orderBy(asc(tradeTeams.teamId)) : [],
    tIds.length ? db.select().from(tradeItems).where(inArray(tradeItems.tradeId, tIds)).orderBy(asc(tradeItems.id)) : [],
    wIds.length ? db.select().from(waiverClaims).where(inArray(waiverClaims.waiverId, wIds)).orderBy(asc(waiverClaims.id)) : [],
    db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams).where(eq(teams.leagueId, l.id)),
    leagueStaff(l.id),
  ]);
  const tm = new Map<number, TeamBits>(teamRows.map(t => [t.id, t]));
  const full = (id: number | null | undefined) => {
    const t = id ? tm.get(id) : null;
    return t ? [t.city, t.name].filter(Boolean).join(' ') : 'a team';
  };
  const short = (id: number | null | undefined) => (id ? tm.get(id)?.name : null) || 'team';
  const cands: Candidate[] = [];
  const on = (key: string, send: () => Promise<boolean>) => cands.push({ key, send });

  // ---- trades ----
  for (const t of tradeRows) {
    const mySides = sides.filter(s => s.tradeId === t.id);
    const myItems = items.filter(i => i.tradeId === t.id);
    const teamIds = mySides.map(s => s.teamId);
    const names = andList(teamIds.map(short));
    const sections = teamIds.map(id => ({ title: `The ${short(id)} get`, items: myItems.filter(i => i.toTeamId === id).map(i => i.description) }))
      .filter(x => x.items.length);
    const button = { label: 'See the trade', url: tradeUrl(l.slug, t.id) };
    const base = { kind: 'office-trade', leagueId: l.id, sections, button };
    const after = (d: Date | null | undefined) => !!d && d >= from;
    if (t.status === 'pending' && after(t.createdAt)) {
      const waiting = mySides.filter(s => s.status === 'pending').map(s => s.teamId);
      const by = t.proposedByTeamId ? `The ${full(t.proposedByTeamId)} proposed` : `The ${l.name} sent`;
      on(`trade:${t.id}:proposed`, () => toStaff(managersOf(staff, waiting), {
        ...base, key: `trade:${t.id}:proposed`, subject: `Trade proposal: ${names}`, heading: 'A trade is waiting for your answer',
        lines: [`${by} a trade between the ${names}.`, 'Accept it or turn it down on the trade’s page.'],
      }, [t.createdBy]));
    }
    const lastYes = mySides.filter(s => s.status === 'accepted' && s.decidedAt).sort((a, b) => b.decidedAt!.getTime() - a.decidedAt!.getTime())[0];
    if (t.status === 'league' && (after(lastYes?.decidedAt) || after(t.createdAt))) {
      on(`trade:${t.id}:league`, () => toStaff(adminsOf(staff), {
        ...base, key: `trade:${t.id}:league`, subject: `Trade to approve: ${names}`, heading: 'A trade is waiting for the league',
        lines: [`Every team in it has accepted. Approve it or turn it down.`],
      }, [lastYes?.decidedBy]));
    }
    if (t.status === 'rejected' && after(t.decidedAt)) {
      const no = mySides.filter(s => s.status === 'rejected');
      if (no.length) {
        on(`trade:${t.id}:rejected`, () => toStaff(managersOf(staff, teamIds.filter(id => !no.some(s => s.teamId === id))), {
          ...base, key: `trade:${t.id}:rejected`, subject: `Trade turned down: ${names}`, heading: `The ${short(no[0].teamId)} turned down the trade`,
          lines: ['The trade is off. Nothing moves.'],
        }, no.map(s => s.decidedBy)));
      } else {
        on(`trade:${t.id}:not-approved`, () => toStaff(managersOf(staff, teamIds), {
          ...base, key: `trade:${t.id}:not-approved`, subject: `Trade not approved: ${names}`, heading: 'The league didn’t approve the trade',
          lines: [t.leagueNote ? `The league’s note: ${t.leagueNote}` : 'The trade is off. Nothing moves.'],
        }, [t.decidedBy]));
      }
    }
    if (t.status === 'approved' && after(t.decidedAt)) {
      on(`trade:${t.id}:approved`, () => toStaff(managersOf(staff, teamIds), {
        ...base, key: `trade:${t.id}:approved`, subject: `Trade approved: ${names}`, heading: 'The trade is done',
        lines: [`The league approved the trade between the ${names}${t.effectiveDate ? `, effective ${formatDay(t.effectiveDate, 'long')}` : ''}. Rosters and lists show it now.`],
      }, [t.decidedBy]));
    }
    if (t.status === 'cancelled' && after(t.decidedAt)) {
      // only those who were asked
      on(`trade:${t.id}:withdrawn`, async () => {
        const [asked] = await db.select({ key: alertsSent.key }).from(alertsSent).where(eq(alertsSent.key, `trade:${t.id}:proposed`)).limit(1);
        if (!asked) {
          await claimAlert(`trade:${t.id}:withdrawn`, { kind: 'office-trade', leagueId: l.id, title: `Trade withdrawn: ${names}`, emails: 0 });
          return false;
        }
        return toStaff(managersOf(staff, teamIds.filter(id => id !== t.proposedByTeamId)), {
          ...base, key: `trade:${t.id}:withdrawn`, subject: `Trade withdrawn: ${names}`, heading: 'A trade proposal was withdrawn',
          lines: ['There’s nothing to answer any more.'],
        }, [t.decidedBy]);
      });
    }
  }

  // ---- waivers ----
  for (const w of waiverRows) {
    const name = `${w.firstName} ${w.lastName}`.trim();
    const label = `${name}${w.position ? ` (${w.position})` : ''}`;
    const myClaims = claims.filter(c => c.waiverId === w.id);
    const button = { label: 'See the waivers', url: waiverUrl(l.slug, w.id) };
    const base = { kind: 'office-waiver', leagueId: l.id, button };
    const after = (d: Date | null | undefined) => !!d && d >= from;
    if (w.status === 'on' && after(w.placedAt)) {
      const others = teamRows.filter(t => t.active && t.id !== w.teamId).map(t => t.id);
      on(`waiver:${w.id}:placed`, () => toStaff(managersOf(staff, others), {
        ...base, key: `waiver:${w.id}:placed`, subject: `On waivers: ${label}`, heading: `${name} is on waivers`,
        lines: [`The ${full(w.teamId)} put ${label} on waivers.`, `Claims close ${whenText(w.clearsAt, l.timezone)}.`],
      }, [w.placedBy]));
    }
    if (w.status === 'decide' && after(w.clearsAt)) {
      const n = myClaims.filter(c => c.status === 'pending').length;
      on(`waiver:${w.id}:decide`, () => toStaff(adminsOf(staff), {
        ...base, key: `waiver:${w.id}:decide`, subject: `Waiver claims to decide: ${name}`, heading: 'Claims are closed: time to decide',
        lines: [`${plural(n, 'team')} claimed ${label}. Approve one claim, in waiver order, or turn them down.`],
      }));
    }
    if (w.status === 'claimed' && after(w.endedAt)) {
      const won = myClaims.find(c => c.id === w.claimId);
      if (won) {
        on(`waiver:${w.id}:won`, () => toStaff(managersOf(staff, [won.teamId]), {
          ...base, key: `waiver:${w.id}:won`, subject: `Waiver claim approved: ${name}`, heading: `You got ${name}`,
          lines: [`The league approved the ${full(won.teamId)}’ claim. ${name} is on your list now.`, ...(won.leagueNote ? [`The league’s note: ${won.leagueNote}`] : [])],
        }, [w.endedBy]));
        on(`waiver:${w.id}:claimed`, () => toStaff(managersOf(staff, [w.teamId]), {
          ...base, key: `waiver:${w.id}:claimed`, subject: `${name} was claimed`, heading: `The ${short(won.teamId)} claimed ${name}`,
          lines: [`${name} is off your list and on the ${full(won.teamId)}’ now.`],
        }, [w.endedBy]));
        const lost = myClaims.filter(c => c.status === 'closed').map(c => c.teamId);
        if (lost.length) {
          on(`waiver:${w.id}:closed`, () => toStaff(managersOf(staff, lost), {
            ...base, key: `waiver:${w.id}:closed`, subject: `Waiver claim closed: ${name}`, heading: `${name} went to the ${short(won.teamId)}`,
            lines: ['The league approved another team’s claim first, so yours is closed.'],
          }, [w.endedBy]));
        }
      }
    }
    for (const c of myClaims) {
      if (c.status !== 'rejected' || !after(c.decidedAt)) continue;
      on(`waiver:${w.id}:rejected:${c.id}`, () => toStaff(managersOf(staff, [c.teamId]), {
        ...base, key: `waiver:${w.id}:rejected:${c.id}`, subject: `Waiver claim turned down: ${name}`, heading: 'The league turned down your claim',
        lines: [`The ${full(c.teamId)}’ claim for ${label} was turned down.`, ...(c.leagueNote ? [`The league’s note: ${c.leagueNote}`] : [])],
      }, [c.decidedBy]));
    }
    if (w.status === 'cleared' && after(w.endedAt)) {
      on(`waiver:${w.id}:cleared`, () => toStaff(managersOf(staff, [w.teamId]), {
        ...base, key: `waiver:${w.id}:cleared`, subject: `${name} cleared waivers`, heading: `No team got ${name}`,
        lines: [`${label} cleared waivers, so the player is released and off your list.`],
      }, [w.endedBy]));
    }
    if (w.status === 'cancelled' && after(w.endedAt)) {
      const claimants = myClaims.filter(c => c.status === 'closed').map(c => c.teamId);
      const orphan = !w.endedBy && w.note === 'The player was no longer on the list';
      const to = orphan ? claimants : [w.teamId, ...claimants];
      if (to.length) {
        on(`waiver:${w.id}:cancelled`, () => toStaff(managersOf(staff, to), {
          ...base, key: `waiver:${w.id}:cancelled`, subject: `Waivers cancelled: ${name}`, heading: `${name} is off waivers`,
          lines: [orphan ? `${label} is no longer on the ${full(w.teamId)}’ list, so the waivers ended.` : `The league cancelled the waivers for ${label}.`,
            ...(!orphan && w.note ? [`The league’s note: ${w.note}`] : []), ...(claimants.length ? ['Claims for the player are closed.'] : [])],
        }, [w.endedBy]));
      }
    }
  }

  // ---- suspensions ----
  for (const s of suspRows) {
    const length = s.kind === 'games' ? plural(s.games ?? 0, 'game') : s.kind === 'date' && s.endDate ? `until ${formatDay(s.endDate, 'medium')}` : 'until the league lifts it';
    on(`susp:${s.id}`, () => toStaff(managersOf(staff, [s.teamId]), {
      kind: 'office-suspension', leagueId: l.id, key: `susp:${s.id}`, gameId: s.gameId,
      subject: `${s.personName} is suspended: ${length}`, heading: `${s.personName} is suspended`,
      lines: [`The ${l.name} suspended ${s.personName} (${full(s.teamId)}): ${length}, for ${s.infraction}.`, 'The games are counted from the schedule; the game sheets and rosters show who can’t play.'],
      button: { label: 'Open the league office', url: `${env.appUrl}/office/${l.slug}` },
    }, [s.createdBy]));
  }

  if (!cands.length) return 0;
  const done = new Set((await db.select({ key: alertsSent.key }).from(alertsSent).where(inArray(alertsSent.key, cands.map(c => c.key)))).map(r => r.key));
  let sent = 0;
  for (const c of cands) {
    if (done.has(c.key)) continue;
    if (await c.send()) sent++;
  }
  return sent;
}

// ---------------------------------------------------------------------------------------------
// A penalty to review: told half a minute after it's recorded or changed, if it still needs it
// ---------------------------------------------------------------------------------------------

/** Is this penalty still on the league's review list (the game live or final, recent, not decided)? */
async function stillToReview(leagueId: number, tz: string, ev: { id: number; gameId: number; playerId: number | null }, now: number) {
  const [g] = await db.select({ date: games.date, status: games.status, home: games.homeTeamId, away: games.awayTeamId }).from(games).where(eq(games.id, ev.gameId)).limit(1);
  if (!g || !['live', 'final'].includes(g.status) || g.date < addDays(todayIn(tz, now), -60)) return null;
  const [reviewed] = await db.select({ x: penaltyReviews.eventId }).from(penaltyReviews).where(eq(penaltyReviews.eventId, ev.id)).limit(1);
  if (reviewed) return null;
  const [suspended] = await db.select({ id: suspensions.id }).from(suspensions).where(and(eq(suspensions.leagueId, leagueId), or(
    // a suspension for this penalty, or one the office gave the player for this game (an automatic
    // suspension is for its own penalty only, as on the review list)
    eq(suspensions.eventId, ev.id), ev.playerId ? and(isNull(suspensions.ruleId), eq(suspensions.gameId, ev.gameId), eq(suspensions.playerId, ev.playerId)) : undefined,
  ))).limit(1);
  return suspended ? null : g;
}

/** The league's admins hear about a penalty for the review list, once. False when it isn't one (any more). */
export async function reviewAlert(leagueId: number, eventId: number, now = Date.now()): Promise<boolean> {
  const found = await penaltyToReview(leagueId, eventId);
  if (!found || found.league.status !== 'active') return false;
  const { league, event: ev } = found;
  const g = await stillToReview(league.id, league.timezone, ev, now);
  if (!g) return false;
  const who = ev.first || ev.last ? `${ev.first ?? ''} ${ev.last ?? ''}`.trim() : 'A bench penalty';
  const names = new Map((await db.select({ id: teams.id, abbr: teams.abbr, name: teams.name }).from(teams)
    .where(inArray(teams.id, [g.home, g.away]))).map(t => [t.id, t.abbr || t.name]));
  const team = ev.teamId ? names.get(ev.teamId) ?? '' : '';
  const what = `${ev.infraction || 'Penalty'}${ev.pim ? `, ${ev.pim} min` : ''}`;
  const line = `${who}${team ? ` (${team})` : ''}: ${what}, ${periodLabel(ev.period, league.rules.periods.count)} ${mmss(ev.elapsed)} of ${names.get(g.away) ?? '?'} at ${names.get(g.home) ?? '?'}, ${formatDay(g.date, 'medium')}.`;
  return toStaff(adminsOf(await leagueStaff(league.id)), {
    key: `discipline-review:${ev.id}`, kind: 'office-review', leagueId: league.id, gameId: ev.gameId,
    subject: `Penalty to review: ${who}${team ? ` (${team})` : ''}, ${ev.infraction || 'penalty'}`,
    heading: 'A penalty needs the league’s decision',
    lines: [line, 'It is on the review list: suspend, or mark it as needing no suspension.'],
    button: { label: 'Open the review list', url: `${env.appUrl}/office/${league.slug}/discipline` },
    push: { title: `Penalty to review: ${who}${team ? ` (${team})` : ''}`, body: what },
  });
}
