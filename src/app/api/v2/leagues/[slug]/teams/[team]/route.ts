// GET /api/v2/leagues/:slug/teams/:team?season=: a team (by slug or id), its place, its roster
// with each player's season, its staff, its last results and its next games.
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { staff } from '@/db/schema';
import { goalieStatsFor, scheduleFor, skaterStatsFor, teamRoster } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { absolute, ApiError, apiLeague, apiSeason, gameJson, json, preflight, route, seasonJson, statLine, teamJson } from '@/lib/site/api';
import { GOALIE_COLUMNS, SKATER_COLUMNS, shownColumns } from '@/lib/site/stat-columns';
import { findTeam, teamPlace } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';
import { teamDraftJson, teamDraftPicks } from '@/lib/site/draft-history';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; team: string }>(async (url, { slug, team: key }) => {
  const league = await apiLeague(slug);
  const team = await findTeam(league.id, key);
  if (!team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const season = await apiSeason(league, url);
  const [place, roster, games, skaters, goalies, site, staffRows] = await Promise.all([
    teamPlace(league, season.id, team.id),
    teamRoster(league.id, season.id, team.id),
    scheduleFor(league, season.id, { teamId: team.id }),
    skaterStatsFor(league, season.id),
    goalieStatsFor(league, season.id),
    leagueAbsoluteUrl(league),
    db.select({ name: staff.name, role: staff.role }).from(staff)
      .where(and(eq(staff.leagueId, league.id), eq(staff.teamId, team.id))).orderBy(asc(staff.sortOrder), asc(staff.id)),
  ]);
  // the team's picks in its recent drafts (public drafts under way or complete)
  const draftPicks = await teamDraftPicks(league.id, team.id);
  const regulation = league.rules.periods.count;
  // only the stats the league shows
  const skCols = shownColumns(SKATER_COLUMNS, league.rules.playerStats.skater);
  const gCols = shownColumns(GOALIE_COLUMNS, league.rules.playerStats.goalie);
  const sk = new Map(skaters.filter(r => r.teamId === team.id).map(r => [r.playerId, r]));
  const gl = new Map(goalies.filter(r => r.teamId === team.id).map(r => [r.playerId, r]));
  const played = games.filter(g => g.status === 'final');
  const next = games.filter(g => g.status === 'scheduled' || g.status === 'live');
  return json({
    season: seasonJson(season),
    team: {
      ...teamJson(team),
      website: team.website,
      tickets: team.ticketsUrl,
      social: team.social,
      founded: team.founded,
      url: `${site}/teams/${team.slug}`,
    },
    standing: place ? {
      rank: place.row.rank, division: place.divName, divisionPlace: place.divRank, clinched: place.clinched?.mark ?? null,
      gp: place.row.gp, w: place.row.w, l: place.row.l, otl: place.row.otl, sol: place.row.sol, t: place.row.t, pts: place.row.pts,
      gf: place.row.gf, ga: place.row.ga, home: place.row.homeRec, away: place.row.awayRec, last10: place.row.l10, streak: place.row.streak,
    } : null,
    roster: roster.filter(r => r.status !== 'released' && r.status !== 'traded').map(r => {
      const p = r.player;
      const s = p.position === 'G' ? gl.get(p.id) : sk.get(p.id);
      return {
        id: p.id, firstName: p.firstName, lastName: p.lastName, number: r.number, position: p.position, letter: r.letter, status: r.status, rookie: r.rookie,
        shoots: p.shoots, height: p.height, weight: p.weight, hometown: p.hometown, photo: absolute(mediaUrl(p.photoKey)),
        // birthdates stay private: the year only
        birthYear: p.birthdate ? Number(p.birthdate.slice(0, 4)) : null,
        stats: s ? (p.position === 'G' ? statLine(gCols, gl.get(p.id)!) : statLine(skCols, sk.get(p.id)!)) : null,
        url: `${site}/players/${p.id}`,
      };
    }),
    staff: staffRows.map(s => ({ name: s.name, role: s.role })),
    recent: played.slice(-5).reverse().map(g => gameJson(g, site, regulation)),
    upcoming: next.slice(0, 5).map(g => gameJson(g, site, regulation)),
    draftPicks: teamDraftJson(draftPicks, site),
  }, 120);
});
