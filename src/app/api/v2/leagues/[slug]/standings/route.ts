// GET /api/v2/leagues/:slug/standings?season=&view=division|conference|league
import { clinchFor, standingsFor } from '@/lib/hockey/queries';
import { ApiError, apiLeague, apiSeason, json, preflight, route, seasonJson, teamJson } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const view = url.searchParams.get('view') || 'division';
  if (!['division', 'conference', 'league'].includes(view)) throw new ApiError(400, 'view is division, conference or league.');
  const [sd, clinch] = await Promise.all([standingsFor(league, season.id), clinchFor(league, season.id)]);
  const groups = view === 'league' || (view === 'conference' && !sd.hasConferences)
    ? [{ name: 'League', rows: sd.rows }]
    : view === 'conference' ? sd.byConference : sd.byDivision;
  return json({
    season: seasonJson(season),
    view,
    points: league.rules.points,
    tiebreakers: sd.tiebreakers.map(t => t.label),
    clinchLegend: Object.fromEntries(clinch.legend),
    groups: groups.map(g => ({
      name: g.name,
      teams: g.rows.map((r, i) => ({
        place: i + 1,
        rank: r.rank,
        team: teamJson(r.team),
        gp: r.gp, w: r.w, l: r.l, otl: r.otl, sol: r.sol, ...(sd.hasTies ? { t: r.t } : {}),
        pts: r.pts, pct: r.pct, rw: r.rw, row: r.row, gf: r.gf, ga: r.ga, diff: r.diff, pim: r.pim,
        home: r.homeRec, away: r.awayRec, last10: r.l10, streak: r.streak,
        clinched: clinch.marks.get(r.team.id)?.mark ?? null,
      })),
    })),
  }, 60);
});
