// What the form editor offers: the league's seasons and teams, and the form's address on the site.
import 'server-only';
import { leagueTeams } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl, listSeasons, type League } from '@/lib/leagues';
import { teamName } from '@/lib/text';

export async function editorChoices(league: League, keepTeamId: number | null = null) {
  const [seasons, teams, address] = await Promise.all([listSeasons(league.id), leagueTeams(league.id), leagueAbsoluteUrl(league, '/register/')]);
  return {
    seasons: seasons.map(s => ({ id: s.id, name: s.name })),
    teams: [...teams.values()].filter(t => t.active || t.id === keepTeamId).map(t => ({ id: t.id, label: teamName(t) })),
    addressPrefix: address.replace(/^https?:\/\//, ''),
  };
}
