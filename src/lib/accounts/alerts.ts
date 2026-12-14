// Alert emails for fans, about the teams they follow: a game-day email in the morning, the final
// score, and games postponed or cancelled. Each is opt-in (account → Following & alerts), goes to a
// confirmed address only, and carries a link (and the List-Unsubscribe headers) that turns it off
// in one click. alerts_sent holds one row per email sent, so a retried job never sends twice.
// A league can turn its fans' alerts off, and choose the hour of the game-day email (Fans & alerts).
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { alertsSent, gameEvents, games, leagues, players, teamFollows, teams, users, venues } from '@/db/schema';
import type { AlertPrefs, LeagueSettings } from '@/db/schema/types';
import { fanAlertSettings, GAMEDAY_UNTIL } from './alert-settings';
import { hmac, safeEqual } from '@/lib/auth/tokens';
import { addDays, localParts, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { intlLocale, translator, type Locale, type Translator } from '@/lib/i18n';
import { mailLocale } from '@/lib/i18n/server';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { mailConfigured, sendMail, type MessageParts } from '@/lib/mail';
import { dayText, timeText } from '@/lib/site/i18n';
import { scorePicture } from '@/lib/site/story-image';
import { teamName } from '@/lib/text';
import { platformKey } from './keys';

// ---------------------------------------------------------------------------------------------
// What each person wants
// ---------------------------------------------------------------------------------------------

export type EmailAlertKind = 'gameday' | 'finals' | 'changes';
/** The alert settings as stored. */
export type Prefs = AlertPrefs;
type EmailPref = 'emailGameDay' | 'emailFinals' | 'emailChanges';

export const EMAIL_ALERTS: { kind: EmailAlertKind; pref: EmailPref; label: string; hint: string; name: string }[] = [
  { kind: 'gameday', pref: 'emailGameDay', label: 'Game day', hint: 'A morning email on days your teams play: who, when and where.', name: 'game-day emails' },
  { kind: 'finals', pref: 'emailFinals', label: 'Final scores', hint: 'The final score and the goal scorers as soon as your teams’ games end.', name: 'final score emails' },
  { kind: 'changes', pref: 'emailChanges', label: 'Postponed or cancelled', hint: 'When one of your teams’ games in the next few days is moved off the schedule.', name: 'emails about postponed and cancelled games' },
];
const PREF_OF: Record<EmailAlertKind, EmailPref> = { gameday: 'emailGameDay', finals: 'emailFinals', changes: 'emailChanges' };

export function prefsOf(raw: unknown): Prefs {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Prefs) : {};
}

/** Which alert emails are on (all off until chosen). */
export function emailAlertsOn(raw: unknown): Record<EmailAlertKind, boolean> {
  const p = prefsOf(raw);
  return { gameday: p.emailGameDay === true, finals: p.emailFinals === true, changes: p.emailChanges === true };
}

/** Change some settings, keeping every other one as it is. */
export async function setAlertPrefs(userId: number, patch: Partial<Record<keyof AlertPrefs, boolean>>): Promise<void> {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => typeof v === 'boolean'));
  if (!Object.keys(clean).length) return;
  await db.update(users).set({ alertPrefs: sql`coalesce(${users.alertPrefs}, '{}'::jsonb) || ${JSON.stringify(clean)}::jsonb` })
    .where(eq(users.id, userId));
}

