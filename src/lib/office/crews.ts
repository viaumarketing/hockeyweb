// Officials' crews, as pure functions: who can't work two games close together, what a crew is
// missing, and suggested officials for the empty places (the least busy free official of the
// right role who isn't away that day, with a fixed tie-break so the suggestion doesn't change on
// every reload).

export const OFFICIAL_ROLES = ['referee', 'linesman'] as const;
export type OfficialRole = (typeof OFFICIAL_ROLES)[number];
export const ROLE_LABEL: Record<OfficialRole, string> = { referee: 'Referee', linesman: 'Linesman' };

/** "Referee", "Linesman", or a role the league's own data has, as written ("Supervisor"). */
export function roleName(role: string | null | undefined): string {
  const r = String(role ?? '');
  if (r in ROLE_LABEL) return ROLE_LABEL[r as OfficialRole];
  const s = r.replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Official';
}
/** places on a crew, by role */
export const PLACES: Record<OfficialRole, number> = { referee: 2, linesman: 2 };
/** two games of one official must start at least this far apart */
export const APART_MINUTES = 180;

export interface CrewGame {
  id: number;
  date: string;
  time: string | null;
  homeTeamId: number;
  awayTeamId: number;
}

export interface CrewOfficial {
  id: number;
  role: string;
  active: boolean;
}

export interface Assignment {
  gameId: number;
  officialId: number;
  role: string;
  slot: number;
}

const minutes = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);

/** Can't be worked by the same official: the same day, less than three hours apart (or a time unknown). */
export function tooClose(a: Pick<CrewGame, 'date' | 'time'>, b: Pick<CrewGame, 'date' | 'time'>): boolean {
  if (a.date !== b.date) return false;
  const x = minutes(a.time);
  const y = minutes(b.time);
  if (x == null || y == null) return true;
  return Math.abs(x - y) < APART_MINUTES;
}

/** Other games of an official that are too close to this one. */
export function clashesFor(officialId: number, game: CrewGame, games: Map<number, CrewGame>, assignments: Assignment[]): CrewGame[] {
  const out: CrewGame[] = [];
  for (const a of assignments) {
    if (a.officialId !== officialId || a.gameId === game.id) continue;
    const other = games.get(a.gameId);
    if (other && tooClose(game, other)) out.push(other);
  }
  return out;
}

/** An official's other games on the same day as this one, at any time, earliest first. */
export function sameDayGames(officialId: number, game: CrewGame, games: Map<number, CrewGame>, assignments: Pick<Assignment, 'gameId' | 'officialId'>[]): CrewGame[] {
  const out = new Map<number, CrewGame>();
  for (const a of assignments) {
    if (a.officialId !== officialId || a.gameId === game.id) continue;
    const other = games.get(a.gameId);
    if (other && other.date === game.date) out.set(other.id, other);
  }
  return [...out.values()].sort((x, y) => (x.time || '').localeCompare(y.time || '') || x.id - y.id);
}

/** Empty places on a game's crew, by role. */
export function openPlaces(gameId: number, assignments: Assignment[]): { role: OfficialRole; slot: number }[] {
  const out: { role: OfficialRole; slot: number }[] = [];
  for (const role of OFFICIAL_ROLES) {
    const taken = new Set(assignments.filter(a => a.gameId === gameId && a.role === role).map(a => a.slot));
    for (let slot = 1; slot <= PLACES[role]; slot++) if (!taken.has(slot)) out.push({ role, slot });
  }
  return out;
}

/** A small fixed mix of two numbers, for tie-breaks. */
function mix(a: number, b: number): number {
  let h = (a * 2654435761) ^ (b * 40503);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Officials for the empty places of these games: of the right role, active, not already on the
 * game, not away that day (away), free (no game too close), those without another game that day
 * first, then the least busy. Returns the new assignments only.
 */
export function suggestCrews(
  games: CrewGame[], officials: CrewOfficial[], assignments: Assignment[], away?: (officialId: number, date: string) => boolean,
): Assignment[] {
  const byId = new Map(games.map(g => [g.id, g]));
  const all = [...assignments];
  const load = new Map<number, number>();
  for (const a of all) load.set(a.officialId, (load.get(a.officialId) || 0) + 1);
  const added: Assignment[] = [];
  const ordered = [...games].sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.id - b.id);
  for (const g of ordered) {
    for (const place of openPlaces(g.id, all)) {
      const onGame = new Set(all.filter(a => a.gameId === g.id).map(a => a.officialId));
      const busyThatDay = (id: number) => (all.some(a => a.officialId === id && a.gameId !== g.id && byId.get(a.gameId)?.date === g.date) ? 1 : 0);
      const pick = officials
        .filter(x => x.active && x.role === place.role && !onGame.has(x.id) && !away?.(x.id, g.date))
        .filter(x => !all.some(a => a.officialId === x.id && a.gameId !== g.id && byId.has(a.gameId) && tooClose(g, byId.get(a.gameId)!)))
        .sort((x, y) => busyThatDay(x.id) - busyThatDay(y.id) || (load.get(x.id) || 0) - (load.get(y.id) || 0) || mix(x.id, g.id) - mix(y.id, g.id))[0];
      if (!pick) continue;
      const a = { gameId: g.id, officialId: pick.id, role: place.role, slot: place.slot };
      all.push(a);
      added.push(a);
      load.set(pick.id, (load.get(pick.id) || 0) + 1);
    }
  }
  return added;
}

/** What's wrong with a crew someone picked: the same official twice, inactive officials newly added. */
export function crewProblems(picks: { officialId: number; role: string; slot: number }[], officials: Map<number, CrewOfficial & { name: string }>, before: Set<number>): string[] {
  const out: string[] = [];
  const seen = new Set<number>();
  for (const p of picks) {
    const off = officials.get(p.officialId);
    if (!off) {
      out.push('An official in the crew isn’t in this league.');
      continue;
    }
    if (seen.has(p.officialId)) out.push(`${off.name} is in the crew twice.`);
    seen.add(p.officialId);
    if (!off.active && !before.has(p.officialId)) out.push(`${off.name} is inactive and can’t be given new games.`);
  }
  return [...new Set(out)];
}

/** Pairs of games that one official works too close together (each pair once, in date order). */
export function allClashes(assignments: Pick<Assignment, 'gameId' | 'officialId'>[], games: Map<number, CrewGame>): { officialId: number; a: CrewGame; b: CrewGame }[] {
  const byOfficial = new Map<number, Map<number, CrewGame>>();
  for (const a of assignments) {
    const g = games.get(a.gameId);
    if (!g) continue;
    if (!byOfficial.has(a.officialId)) byOfficial.set(a.officialId, new Map());
    byOfficial.get(a.officialId)!.set(g.id, g);
  }
  const out: { officialId: number; a: CrewGame; b: CrewGame }[] = [];
  for (const [officialId, mine] of byOfficial) {
    const list = [...mine.values()].sort((x, y) => x.date.localeCompare(y.date) || (x.time || '').localeCompare(y.time || '') || x.id - y.id);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].date === list[i].date; j++) {
        if (tooClose(list[i], list[j])) out.push({ officialId, a: list[i], b: list[j] });
      }
    }
  }
  return out;
}
