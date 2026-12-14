// Shot charts, for a league that records where shots came from (settings.shotMap). The scoring
// console saves each spot in shot_locations, on the half of the ice the shooting team attacks: x from
// 0 at the centre red line to 1000 at the end boards (the goal line at about 890), y from 0 to 1000
// across the ice, left to right as the shooter faces the net. 1000 x-units are the 100 feet from the
// red line to the boards; the ice is 85 feet wide.
//
// The pure part (the drawing's coordinates, the areas of the ice, counts and the summary a screen
// reader reads) is unit tested; the loaders at the bottom read the database. The ShotMap component
// (src/components/site/ShotMap.tsx) only draws what these give it. The words (the summary, the
// period filter, when each shot came) are in the visitor's language: the builders take a translator,
// English by default; the loaders use the league site's.
import 'server-only';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { games, shotLocations } from '@/db/schema';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { leaguePlayers, leagueTeams, type GameDetail, type GameType } from '@/lib/hockey/queries';
import { translator, type Translator } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import type { League } from '@/lib/leagues';
import { dayText, pctIn, periodText, periodWord } from './i18n';

const EN = translator('en');

export type SpotKind = 'shot' | 'goal' | 'miss' | 'block';
export const SPOT_KINDS: SpotKind[] = ['goal', 'shot', 'miss', 'block'];
export const SPOT_LABEL: Record<SpotKind, string> = { goal: 'Goal', shot: 'Shot on goal', miss: 'Missed the net', block: 'Blocked' };

export type ShotArea = 'slot' | 'left' | 'right' | 'point' | 'other';
export const AREAS: ShotArea[] = ['slot', 'left', 'right', 'point', 'other'];
export const AREA_LABEL: Record<ShotArea, string> = { slot: 'Slot', left: 'Left circle', right: 'Right circle', point: 'Point', other: 'Other' };