/** Change some alert emails, keeping every other setting (phone alerts, staff emails) as it is. */
export async function setEmailAlerts(userId: number, on: Partial<Record<EmailAlertKind, boolean>>): Promise<void> {
  const patch: Partial<Record<EmailPref, boolean>> = {};
  for (const [k, v] of Object.entries(on) as [EmailAlertKind, boolean | undefined][]) if (typeof v === 'boolean') patch[PREF_OF[k]] = v;
  if (!Object.keys(patch).length) return;
  await db.update(users).set({ alertPrefs: sql`coalesce(${users.alertPrefs}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
    .where(eq(users.id, userId));
}

// ---------------------------------------------------------------------------------------------
// The link that turns them off
// ---------------------------------------------------------------------------------------------

/** office: the league office's emails to its staff; report: the daily report; all: every alert email. */
export type UnsubscribeKind = EmailAlertKind | 'office' | 'report' | 'all';
const UNSUB_KINDS: UnsubscribeKind[] = ['gameday', 'finals', 'changes', 'office', 'report', 'all'];
const UNSUB_NAMES: Record<'office' | 'report' | 'all', string> = { office: 'league office emails', report: 'daily report emails', all: 'alert emails' };

async function unsubSig(userId: number, kind: UnsubscribeKind): Promise<string> {
  return hmac(await platformKey('alerts.unsubscribe'), `unsub:${userId}:${kind}`).slice(0, 32);
}

/** A token for the link in an alert email: whoever has the email can turn that kind off (only that). */
export async function unsubscribeToken(userId: number, kind: UnsubscribeKind): Promise<string> {
  return `${userId}.${kind}.${await unsubSig(userId, kind)}`;
}

/** The address in the email's footer and in its List-Unsubscribe header (RFC 8058 one-click). */
export const unsubscribeUrl = (token: string) => `${env.appUrl}/unsubscribe/one-click?token=${encodeURIComponent(token)}`;

export interface UnsubscribeLink {
  userId: number;
  kind: UnsubscribeKind;
  email: string;
  /** what turning it off stops, in words */
  name: string;
}

export async function readUnsubscribeToken(token: unknown): Promise<UnsubscribeLink | null> {
  const m = /^(\d{1,10})\.([a-z]+)\.([A-Za-z0-9_-]{32})$/.exec(String(token ?? ''));
  if (!m) return null;
  const userId = Number(m[1]);
  const kind = m[2] as UnsubscribeKind;
  if (!UNSUB_KINDS.includes(kind) || !safeEqual(m[3], await unsubSig(userId, kind))) return null;
  const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return null;
  const name = kind === 'office' || kind === 'report' || kind === 'all' ? UNSUB_NAMES[kind] : EMAIL_ALERTS.find(a => a.kind === kind)!.name;
  return { userId, kind, email: u.email, name };
}

/** Turn one kind of alert email off, or all of them (office emails and the daily report too). */
export async function turnOffEmails(userId: number, kind: UnsubscribeKind): Promise<void> {
  const off: Partial<Record<keyof AlertPrefs, boolean>> = {};
  for (const a of EMAIL_ALERTS) if (kind === 'all' || kind === a.kind) off[a.pref] = false;
  if (kind === 'all' || kind === 'office') off.staffEmail = false;
  if (kind === 'all' || kind === 'report') off.dailyReport = false;
  await setAlertPrefs(userId, off);
}

// ---------------------------------------------------------------------------------------------
// Sending, once
// ---------------------------------------------------------------------------------------------

/**
 * Addresses mail can't reach (example.com, .test...): skipped once mail really goes out, so the
 * demo accounts don't bounce. Without mail set up, every message waits in the outbox to be read.
 */
export function deliverable(email: string): boolean {
  if (!mailConfigured()) return true;
  const domain = String(email).split('@')[1]?.toLowerCase() || '';
  return !!domain && !/(^|\.)(example\.(com|net|org)|test|example|invalid|localhost|local)$/.test(domain);
}

/** Claim an email before sending it: false when it was sent already (or is being sent). */
export async function claimAlert(key: string, info: { kind: string; leagueId?: number | null; gameId?: number | null; title?: string | null; emails?: number }): Promise<boolean> {
  const rows = await db.insert(alertsSent).values({
    key, kind: info.kind, leagueId: info.leagueId ?? null, gameId: info.gameId ?? null, title: info.title?.slice(0, 300) ?? null, emails: info.emails ?? 1,
  }).onConflictDoNothing().returning({ key: alertsSent.key });
  return rows.length > 0;
}

export async function releaseAlert(key: string): Promise<void> {
  await db.delete(alertsSent).where(eq(alertsSent.key, key));
}

/** Old email rows (fans', the office's, the daily report's): kept 60 days, long enough that no job retries past it. */
export async function pruneAlerts(now = Date.now()): Promise<number> {
  const gone = await db.delete(alertsSent)
    .where(and(lt(alertsSent.createdAt, new Date(now - 60 * 86_400_000)), sql`(${alertsSent.kind} like 'email-%' or ${alertsSent.kind} like 'office-%' or ${alertsSent.kind} like 'report%')`))
    .returning({ key: alertsSent.key });
  return gone.length;
}

interface Fan {
  id: number;
  email: string;
  name: string | null;
  timezone: string | null;
  /** the language of their emails (users.locale); none: each league's own */
  locale: string | null;
}

/** Followers of these teams who turned this email on (confirmed addresses, accounts in use). */
async function followersWanting(teamIds: number[], pref: EmailPref): Promise<Fan[]> {
  if (!teamIds.length) return [];
  const rows = await db.selectDistinct({ id: users.id, email: users.email, name: users.name, timezone: users.timezone, locale: users.locale })
    .from(users).innerJoin(teamFollows, eq(teamFollows.userId, users.id))
    .where(and(
      inArray(teamFollows.teamId, teamIds), isNull(users.disabledAt), isNotNull(users.emailVerifiedAt),
      sql`(${users.alertPrefs}->>${pref})::boolean is true`,
    ));
  return rows.filter(r => deliverable(r.email));
}

async function sendAlert(fan: Fan, kind: EmailAlertKind, m: { subject: string; heading: string; lines: string[]; sections?: { title: string; items: string[] }[]; button?: { label: string; url: string }; image?: MessageParts['image']; leagueId?: number | null; locale?: Locale }) {
  await sendMail({
    to: fan.email, userId: fan.id, kind: `alert-${kind}`, leagueId: m.leagueId ?? null,
    subject: m.subject, heading: m.heading, lines: m.lines, sections: m.sections, button: m.button, image: m.image,
    unsubscribe: unsubscribeUrl(await unsubscribeToken(fan.id, kind)), locale: m.locale ?? null,
  });
}

type TeamBits = { id: number; city: string; name: string; abbr: string };
export interface GameInfo {
  g: typeof games.$inferSelect;
  home: TeamBits;
  away: TeamBits;
  league: { id: number; slug: string; name: string; shortName: string | null; timezone: string; status: string; settings: LeagueSettings };
  venue: string | null;
}

/** A game to tell fans about: null when its league isn't running or has turned its fans' alerts off. */
export async function gameInfo(gameId: number): Promise<GameInfo | null> {
  const [g] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!g) return null;
  const [league] = await db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, timezone: leagues.timezone, status: leagues.status, settings: leagues.settings })
    .from(leagues).where(eq(leagues.id, g.leagueId)).limit(1);
  const ts = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(inArray(teams.id, [g.homeTeamId, g.awayTeamId]));
  const home = ts.find(t => t.id === g.homeTeamId);
  const away = ts.find(t => t.id === g.awayTeamId);
  if (!league || !home || !away || league.status !== 'active' || !fanAlertSettings(league.settings).on) return null;
  let venue = g.venueName;
  if (!venue && g.venueId) venue = (await db.select({ name: venues.name }).from(venues).where(eq(venues.id, g.venueId)).limit(1))[0]?.name ?? null;
  return { g, home, away, league, venue };
}

/** "Stallions 3, Wolves 2": the team ahead first (the visitors first when level). */
export function scoreLine(home: { name: string }, away: { name: string }, hs: number, as: number): string {
  return hs > as ? `${home.name} ${hs}, ${away.name} ${as}` : `${away.name} ${as}, ${home.name} ${hs}`;
}

/** The final score, who scored ("STA: Smith 2, Jones") and who won it after regulation, in t's language (English by default). */
export async function finalStory(x: GameInfo, t: Translator = translator('en')): Promise<{ title: string; lines: string[]; scorers: string[] }> {
  const g = x.g;
  const goals = await db.select({ teamId: gameEvents.teamId, last: players.lastName }).from(gameEvents)
    .leftJoin(players, eq(players.id, gameEvents.playerId))
    .where(and(eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'goal')))
    .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id));
  const lines: string[] = [];
  if (g.finalType === 'OT' && goals.length && goals[goals.length - 1].last) {
    lines.push(t('{player} won it in overtime.', { player: goals[goals.length - 1].last! }));
  } else if (g.finalType === 'SO') {
    const w = g.soWinnerTeamId === x.home.id ? x.home : g.soWinnerTeamId === x.away.id ? x.away : null;
    if (w) lines.push(t('The {team} won the shootout.', { team: w.name }));
  }
  const byTeam = (t: TeamBits) => {
    const n = new Map<string, number>();
    for (const e of goals) if (e.teamId === t.id && e.last) n.set(e.last, (n.get(e.last) || 0) + 1);
    return n.size ? `${t.abbr}: ${[...n].map(([k, c]) => (c > 1 ? `${k} ${c}` : k)).join(', ')}` : null;
  };
  const scorers = [byTeam(x.away), byTeam(x.home)].filter((s): s is string => !!s);
  const score = scoreLine(x.home, x.away, g.homeScore, g.awayScore);
  const title = g.finalType === 'OT' ? t('Final (OT): {score}', { score }) : g.finalType === 'SO' ? t('Final (SO): {score}', { score }) : t('Final: {score}', { score });
  return { title, lines, scorers };
}

/** Today in the league, or yesterday (a late game ends after midnight). */
export function nearToday(day: string, tz: string, now: number, back: number, ahead: number): boolean {
  const today = todayIn(tz, now);
  return day >= addDays(today, -back) && day <= addDays(today, ahead);
}

// ---------------------------------------------------------------------------------------------
// The three emails
// ---------------------------------------------------------------------------------------------

/** The final score to the followers of both teams. */
export async function sendFinalEmails(gameId: number, now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  if (!x || x.g.status !== 'final' || !nearToday(x.g.date, x.league.timezone, now, 1, 0)) return { sent: 0 };
  const fans = await followersWanting([x.home.id, x.away.id], 'emailFinals');
  if (!fans.length) return { sent: 0 };
  // each fan in their language (theirs, else the league's)
  const stories = new Map<Locale, Awaited<ReturnType<typeof finalStory>>>();
  const storyIn = async (l: Locale) => stories.get(l) ?? stories.set(l, await finalStory(x, translator(l))).get(l)!;
  const url = await leagueAbsoluteUrl(x.league, `/games/${x.g.id}`);
  // the score picture the game's link shows, under the heading (served from the platform's own address)
  const picture = `${env.appUrl}${scorePicture(x.g.id, { version: x.g.version })}`;
  let sent = 0;
  for (const fan of fans) {
    const locale = mailLocale(fan.locale, x.league.settings);
    const t = translator(locale);
    const f = await storyIn(locale);
    const key = `final:${x.g.id}:u${fan.id}`;
    if (!(await claimAlert(key, { kind: 'email-final', leagueId: x.league.id, gameId: x.g.id, title: f.title }))) continue;
    try {
      await sendAlert(fan, 'finals', {
        leagueId: x.league.id, subject: f.title, heading: f.title, locale,
        image: { url: picture, alt: f.title, width: 1200, height: 630 },
        lines: [
          t('{away} at {home}, {date}.', { away: teamName(x.away), home: teamName(x.home), date: dayText(t, x.g.date, 'long') }),
          ...f.lines,
          ...(f.scorers.length ? [t('Goals: {list}', { list: f.scorers.join(' · ') })] : []),
        ],
        button: { label: t('See the box score'), url },
      });
      sent++;
    } catch (err) {
      await releaseAlert(key); // tried again with the job
      throw err;
    }
  }
  return { sent };
}

/** A game in the next few days postponed or cancelled. */
export async function sendChangeEmails(gameId: number, status: 'postponed' | 'cancelled', now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  if (!x || x.g.status !== status || !nearToday(x.g.date, x.league.timezone, now, 0, 2)) return { sent: 0 };
  const fans = await followersWanting([x.home.id, x.away.id], 'emailChanges');
  if (!fans.length) return { sent: 0 };
  const url = await leagueAbsoluteUrl(x.league, `/games/${x.g.id}`);
  let sent = 0;
  for (const fan of fans) {
    const locale = mailLocale(fan.locale, x.league.settings);
    const t = translator(locale);
    const day = dayText(t, x.g.date, 'long');
    const when = x.g.time ? t('{day} at {time}', { day, time: timeText(t, x.g.time) }) : day;
    const vars = { when, venue: x.venue ?? '', away: x.away.name, home: x.home.name };
    const title = status === 'postponed' ? t('Postponed: {away} at {home}', vars) : t('Cancelled: {away} at {home}', vars);
    const line = status === 'postponed'
      ? (x.venue ? t('The game on {when} at {venue} is postponed. The new date will be on the schedule.', vars) : t('The game on {when} is postponed. The new date will be on the schedule.', vars))
      : (x.venue ? t("The game on {when} at {venue} won't be played.", vars) : t("The game on {when} won't be played.", vars));
    const key = `${status}:${x.g.id}:u${fan.id}`;
    if (!(await claimAlert(key, { kind: 'email-change', leagueId: x.league.id, gameId: x.g.id, title }))) continue;
    try {
      await sendAlert(fan, 'changes', { leagueId: x.league.id, subject: title, heading: title, lines: [line], button: { label: t('See the schedule'), url }, locale });
      sent++;
    } catch (err) {
      await releaseAlert(key);
      throw err;
    }
  }
  return { sent };
}

function zoneAbbr(tz: string, at: number, locale: Locale = 'en'): string {
  try {
    return new Intl.DateTimeFormat(locale === 'fr' ? intlLocale(locale) : 'en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(at)).find(p => p.type === 'timeZoneName')?.value || '';
  } catch {
    return '';
  }
}

/**
 * Game-day emails: once a day for each fan who wants them, from the league's hour in the morning
 * (8 unless it chose another; the fan's time zone, or their team's) until 8 at night, about their
 * teams' games still to come today. One email whatever the number of teams and leagues. Runs every
 * 15 minutes.
 */
export async function sendGameDayEmails(now = Date.now()): Promise<{ sent: number }> {
  const fans = await db.select({
    id: users.id, email: users.email, name: users.name, timezone: users.timezone, locale: users.locale, teamId: teamFollows.teamId, leagueId: teamFollows.leagueId,
  }).from(users).innerJoin(teamFollows, eq(teamFollows.userId, users.id))
    .where(and(isNull(users.disabledAt), isNotNull(users.emailVerifiedAt), sql`(${users.alertPrefs}->>'emailGameDay')::boolean is true`));
  if (!fans.length) return { sent: 0 };

  // today's games still to come, in each league's own time
  const leagueIds = [...new Set(fans.map(f => f.leagueId))];
  const ls = (await db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, timezone: leagues.timezone, settings: leagues.settings })
    .from(leagues).where(and(inArray(leagues.id, leagueIds), eq(leagues.status, 'active'))))
    .map(l => ({ ...l, alerts: fanAlertSettings(l.settings) })).filter(l => l.alerts.on);
  if (!ls.length) return { sent: 0 };
  const today = new Map(ls.map(l => [l.id, localParts(now, l.timezone)]));
  const days = [...new Set([...today.values()].map(p => p.date))];
  const rows = await db.select().from(games).where(and(
    inArray(games.leagueId, ls.map(l => l.id)), inArray(games.date, days), eq(games.status, 'scheduled'), eq(games.autoCancelled, false),
  )).orderBy(asc(games.startsAt), asc(games.time), asc(games.id));
  const upcoming = rows.filter(g => {
    const t = today.get(g.leagueId);
    return !!t && g.date === t.date && (!g.time || g.time.slice(0, 5) > t.time);
  });
  if (!upcoming.length) return { sent: 0 };
  const teamIds = [...new Set(upcoming.flatMap(g => [g.homeTeamId, g.awayTeamId]))];
  const tm = new Map((await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(inArray(teams.id, teamIds))).map(t => [t.id, t]));
  const venueIds = [...new Set(upcoming.map(g => g.venueId).filter((v): v is number => !!v))];
  const vn = new Map(venueIds.length ? (await db.select({ id: venues.id, name: venues.name }).from(venues).where(inArray(venues.id, venueIds))).map(v => [v.id, v.name]) : []);
  const byTeam = new Map<number, typeof upcoming>();
  for (const g of upcoming) for (const id of [g.homeTeamId, g.awayTeamId]) byTeam.set(id, [...(byTeam.get(id) || []), g]);
  const leagueOf = new Map(ls.map(l => [l.id, l]));

  // each fan's games, and whether it's their morning yet
  const people = new Map<number, { fan: Fan; games: Map<number, (typeof upcoming)[number]> }>();
  for (const f of fans) {
    const mine = byTeam.get(f.teamId);
    if (!mine || !deliverable(f.email)) continue;
    const p = people.get(f.id) ?? { fan: { id: f.id, email: f.email, name: f.name, timezone: f.timezone, locale: f.locale }, games: new Map() };
    for (const g of mine) p.games.set(g.id, g);
    people.set(f.id, p);
  }
  const due: { fan: Fan; list: (typeof upcoming)[number][]; tz: string; key: string; date: string }[] = [];
  for (const { fan, games: gs } of people.values()) {
    const list = [...gs.values()].sort((a, b) => (a.startsAt?.getTime() ?? 0) - (b.startsAt?.getTime() ?? 0) || a.id - b.id);
    const first = leagueOf.get(list[0].leagueId)!;
    const tz = fan.timezone || first.timezone;
    const local = localParts(now, tz);
    const hour = Number(local.time.slice(0, 2));
    if (hour < first.alerts.gamedayHour || hour >= GAMEDAY_UNTIL) continue;
    due.push({ fan, list, tz, key: `gameday:${local.date}:u${fan.id}`, date: local.date });
  }
  if (!due.length) return { sent: 0 };
  const done = new Set((await db.select({ key: alertsSent.key }).from(alertsSent).where(inArray(alertsSent.key, due.map(d => d.key)))).map(r => r.key));

  let sent = 0;
  for (const d of due) {
    if (done.has(d.key)) continue;
    const oneLeague = new Set(d.list.map(g => g.leagueId)).size === 1;
    // their language (theirs, else the league of their first game)
    const locale = mailLocale(d.fan.locale, leagueOf.get(d.list[0].leagueId)!.settings);
    const t = translator(locale);
    const line = (g: (typeof upcoming)[number]) => {
      const l = leagueOf.get(g.leagueId)!;
      const home = tm.get(g.homeTeamId), away = tm.get(g.awayTeamId);
      const abbr = d.tz !== l.timezone ? ` ${zoneAbbr(l.timezone, now, locale)}` : '';
      const where = g.venueName || (g.venueId ? vn.get(g.venueId) : null);
      return `${timeText(t, g.time)}${g.time ? abbr : ''}: ${t('{away} at {home}', { away: teamName(away), home: teamName(home) })}${where ? `, ${where}` : ''}${oneLeague ? '' : ` (${l.shortName || l.name})`}`;
    };
    const one = d.list.length === 1 ? d.list[0] : null;
    const subject = one
      ? t('Game day: {away} at {home}, {time}', { away: String(tm.get(one.awayTeamId)?.name), home: String(tm.get(one.homeTeamId)?.name), time: timeText(t, one.time) })
      : t('Game day: {n} games today', { n: d.list.length });
    if (!(await claimAlert(d.key, { kind: 'email-gameday', leagueId: oneLeague ? d.list[0].leagueId : null, gameId: one?.id ?? null, title: subject }))) continue;
    try {
      const button = one
        ? { label: t('See the game'), url: await leagueAbsoluteUrl(leagueOf.get(one.leagueId)!, `/games/${one.id}`) }
        : { label: t('Open My Hockey'), url: `${env.appUrl}/my` };
      await sendAlert(d.fan, 'gameday', {
        leagueId: oneLeague ? d.list[0].leagueId : null, subject, heading: t('Game day!'), locale,
        lines: [dayText(t, d.list[0].date, 'long')],
        sections: [{ title: one ? t('Your game') : t('Your games'), items: d.list.map(line) }],
        button,
      });
      sent++;
    } catch (err) {
      await releaseAlert(d.key);
      throw err;
    }
  }
  return { sent };
}
