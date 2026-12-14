// The score bar's data, on the server: a game's score, clock, shots and the penalties that leave
// a team short-handed (./logic.ts works out the power play from them), the game a camera is
// showing, and the addresses the office hands out.
//
// The overlay lives on the platform's own address only (a league's domain doesn't serve
// /overlay), so the addresses are absolute and the state answers allow any origin: the watch
// page on a league's own domain reads them from there.
import 'server-only';
import { inArray } from 'drizzle-orm';
import { db } from '@/db';
import { teams } from '@/db/schema';
import { leaguePlanState } from '@/lib/billing/standing';
import { cached, scopes } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';
import { getLeagueBySlug, type League } from '@/lib/leagues';
import { loadRules, loadSheet } from '@/lib/scoring/server';
import { dayText, timeText } from '@/lib/site/i18n';
import { penaltyWindows } from '@/lib/scoring/strength';
import { periodLengths } from '@/lib/scoring/time';
import { mediaUrl } from '@/lib/storage-url';
import { contrastText, safeColor, teamName } from '@/lib/text';
import { pickGame, toCandidate } from '@/lib/video/match';
import { leagueCamera } from '@/lib/video/office';
import { cameraGames, type CameraRow } from '@/lib/video/state';
import type { PenaltySpan, ScoreBarState, ScoreBarTeam } from './logic';

/** The bar of one game, for anyone (it shows what the league's site shows). */
export const overlayAddress = (slug: string, gameId: number) => `${env.appUrl}/overlay/${slug}/${gameId}`;
/** The bar that follows a camera from game to game. */
export const cameraOverlayAddress = (slug: string, cameraId: number) => `${env.appUrl}/overlay/${slug}/camera/${cameraId}`;
/** The state the bar over the watch page reads (from any of the league's addresses). */
export const stateAddress = (slug: string, gameId: number) => `${overlayAddress(slug, gameId)}/state`;

export const idOf = (s: string) => (/^\d{1,10}$/.test(s) && Number(s) < 2 ** 31 ? Number(s) : null);

/** The league of an overlay address: a league whose site is up. */
export async function overlayLeague(slug: string): Promise<League | null> {
  const league = /^[a-z0-9-]{1,64}$/.test(slug) ? await getLeagueBySlug(slug) : null;
  if (!league || league.status !== 'active') return null;
  if ((await leaguePlanState(league.id)).standing.sitePaused) return null;
  return league;
}

/** A game's bar, or null when the league has no such game. Kept until the game changes. Its words are in the league's language. */
export function scoreBarState(league: League, gameId: number): Promise<ScoreBarState | null> {
  if (!Number.isInteger(gameId) || gameId <= 0 || gameId >= 2 ** 31) return Promise.resolve(null);
  const locale = leagueLocale(league.settings);
  return cached(`scorebar:${league.id}:${gameId}:${locale}`, [scopes.game(gameId), scopes.league(league.id)], () => build(league, gameId), 15_000);
}

async function build(league: League, gameId: number): Promise<ScoreBarState | null> {
  const loaded = await loadSheet(db, gameId);
  if (!loaded || loaded.row.leagueId !== league.id) return null;
  const { row, sheet } = loaded;
  const t = translator(leagueLocale(league.settings));
  const teamRows = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, primaryColor: teams.primaryColor, logoKey: teams.logoKey })
    .from(teams).where(inArray(teams.id, [row.homeTeamId, row.awayTeamId]));
  const side = (id: number): ScoreBarTeam => {
    const tm = teamRows.find(x => x.id === id);
    const color = safeColor(tm?.primaryColor, '#334155');
    return {
      id,
      abbr: (tm?.abbr.trim() || tm?.name.slice(0, 3) || '?').toUpperCase(),
      fullName: tm ? teamName(tm).trim() : t('Team'),
      color,
      text: contrastText(color),
      logo: mediaUrl(tm?.logoKey),
    };
  };

  const p = league.rules.periods;
  let regulation = p.count;
  let lengths = periodLengths(p.count, p.minutes, p.otMinutes, p.playoffOtMinutes, row.gameType);
  let pens: PenaltySpan[] = [];
  if (row.status === 'live') {
    const { rules } = await loadRules(db, row, league.rules);
    regulation = rules.regulation;
    lengths = rules.periodLengths;
    pens = penaltyWindows(sheet, rules)
      .filter(w => w.counts && w.end > w.start)
      .map(w => ({ teamId: w.teamId, start: w.start, end: w.end }));
  }

  const shots = { home: 0, away: 0 };
  for (const s of sheet.shots) {
    if (s.teamId === row.homeTeamId) shots.home += Number(s.shots) || 0;
    else if (s.teamId === row.awayTeamId) shots.away += Number(s.shots) || 0;
  }
  const scored = (teamId: number) => sheet.shootout.filter(x => x.teamId === teamId && x.scored).length;
  const shootout = row.status === 'live' && sheet.shootout.length > 0 && (row.period ?? 0) > regulation
    ? { home: scored(row.homeTeamId), away: scored(row.awayTeamId) }
    : null;
  const today = todayIn(league.timezone);
  const start = row.date === today ? timeText(t, row.time, 'Today') : dayText(t, row.date, 'day');

  return {
    id: row.id,
    leagueId: row.leagueId,
    status: row.status,
    period: row.period ?? 0,
    intermission: !!row.intermission,
    clockMode: row.clockMode,
    clockRemainingMs: row.clockRemainingMs,
    clockRunning: !!row.clockRunning,
    clockStartedAt: row.clockStartedAt ? row.clockStartedAt.getTime() : null,
    homeScore: row.homeScore ?? 0,
    awayScore: row.awayScore ?? 0,
    finalType: row.finalType,
    version: row.version,
    regulation,
    periodLengths: lengths,
    start,
    home: side(row.homeTeamId),
    away: side(row.awayTeamId),
    shots,
    pens,
    shootout,
  };
}

/** A camera of the league, for its overlay address. */
export function overlayCamera(league: League, cameraId: number): Promise<CameraRow | null> {
  return leagueCamera(league.id, cameraId);
}

/**
 * The game a camera's bar shows now: the one under way, else the next to start (within 3 hours:
 * the warm-up), else one that just ended (for 3 hours). Null between games.
 */
export async function cameraGameId(league: League, cam: CameraRow, now = Date.now()): Promise<number | null> {
  const today = todayIn(league.timezone, now);
  const list = await cameraGames(cam, addDays(today, -1), addDays(today, 1));
  return pickGame(list.map(g => toCandidate(g, league.timezone)), now, true);
}