/** The drawing is in feet: 85 wide, 100 from the end boards (top) to the red line (bottom). */
export const RINK = { width: 85, length: 100, goalLine: 11, blueLine: 75, dotOut: 31, dotSide: 22, circle: 15, corner: 28 } as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Feet from the end boards (d) and from the middle of the ice (w: negative on the shooter's left). */
export function feetOf(x: number, y: number): { d: number; w: number } {
  return { d: (1000 - clamp(x, 0, 1000)) / 10, w: (clamp(y, 0, 1000) - 500) * (RINK.width / 1000) };
}

/** Where a spot sits on the drawing (net at the top, the shooter's left on the left), in feet. */
export function toDrawing(x: number, y: number): { cx: number; cy: number } {
  const { d, w } = feetOf(x, y);
  const r = (n: number) => Math.round(n * 10) / 10;
  return { cx: r(w + RINK.width / 2), cy: r(d) };
}

// the "home plate": from the goal posts out to the faceoff dots, then straight out to the tops of the
// circles. Points in (d, w), in order around it (it's convex).
const HOME_PLATE: [number, number][] = [[11, -3], [31, -22], [46, -22], [46, 22], [31, 22], [11, 3]];

function inConvex(poly: [number, number][], d: number, w: number): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [d1, w1] = poly[i];
    const [d2, w2] = poly[(i + 1) % poly.length];
    const cross = (d2 - d1) * (w - w1) - (w2 - w1) * (d - d1);
    if (cross === 0) continue; // on an edge: inside
    const s = Math.sign(cross);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/**
 * The area of the ice a spot is in: the slot (the home plate in front of the net), the left or right
 * faceoff circle outside it, the point (between the tops of the circles and the blue line), or other
 * (behind the net, along the boards, the neutral zone).
 */
export function areaOf(x: number, y: number): ShotArea {
  const { d, w } = feetOf(x, y);
  if (inConvex(HOME_PLATE, d, w)) return 'slot';
  for (const side of [-1, 1]) {
    if (Math.hypot(d - RINK.dotOut, w - side * RINK.dotSide) <= RINK.circle) return side < 0 ? 'left' : 'right';
  }
  if (d > RINK.dotOut + RINK.circle && d <= RINK.blueLine + 1) return 'point';
  return 'other';
}

export interface Tally {
  attempts: number;
  /** shots on goal, goals included */
  onGoal: number;
  goals: number;
  missed: number;
  blocked: number;
  /** goals over shots on goal; null with no shots on goal */
  pct: number | null;
}

export function tally(spots: { kind: string }[]): Tally {
  const t = { attempts: spots.length, onGoal: 0, goals: 0, missed: 0, blocked: 0 };
  for (const s of spots) {
    if (s.kind === 'goal') { t.goals++; t.onGoal++; } else if (s.kind === 'miss') t.missed++;
    else if (s.kind === 'block') t.blocked++;
    else t.onGoal++;
  }
  return { ...t, pct: t.onGoal ? t.goals / t.onGoal : null };
}

export interface AreaRow extends Tally { area: ShotArea; label: string }

/** Counts and shooting percentage for each area of the ice, in AREAS order (every area, even empty). */
export function areaRows(spots: { kind: string; area: ShotArea }[]): AreaRow[] {
  return AREAS.map(area => ({ area, label: AREA_LABEL[area], ...tally(spots.filter(s => s.area === area)) }));
}

/** 16.7% (one decimal), or a dash. */
export const pctText = (p: number | null): string => (p == null ? '–' : `${(p * 100).toFixed(1)}%`);

/**
 * The sentence a screen reader reads for a map: what the dots show. `where`: "in the 2nd period", in
 * the language of `tr`.
 */
export function shotSummary(t: Tally, areas: AreaRow[], where?: string | null, tr: Translator = EN): string {
  if (!t.attempts) return where ? tr('No shot attempts recorded {where}.', { where }) : tr('No shot attempts recorded.');
  const list = tr('{a}, {b}, {c} and {d}', {
    a: tr.n(t.goals, '{n} goal', '{n} goals'),
    b: tr.n(t.onGoal - t.goals, '{n} other shot on goal', '{n} other shots on goal'),
    c: tr.n(t.missed, '{n} missed the net|one', '{n} missed the net'),
    d: tr.n(t.blocked, '{n} blocked|one', '{n} blocked'),
  });
  let s = where
    ? tr.n(t.attempts, '{n} shot attempt {where}: {list}.', '{n} shot attempts {where}: {list}.', { where, list })
    : tr.n(t.attempts, '{n} shot attempt: {list}.', '{n} shot attempts: {list}.', { list });
  if (t.onGoal) {
    s += ` ${tr.n(t.onGoal, '{goals} of {n} shot on goal went in ({pct}).', '{goals} of {n} shots on goal went in ({pct}).', { goals: t.goals, pct: pctIn(tr, pctText(t.pct)) })}`;
  }
  const top = [...areas].sort((a, b) => b.attempts - a.attempts)[0];
  if (top && top.attempts > 0 && areas.filter(a => a.attempts === top.attempts).length === 1) {
    // one whole sentence an area: 'Most came from the slot (3).'
    const most = top.area === 'other' ? 'Most came from other parts of the ice ({n}).' : `Most came from the ${AREA_LABEL[top.area].toLowerCase()} ({n}).`;
    s += ` ${tr(most, { n: top.attempts })}`;
  }
  return s;
}

// ---------------------------------------------------------------------------------------------
// What the component draws
// ---------------------------------------------------------------------------------------------

export interface MapSpot {
  id: number;
  /** on the drawing, in feet (see toDrawing) */
  cx: number;
  cy: number;
  kind: SpotKind;
  area: ShotArea;
  period: number;
  /** "2nd 12:34", "OT", or the game for a season map */
  when: string;
  who: string | null;
}

export interface ShotView {
  tally: Tally;
  areas: AreaRow[];
  summary: string;
}

export interface ShotSide {
  key: string;
  title: string;
  spots: MapSpot[];
  /** by filter key: 'all', or a period number */
  views: Record<string, ShotView>;
}

export interface ShotMapData {
  sides: ShotSide[];
  /** the period filter (All, 1st, 2nd...); empty when there is nothing to filter */
  filters: { key: string; label: string }[];
}

export interface SpotRow {
  id: number;
  teamId: number;
  playerId: number | null;
  period: number;
  elapsed: number | null;
  x: number;
  y: number;
  kind: string;
}

const isKind = (k: string): k is SpotKind => (SPOT_KINDS as string[]).includes(k);

/** A saved spot as the component draws it. */
export function mapSpot(r: SpotRow, when: string, who: string | null): MapSpot {
  return { id: r.id, ...toDrawing(r.x, r.y), kind: isKind(r.kind) ? r.kind : 'shot', area: areaOf(r.x, r.y), period: r.period, when, who };
}

function view(spots: MapSpot[], where: string | null, tr: Translator): ShotView {
  const t = tally(spots);
  const areas = areaRows(spots);
  return { tally: t, areas, summary: shotSummary(t, areas, where, tr) };
}

/** "in the 2nd period", "in overtime", "in overtime (2OT)", from a period's English label. */
function inPeriod(tr: Translator, label: string): string {
  if (label === 'OT') return tr('in overtime');
  const ot = /^(\d+)OT$/.exec(label);
  if (ot) return tr('in overtime ({n}OT)', { n: ot[1] });
  return tr('in the {period} period', { period: periodWord(tr, label) });
}

/**
 * The sides of a map with a view for each filter: every spot ('all'), and each period that has a
 * spot when there are two or more of them (one period has nothing to filter).
 */
export function buildMap(sides: { key: string; title: string; spots: MapSpot[] }[], regulation: number | null, tr: Translator = EN): ShotMapData {
  const periods = regulation == null ? [] : [...new Set(sides.flatMap(s => s.spots.map(x => x.period)))].sort((a, b) => a - b);
  const filters = periods.length > 1 ? [{ key: 'all', label: tr('All') }, ...periods.map(p => ({ key: String(p), label: periodText(tr, p, regulation ?? 3) }))] : [];
  return {
    filters,
    sides: sides.map(s => {
      const views: Record<string, ShotView> = { all: view(s.spots, null, tr) };
      for (const p of periods.length > 1 ? periods : []) {
        views[String(p)] = view(s.spots.filter(x => x.period === p), inPeriod(tr, periodLabel(p, regulation ?? 3)), tr);
      }
      return { ...s, views };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------------------------

/** The league records where shots came from (Office → Rules: settings.shotMap). */
export const shotMapOn = (league: Pick<League, 'settings'>): boolean => league.settings?.shotMap === true;

/** Both teams' shots in a game, away team first; null when the league doesn't keep them or none were recorded. */
export async function gameShotMap(league: League, d: Pick<GameDetail, 'game' | 'home' | 'away'>, t?: Translator): Promise<ShotMapData | null> {
  if (!shotMapOn(league)) return null;
  const g = d.game;
  const rows: SpotRow[] = await db.select({
    id: shotLocations.id, teamId: shotLocations.teamId, playerId: shotLocations.playerId, period: shotLocations.period,
    elapsed: shotLocations.elapsed, x: shotLocations.x, y: shotLocations.y, kind: shotLocations.kind,
  }).from(shotLocations).where(and(eq(shotLocations.gameId, g.id), eq(shotLocations.leagueId, league.id)))
    .orderBy(asc(shotLocations.period), asc(shotLocations.elapsed), asc(shotLocations.id));
  if (!rows.length) return null;
  const tr = t ?? await siteT(league);
  const people = await leaguePlayers(league.id);
  const N = league.rules.periods.count;
  const side = (team: { id: number; city: string; name: string }) => ({
    key: String(team.id),
    title: `${team.city} ${team.name}`.trim(),
    spots: rows.filter(r => r.teamId === team.id).map(r => mapSpot(r,
      [periodText(tr, r.period, N), r.elapsed != null ? mmss(r.elapsed) : ''].filter(Boolean).join(' '),
      r.playerId ? people.get(r.playerId)?.name ?? null : null)),
  });
  return buildMap([side(d.away), side(d.home)], N, tr);
}

/** A player's shots in a season's games (regular season or playoffs); null when there are none to show. */
export async function playerShotMap(league: League, playerId: number, season: { seasonId: number; seasonName: string }, type: GameType, t?: Translator): Promise<ShotMapData | null> {
  if (!shotMapOn(league)) return null;
  const rows = await db.select({
    id: shotLocations.id, teamId: shotLocations.teamId, playerId: shotLocations.playerId, period: shotLocations.period,
    elapsed: shotLocations.elapsed, x: shotLocations.x, y: shotLocations.y, kind: shotLocations.kind,
    date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(shotLocations).innerJoin(games, eq(games.id, shotLocations.gameId))
    .where(and(eq(shotLocations.playerId, playerId), eq(shotLocations.leagueId, league.id), eq(games.seasonId, season.seasonId),
      eq(games.gameType, type), inArray(games.status, ['live', 'final'])))
    .orderBy(asc(games.date), asc(shotLocations.period), asc(shotLocations.elapsed), asc(shotLocations.id));
  if (!rows.length) return null;
  const tr = t ?? await siteT(league);
  const teams = await leagueTeams(league.id);
  const vs = (r: (typeof rows)[number]) => {
    const home = r.teamId === r.homeTeamId;
    const opp = teams.get(home ? r.awayTeamId : r.homeTeamId);
    return opp ? tr(home ? 'vs {team}' : '@ {team}', { team: opp.abbr || opp.name }) : '';
  };
  const title = type === 'playoff' ? tr('{season} playoffs', { season: season.seasonName }) : season.seasonName;
  return buildMap([{ key: 'season', title, spots: rows.map(r => mapSpot(r, [dayText(tr, r.date, 'day'), vs(r)].filter(Boolean).join(' '), null)) }], null, tr);
}
