// The player lists a league publishes (protected lists, affiliate lists...): for the public lists
// pages and the JSON API. Only what fans may see: no notes, no who-added-it, the birth year only.
import 'server-only';
import { entriesOf, leagueLists, type ListRow } from '@/lib/people/lists';

export interface PublicEntry {
  id: number;
  teamId: number;
  /** null for someone not (yet) a player of the league */
  playerId: number | null;
  first: string;
  last: string;
  position: string | null;
  birthYear: number | null;
  hometown: string | null;
  currentTeam: string | null;
  /** released and on waivers: other teams can claim the player */
  onWaivers: boolean;
}

export type PublicList = Pick<ListRow, 'id' | 'name' | 'slug' | 'description' | 'kind' | 'maxSize'> & { total: number };

const brief = (l: ListRow & { total: number }): PublicList => ({ id: l.id, name: l.name, slug: l.slug, description: l.description, kind: l.kind, maxSize: l.maxSize, total: l.total });

export async function publicLists(leagueId: number): Promise<PublicList[]> {
  return (await leagueLists(leagueId)).filter(l => l.public).map(brief);
}

/** A published list by its slug, with its players (of one team, or every team). */
export async function publicList(leagueId: number, slug: string, teamId?: number | null): Promise<{ list: PublicList; entries: PublicEntry[] } | null> {
  const l = (await leagueLists(leagueId)).find(x => x.public && x.slug === slug);
  if (!l) return null;
  const rows = await entriesOf(leagueId, l.id, teamId);
  return {
    list: brief(l),
    entries: rows.map(e => ({
      id: e.id, teamId: e.teamId, playerId: e.external ? null : e.playerId, first: e.first, last: e.last, position: e.position,
      birthYear: e.birthdate ? Number(e.birthdate.slice(0, 4)) : null, hometown: e.hometown, currentTeam: e.currentTeam, onWaivers: !!e.waiver,
    })),
  };
}
