// GET /api/v2/leagues/:slug/stats/skaters|goalies|teams?season=&type=&team=&pos=&rookies=1&sort=&dir=&limit=&offset=&format=csv
import { goalieStatsFor, skaterStatsFor, teamStatsFor, type GameType } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiLeague, apiSeason, file, intQuery, json, personJson, preflight, route, seasonJson, statLine, teamJson } from '@/lib/site/api';
import { cellText, csvLine, type SortDir, type StatColumn } from '@/lib/site/stat-columns';
import { goalieTable, skaterTable, teamTable } from '@/lib/site/stat-tables';
import { findTeam } from '@/lib/site/teams';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

const csv = <R>(lead: string[], cols: StatColumn<R>[], rows: R[], first: (r: R) => (string | number | null)[]) =>
  `${[csvLine(['Rank', ...lead, ...cols.map(c => c.label)]), ...rows.map((r, i) => csvLine([i + 1, ...first(r), ...cols.map(c => cellText(c, r))]))].join('\r\n')}\r\n`;

export const GET = route<{ slug: string; kind: string }>(async (url, { slug, kind }) => {
  if (!['skaters', 'goalies', 'teams'].includes(kind)) throw new ApiError(404, 'Stats are skaters, goalies or teams.');
  const league = await apiLeague(slug);
  const season = await apiSeason(league, url);
  const q = url.searchParams;
  const type = (q.get('type') || 'regular') as GameType;
  if (!['regular', 'playoff', 'exhibition'].includes(type)) throw new ApiError(400, 'type is regular, playoff or exhibition.');
  const teamKey = q.get('team');
  const team = teamKey && kind !== 'teams' ? await findTeam(league.id, teamKey) : null;
  if (teamKey && kind !== 'teams' && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const pos = q.get('pos');
  const dir: SortDir | null = q.get('dir') === 'asc' ? 'asc' : q.get('dir') === 'desc' ? 'desc' : null;
  const query = { teamId: team?.id, pos: pos === 'F' || pos === 'D' ? pos : null, rookies: q.get('rookies') === '1', sort: q.get('sort'), dir };
  // only the stats the league shows (Office → Rules → Player stats)
  const stats = league.rules.playerStats;
  const limit = intQuery(url, 'limit', 100, 1, 1000);
  const offset = intQuery(url, 'offset', 0, 0, 100_000);
  const asCsv = q.get('format') === 'csv';
  const name = `${league.slug}-${season.name.replace(/[^\w-]+/g, '-')}-${type}-${kind}${team ? `-${team.slug}` : ''}${query.rookies ? '-rookies' : ''}.csv`;
  const site = await leagueAbsoluteUrl(league);
  const meta = { season: seasonJson(season), type, team: team ? teamJson(team) : null };

  if (kind === 'skaters') {
    const t = skaterTable(await skaterStatsFor(league, season.id, type), { ...query, shown: stats.skater });
    if (asCsv) return file(csv(['Player', 'Team', 'Pos'], t.cols, t.rows, r => [r.player.name, r.team.abbr, r.position]), 'text/csv; charset=utf-8', 300, name, true);
    return json({
      ...meta, sort: t.key, dir: t.dir, total: t.rows.length, columns: t.cols.map(c => ({ key: c.key, label: c.label, title: c.title })),
      rows: t.rows.slice(offset, offset + limit).map((r, i) => ({
        rank: offset + i + 1, player: personJson({ ...r.player, position: r.position, number: r.number }), team: teamJson(r.team),
        letter: r.letter, rookie: r.rookie, stats: statLine(t.cols, r), url: `${site}/players/${r.playerId}`,
      })),
    }, 300);
  }
  if (kind === 'goalies') {
    const t = goalieTable(await goalieStatsFor(league, season.id, type), { ...query, shown: stats.goalie });
    if (asCsv) return file(csv(['Goalie', 'Team'], t.cols, t.rows, r => [r.player.name, r.team.abbr]), 'text/csv; charset=utf-8', 300, name, true);
    return json({
      ...meta, sort: t.key, dir: t.dir, total: t.rows.length, columns: t.cols.map(c => ({ key: c.key, label: c.label, title: c.title })),
      rows: t.rows.slice(offset, offset + limit).map((r, i) => ({
        rank: offset + i + 1, player: personJson({ ...r.player, position: 'G', number: r.number }), team: teamJson(r.team),
        rookie: r.rookie, stats: statLine(t.cols, r), url: `${site}/players/${r.playerId}`,
      })),
    }, 300);
  }
  const t = teamTable(await teamStatsFor(league, season.id, type), query);
  if (asCsv) return file(csv(['Team'], t.cols, t.rows, r => [`${r.team.city} ${r.team.name}`]), 'text/csv; charset=utf-8', 300, name, true);
  return json({
    ...meta, sort: t.key, dir: t.dir, total: t.rows.length, columns: t.cols.map(c => ({ key: c.key, label: c.label, title: c.title })),
    rows: t.rows.slice(offset, offset + limit).map((r, i) => ({ rank: offset + i + 1, team: teamJson(r.team), stats: statLine(t.cols, r) })),
  }, 300);
});
