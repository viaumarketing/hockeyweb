// Phone alerts for fans about the teams they follow: the game starting, each goal (sent half a
// minute after it is recorded and read again then, so a goal taken back never goes out and a
// corrected one goes out right), the final score, and games postponed or cancelled. They go to each
// device a fan turned alerts on for; each kind is on unless the fan turned it off. alerts_sent keeps
// one row per alert, so none goes out twice.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameEvents, players, pushSubscriptions, teamFollows, users } from '@/db/schema';
import type { AlertPrefs } from '@/db/schema/types';
import { mmss } from '@/lib/hockey/format';
import { resolveSettings } from '@/lib/hockey/settings';
import { translator, type Locale, type Translator } from '@/lib/i18n';
import { leagueLocale, mailLocale } from '@/lib/i18n/server';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { dayText, periodText, timeText } from '@/lib/site/i18n';
import { claimAlert, finalStory, gameInfo, nearToday, releaseAlert, scoreLine, type GameInfo } from './alerts';
import { notePush, pushTo, type PushMessage, type PushOptions } from './push';

export type PushPref = 'gameStart' | 'goals' | 'finals' | 'changes';
export const PUSH_ALERTS: { pref: PushPref; label: string; hint: string }[] = [
  { pref: 'gameStart', label: 'Game starts', hint: 'When one of your teams’ games goes live.' },
  { pref: 'goals', label: 'Goals', hint: 'Each goal and the score, half a minute after it’s scored.' },
  { pref: 'finals', label: 'Final scores', hint: 'The final score when the game ends.' },
  { pref: 'changes', label: 'Postponed or cancelled', hint: 'A game in the next few days moved off the schedule.' },
];

/** Which phone alerts are on (each on until turned off). */
export function pushAlertsOn(raw: unknown): Record<PushPref, boolean> {
  const p = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as AlertPrefs;
  return { gameStart: p.gameStart !== false, goals: p.goals !== false, finals: p.finals !== false, changes: p.changes !== false };
}

/** Followers of these teams who have a device and this alert on, with the language of their alerts. */
async function fansWithDevices(teamIds: number[], pref: PushPref): Promise<{ id: number; locale: string | null }[]> {
  return db.selectDistinct({ id: users.id, locale: users.locale }).from(users)
    .innerJoin(teamFollows, eq(teamFollows.userId, users.id))
    .innerJoin(pushSubscriptions, eq(pushSubscriptions.userId, users.id))
    .where(and(inArray(teamFollows.teamId, teamIds), isNull(users.disabledAt), sql`coalesce((${users.alertPrefs}->>${pref})::boolean, true)`));
}

/** One alert to the fans who want it, each in their language (theirs, else the league's): `m` writes it in one. */
async function send(x: GameInfo, key: string, kind: string, pref: PushPref, m: (t: Translator) => PushMessage, o: PushOptions): Promise<{ sent: number }> {
  const fans = await fansWithDevices([x.home.id, x.away.id], pref);
  if (!fans.length) return { sent: 0 };
  const groups = new Map<Locale, number[]>();
  for (const f of fans) {
    const l = mailLocale(f.locale, x.league.settings);
    groups.set(l, [...(groups.get(l) ?? []), f.id]);
  }
  const shown = m(translator(leagueLocale(x.league.settings)));
  if (!(await claimAlert(key, { kind, leagueId: x.league.id, gameId: x.g.id, title: `${shown.title}${shown.body ? ` · ${shown.body}` : ''}`, emails: 0 }))) return { sent: 0 };
  let sent = 0;
  try {
    for (const [l, ids] of groups) {
      const r = await pushTo(ids, m(translator(l)), o);
      await notePush(key, r);
      sent += r.delivered;
    }
    return { sent };
  } catch (err) {
    // tried again with the job, unless some fans have it already
    if (!sent) await releaseAlert(key);
    throw err;
  }
}

const gameUrl = (x: GameInfo) => leagueAbsoluteUrl(x.league, `/games/${x.g.id}`);

/** The game went live. */
export async function sendStartPush(gameId: number, now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  if (!x || x.g.status !== 'live' || !nearToday(x.g.date, x.league.timezone, now, 1, 0)) return { sent: 0 };
  const url = await gameUrl(x);
  return send(x, `push-start:${x.g.id}`, 'push-start', 'gameStart', t => ({
    title: t('Game on: {away} at {home}', { away: x.away.name, home: x.home.name }),
    body: x.venue ? t('{venue}. Follow it live.', { venue: x.venue }) : t('Follow it live.'),
    url, tag: `game-${x.g.id}`,
  }), { ttl: 1800, urgency: 'high' });
}

