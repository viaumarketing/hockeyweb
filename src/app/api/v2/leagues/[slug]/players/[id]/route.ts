// GET /api/v2/leagues/:slug/players/:id: a player's profile, current team and career, season by season.
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { absolute, ApiError, apiLeague, json, preflight, route, statLine, teamJson } from '@/lib/site/api';
import { getPlayer, playerPageData } from '@/lib/site/players';
import { GOALIE_COLUMNS, SKATER_COLUMNS, shownColumns } from '@/lib/site/stat-columns';
import { mediaUrl } from '@/lib/storage-url';
import { playerDraft, playerDraftJson } from '@/lib/site/draft-history';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; id: string }>(async (_url, { slug, id }) => {
  const league = await apiLeague(slug);
  const p = /^\d{1,9}$/.test(id) ? await getPlayer(league.id, Number(id)) : null;
  if (!p) throw new ApiError(404, 'The league has no player with that id.');
  const [data, site] = await Promise.all([playerPageData(league, p), leagueAbsoluteUrl(league)]);
  // where they were drafted (public drafts under way or complete)
  const drafted = await playerDraft(league.id, p.id);
  // only the stats the league shows
  const skCols = shownColumns(SKATER_COLUMNS, league.rules.playerStats.skater);
  const gCols = shownColumns(GOALIE_COLUMNS, league.rules.playerStats.goalie);
  return json({
    player: {
      id: p.id, firstName: p.firstName, lastName: p.lastName, position: p.position,
      number: data.current?.number ?? null, letter: data.current?.letter ?? null, rookie: data.current?.rookie ?? false,
      status: data.current?.status ?? null,
      [data.isGoalie ? 'catches' : 'shoots']: p.shoots, height: p.height, weight: p.weight,
      // the year only: many players are minors
      born: p.birthdate ? Number(p.birthdate.slice(0, 4)) : null,
      hometown: p.hometown, nationality: p.nationality, photo: absolute(mediaUrl(p.photoKey)),
      url: `${site}/players/${p.id}`,
    },
    team: data.currentTeam ? teamJson(data.currentTeam) : null,
    career: data.career.map(c => ({
      season: { id: c.seasonId, name: c.seasonName },
      type: c.type,
      team: teamJson(c.team),
      stats: c.skater ? statLine(skCols, c.skater) : c.goalie ? statLine(gCols, c.goalie) : null,
    })),
    honours: data.honours.map(h => ({ award: h.name, season: h.seasonName, note: h.note })),
    drafted: playerDraftJson(drafted, site),
  }, 300);
});
