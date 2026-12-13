// The public API (/api/v2): read-only JSON about the leagues, for anyone and any site. Every
// answer allows any origin (CORS) and says how long it may be cached. Hidden and archived leagues
// are not found here.
import 'server-only';
import { leaguePlanState } from '@/lib/billing/standing';
import { isIsoDay } from '@/lib/dates';
import { env } from '@/lib/env';
import { clockRemainingMs, periodLabel, statusText } from '@/lib/hockey/format';
import type { ScheduleGame, TeamLite } from '@/lib/hockey/queries';
import { getCurrentSeason, getLeagueBySlug, listSeasons, type League, type SeasonRow } from '@/lib/leagues';
import { mediaUrl } from '@/lib/storage-url';

export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Max-Age': '86400',
};

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** How long browsers and shared caches may keep an answer, in seconds (0: never). */
export function cacheControl(maxAge: number): string {
  return maxAge > 0 ? `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 4}` : 'no-store';
}

export function json(data: unknown, maxAge = 60, status = 200): Response {
  return Response.json(data, { status, headers: { ...CORS, 'Cache-Control': cacheControl(maxAge) } });
}

/** A file (CSV, RSS, iCalendar). `download` asks the browser to save it rather than show it. */
export function file(body: string, contentType: string, maxAge: number, filename?: string, download = false): Response {
  const headers: Record<string, string> = { ...CORS, 'Content-Type': contentType, 'Cache-Control': cacheControl(maxAge) };
  if (filename) headers['Content-Disposition'] = `${download ? 'attachment' : 'inline'}; filename="${filename.replace(/[^\w.-]/g, '_')}"`;
  return new Response(body, { headers });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** A GET handler whose failures answer as JSON: the ApiError's status, or a logged 500. */
export function route<P>(fn: (url: URL, params: P) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      return await fn(new URL(req.url), await ctx.params);
    } catch (e) {
      if (e instanceof ApiError) return json({ error: e.message }, 0, e.status);
      console.error('[api/v2]', req.url, e);
      return json({ error: 'Something went wrong. Try again in a moment.' }, 0, 500);
    }
  };
}

/** A public league by its slug. */
export async function apiLeague(slug: string): Promise<League> {
  const league = /^[a-z0-9-]{1,64}$/.test(slug) ? await getLeagueBySlug(slug) : null;
  if (!league || league.status !== 'active') throw new ApiError(404, 'There is no league with that slug.');
  if ((await leaguePlanState(league.id)).standing.sitePaused) throw new ApiError(404, 'There is no league with that slug.');
  return league;
}

/** The season asked for with ?season= (its id), or the current one. */
export async function apiSeason(league: League, url: URL): Promise<SeasonRow> {
  const want = url.searchParams.get('season');
  if (want) {
    const s = (await listSeasons(league.id)).find(x => String(x.id) === want);
    if (!s) throw new ApiError(404, 'The league has no season with that id.');
    return s;
  }
  const s = await getCurrentSeason(league.id);
  if (!s) throw new ApiError(404, 'The league has no season yet.');
  return s;
}

/** A whole number from the query, within bounds, or the fallback. */
export function intQuery(url: URL, name: string, fallback: number, min: number, max: number): number {
  const v = url.searchParams.get(name);
  if (!v || !/^\d{1,9}$/.test(v)) return fallback;
  return Math.min(max, Math.max(min, Number(v)));
}

/** A 'YYYY-MM-DD' day from the query, or null (an invalid one is an error). */
export function dayQuery(url: URL, name: string): string | null {
  const v = url.searchParams.get(name);
  if (!v) return null;
  if (!isIsoDay(v)) throw new ApiError(400, `${name} must be a date written YYYY-MM-DD.`);
  return v;
}

/** An address on the platform, made absolute. */
export function absolute(path: string | null | undefined): string | null {
  if (!path) return null;
  return /^https?:\/\//.test(path) ? path : `${env.appUrl}${path.startsWith('/') ? '' : '/'}${path}`;
}

/** The league's own API address. */
export const apiBase = (league: Pick<League, 'slug'>) => `${env.appUrl}/api/v2/leagues/${league.slug}`;

export function leagueJson(l: League, site: string) {
  return {
    id: l.id,
    slug: l.slug,
    name: l.name,
    shortName: l.shortName,
    abbreviation: l.abbreviation,
    level: l.level,
    region: l.region,
    country: l.country,
    timezone: l.timezone,
    tagline: l.tagline,
    colors: { primary: l.primaryColor, secondary: l.secondaryColor },
    logo: absolute(mediaUrl(l.logoKey)),
    website: l.websiteUrl,
    url: site,
    api: apiBase(l),
  };
}

export function seasonJson(s: SeasonRow) {
  return { id: s.id, name: s.name, current: s.isCurrent, startDate: s.startDate, endDate: s.endDate };
}

/** A team as every answer shows it (a season's team list may lack an abbreviation). */
type TeamLike = Pick<TeamLite, 'id' | 'slug' | 'name' | 'logoKey'> & { city: string | null; abbr: string | null; primaryColor: string | null; secondaryColor: string | null };

export function teamJson(t: TeamLike) {
  return {
    id: t.id,
    slug: t.slug,
    city: t.city,
    name: t.name,
    abbr: t.abbr,
    colors: { primary: t.primaryColor, secondary: t.secondaryColor },
    logo: absolute(mediaUrl(t.logoKey)),
  };
}

export function personJson(p: { id: number; firstName: string; lastName: string; name: string; position?: string; number?: string | null } | null | undefined) {
  if (!p) return null;
  return { id: p.id, firstName: p.firstName, lastName: p.lastName, name: p.name, position: p.position ?? null, number: p.number ?? null };
}

/** A stats row as { column key: value }, for the columns shown. */
export function statLine<R>(cols: { key: string; value: (r: R) => number | string | null }[], r: R): Record<string, number | string | null> {
  return Object.fromEntries(cols.map(c => [c.key, c.value(r)]));
}

/** A game as the schedule, scoreboard and team answers list it. `site` is the league's public address. */
export function gameJson(g: ScheduleGame, site: string, regulation: number, now = Date.now()) {
  const played = g.status === 'live' || g.status === 'final';
  const live = g.status === 'live';
  return {
    id: g.id,
    date: g.date,
    time: g.time ? g.time.slice(0, 5) : null,
    startsAt: g.startsAt ? g.startsAt.toISOString() : null,
    type: g.gameType,
    gameNumber: g.gameNumber,
    ifNecessary: g.ifNecessary,
    status: g.status,
    statusText: statusText(g, regulation, now),
    finalType: g.status === 'final' ? (g.finalType === 'OT' || g.finalType === 'SO' ? g.finalType : 'REG') : null,
    period: live ? g.period : null,
    periodLabel: live ? periodLabel(g.period, regulation) : null,
    intermission: live ? g.intermission : null,
    clock: live ? { running: g.clockRunning, remainingMs: clockRemainingMs(g, now) } : null,
    away: { team: teamJson(g.away), score: played ? g.awayScore : null },
    home: { team: teamJson(g.home), score: played ? g.homeScore : null },
    venue: g.venueName,
    url: `${site}/games/${g.id}`,
  };
}