/** A goal, half a minute on: still there, still a goal, the game still going. */
export async function sendGoalPush(gameId: number, eventId: number, now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  // a game made final meanwhile gets the final score instead
  if (!x || x.g.status !== 'live' || !nearToday(x.g.date, x.league.timezone, now, 1, 0)) return { sent: 0 };
  const goals = await db.select({ id: gameEvents.id, teamId: gameEvents.teamId, period: gameEvents.period, elapsed: gameEvents.elapsed, playerId: gameEvents.playerId, a1: gameEvents.assist1Id, a2: gameEvents.assist2Id })
    .from(gameEvents).where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.type, 'goal')))
    .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id));
  const i = goals.findIndex(e => e.id === eventId);
  if (i < 0) return { sent: 0 }; // taken back
  const ev = goals[i];
  const team = ev.teamId === x.home.id ? x.home : ev.teamId === x.away.id ? x.away : null;
  if (!team) return { sent: 0 };
  const upTo = goals.slice(0, i + 1);
  const hs = upTo.filter(e => e.teamId === x.home.id).length;
  const as = upTo.filter(e => e.teamId === x.away.id).length;
  const ids = [ev.playerId, ev.a1, ev.a2].filter((v): v is number => !!v);
  const names = new Map(ids.length ? (await db.select({ id: players.id, first: players.firstName, last: players.lastName }).from(players).where(inArray(players.id, ids)))
    .map(p => [p.id, `${p.first ? `${p.first.slice(0, 1)}. ` : ''}${p.last}`.trim()]) : []);
  const scorer = ev.playerId ? names.get(ev.playerId) : null;
  const assists = [ev.a1, ev.a2].map(a => (a ? names.get(a) : null)).filter((s): s is string => !!s);
  const regulation = resolveSettings(x.league.settings).periods.count;
  const score = scoreLine(x.home, x.away, hs, as);
  const url = await gameUrl(x);
  return send(x, `push-goal:${eventId}`, 'push-goal', 'goals', t => {
    const when = `${periodText(t, ev.period, regulation)} ${mmss(ev.elapsed)}`;
    const who = scorer
      ? (assists.length ? `${scorer} (${assists.join(', ')})` : t('{player} (unassisted)', { player: scorer }))
      : t('{team} goal', { team: team.name });
    return { title: t('Goal {team}! {score}', { team: team.name, score }), body: `${who} · ${when}`, url, tag: `game-${x.g.id}` };
  }, { ttl: 1800, urgency: 'high' });
}

/** The final score. */
export async function sendFinalPush(gameId: number, now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  if (!x || x.g.status !== 'final' || !nearToday(x.g.date, x.league.timezone, now, 1, 0)) return { sent: 0 };
  const stories = new Map<Locale, Awaited<ReturnType<typeof finalStory>>>();
  for (const l of ['en', 'fr'] as const) stories.set(l, await finalStory(x, translator(l)));
  const url = await gameUrl(x);
  return send(x, `push-final:${x.g.id}`, 'push-final', 'finals', t => {
    const f = stories.get(t.locale)!;
    return {
      title: f.title,
      body: f.scorers.length ? t('Goals: {list}', { list: f.scorers.join(' · ') }) : t('{away} at {home}', { away: x.away.name, home: x.home.name }),
      url, tag: `game-${x.g.id}`,
    };
  }, { ttl: 6 * 3600 });
}

/** A game in the next few days postponed or cancelled. */
export async function sendChangePush(gameId: number, status: 'postponed' | 'cancelled', now = Date.now()): Promise<{ sent: number }> {
  const x = await gameInfo(gameId);
  if (!x || x.g.status !== status || !nearToday(x.g.date, x.league.timezone, now, 0, 2)) return { sent: 0 };
  const url = await gameUrl(x);
  return send(x, `push-${status}:${x.g.id}`, 'push-change', 'changes', t => {
    const when = `${dayText(t, x.g.date, 'medium')}${x.g.time ? `, ${timeText(t, x.g.time)}` : ''}`;
    const vars = { when, away: x.away.name, home: x.home.name };
    return {
      title: status === 'postponed' ? t('Postponed: {away} at {home}', vars) : t('Cancelled: {away} at {home}', vars),
      body: status === 'postponed' ? t('The game on {when} is postponed.', vars) : t('The game on {when} won’t be played.', vars),
      url, tag: `game-${x.g.id}`,
    };
  }, { ttl: 24 * 3600 });
}
