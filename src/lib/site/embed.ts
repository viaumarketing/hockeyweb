// The options of a league's embeddable widgets (/embed/<league>/<widget>), read from the query
// string, and the address of a widget with its options, for the office's Widgets page. Pure.

export type Widget = 'scoreboard' | 'standings' | 'schedule' | 'leaders' | 'news';

export const WIDGETS: { key: Widget; label: string; about: string; height: number }[] = [
  { key: 'scoreboard', label: 'Scoreboard', about: 'A day’s games with live scores, a day at a time.', height: 420 },
  { key: 'standings', label: 'Standings', about: 'The standings by division or as one table.', height: 520 },
  { key: 'schedule', label: 'Schedule', about: 'The latest results and the next games.', height: 480 },
  { key: 'leaders', label: 'Leaders', about: 'The top scorers and goalies.', height: 520 },
  { key: 'news', label: 'News', about: 'The latest stories.', height: 460 },
];

export const LEADER_CATS = {
  points: 'Points',
  goals: 'Goals',
  assists: 'Assists',
  gaa: 'Goals-against average',
  svpct: 'Save percentage',
  wins: 'Wins',
} as const;
export type LeaderCat = keyof typeof LEADER_CATS;
export const DEFAULT_CATS: LeaderCat[] = ['points', 'goals', 'gaa'];

type Param = string | string[] | undefined;
const first = (v: Param): string => (Array.isArray(v) ? v[0] : v) ?? '';

/** A count from the query, within 1 and max, or the default. */
export function embedLimit(v: Param, fallback: number, max: number): number {
  const s = first(v);
  if (!/^\d{1,3}$/.test(s)) return fallback;
  return Math.min(Math.max(Number(s), 1), max);
}

/** The leader categories asked for (?cats=points,gaa), known ones only, or the default three. */
export function leaderCats(v: Param): LeaderCat[] {
  const asked = first(v).toLowerCase().split(',').map(s => s.trim()).filter((s): s is LeaderCat => s in LEADER_CATS);
  return asked.length ? [...new Set(asked)] : DEFAULT_CATS;
}

/** Which games the schedule widget lists: results, upcoming games or both (the default). */
export function scheduleShow(v: Param): 'both' | 'upcoming' | 'results' {
  const s = first(v);
  return s === 'upcoming' || s === 'results' ? s : 'both';
}

/** Whether to show the league's name above a widget: on for the scoreboard and standings unless ?header=0, off for the others unless ?header=1. */
export function showHeader(widget: Widget, v: Param): boolean {
  const s = first(v);
  if (s === '0') return false;
  if (s === '1') return true;
  return widget === 'scoreboard' || widget === 'standings';
}

/** Whether a division (by id, or the start of its name) is the one asked for with ?division=. */
export function divisionMatches(div: { id?: number | null; name: string }, asked: string): boolean {
  const a = asked.trim().toLowerCase();
  if (!a) return true;
  if (div.id != null && /^\d+$/.test(a)) return String(div.id) === a;
  return div.name.toLowerCase().startsWith(a);
}

/** /embed/<league>/<widget>?<options>, leaving out empty options. */
export function embedPath(league: string, widget: Widget, options: Record<string, string | number | boolean | null | undefined> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(options)) {
    if (v == null || v === '' || v === false) continue;
    p.set(k, v === true ? '1' : String(v));
  }
  const q = p.toString();
  return `/embed/${league}/${widget}${q ? `?${q}` : ''}`;
}

/** The HTML to paste into a page. */
export function iframeSnippet(src: string, title: string, height: number): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<iframe src="${esc(src)}" title="${esc(title)}" width="100%" height="${height}" style="border:0;max-width:100%" loading="lazy"></iframe>`;
}
