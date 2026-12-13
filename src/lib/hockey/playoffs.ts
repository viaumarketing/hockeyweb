// Playoff formats and who qualifies, from the standings: pure functions. Building the bracket and
// scheduling series games live with the office's playoff tools.
import type { PlayoffFormat } from '@/db/schema/types';
import { ordinal } from '@/lib/text';
import type { Standings, StandingsGroup, StandingsRow, TeamInfo } from './standings';

export interface Format {
  qualify: 'division' | 'conference' | 'league' | 'wildcard';
  perGroup: number;
  total: number;
  wildcards: number;
  bracket: 'division' | 'conference' | 'league';
  winnersFirst: boolean;
  reseed: boolean;
  home: '2-2-1-1-1' | '2-3-2' | 'alt';
  rounds: { name: string; bestOf: number }[];
}

export const QUALIFY: Record<Format['qualify'], string> = {
  division: 'Top teams in each division',
  conference: 'Top teams in each conference',
  league: 'Top teams in the league',
  wildcard: 'Division leaders plus wild cards',
};
const SCOPES = { division: 0, conference: 1, league: 2 } as const;
export const HOME_PATTERNS: Record<Format['home'], { label: string; seq: Record<number, string> }> = {
  '2-2-1-1-1': { label: '2-2-1-1-1 (games 1, 2, 5 and 7 at the higher seed)', seq: { 5: 'HHLLH', 7: 'HHLLHLH', 9: 'HHLLHLHLH' } },
  '2-3-2': { label: '2-3-2 (games 1, 2, 6 and 7 at the higher seed)', seq: { 5: 'HHLLH', 7: 'HHLLLHH', 9: 'HHLLLHHLH' } },
  alt: { label: 'Alternate (games 1, 3, 5 and 7 at the higher seed)', seq: {} },
};
export const BEST_OF = [1, 3, 5, 7, 9];
export const DEFAULT_FORMAT: Format = {
  qualify: 'division', perGroup: 4, total: 8, wildcards: 2, bracket: 'division', winnersFirst: false, reseed: false, home: '2-2-1-1-1', rounds: [],
};

const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};

export function normalizeFormat(f: PlayoffFormat | null | undefined): Format {
  const x = { ...DEFAULT_FORMAT, ...(f || {}) };
  return {
    qualify: x.qualify in QUALIFY ? x.qualify : 'division',
    perGroup: int(x.perGroup, 1, 16, 4),
    total: int(x.total, 2, 32, 8),
    wildcards: int(x.wildcards, 0, 8, 2),
    bracket: x.bracket in SCOPES ? x.bracket : 'division',
    winnersFirst: x.winnersFirst === true,
    reseed: x.reseed === true,
    home: x.home in HOME_PATTERNS ? x.home : '2-2-1-1-1',
    rounds: Array.isArray(x.rounds)
      ? x.rounds.slice(0, 8).map(r => ({
        name: String(r?.name || '').trim().slice(0, 40),
        bestOf: BEST_OF.includes(Number(r?.bestOf)) ? Number(r?.bestOf) : 7,
      }))
      : [],
  };
}

export function describeFormat(f: Format): string {
  const n = f.perGroup;
  if (f.qualify === 'division') return `Top ${n} in each division make the playoffs`;
  if (f.qualify === 'conference') return `Top ${n} in each conference make the playoffs`;
  if (f.qualify === 'league') return `Top ${f.total} in the league make the playoffs`;
  return `Top ${n} in each division plus ${f.wildcards} wild card${f.wildcards === 1 ? '' : 's'} make the playoffs`;
}

/** Where to draw the playoff line on a standings view (0: no line). */
export function cutFor(view: 'division' | 'conference' | 'league', hasConferences: boolean, f: Format): number {
  if ((f.qualify === 'division' || f.qualify === 'wildcard') && view === 'division') return f.perGroup;
  if (f.qualify === 'conference' && view === (hasConferences ? 'conference' : 'league')) return f.perGroup;
  if (f.qualify === 'league' && view === 'league') return f.total;
  return 0;
}

export interface Seeded {
  team: TeamInfo;
  row: StandingsRow;
  seed: number;
  rank: number;
  how: string;
  group?: string;
}

export interface Plan {
  format: Format;
  scope: 'division' | 'conference' | 'league';
  groups: { name: string; teams: Seeded[] }[];
  /** the next teams out, for the playoff race */
  out: { team: TeamInfo; row: StandingsRow; rank: number; group: StandingsGroup | undefined }[];
  groupRounds: number;
  crossRounds: number;
  totalRounds: number;
  size: number;
  rounds: { name: string; bestOf: number }[];
}

/** Who makes the playoffs if the season ended now, and how they are seeded. */
export function planPlayoffs(sd: Standings, format: Format): Plan {
  const hasConf = sd.hasConferences;
  const rankOf = new Map(sd.rows.map(r => [r.team.id, r.rank]));
  const divOf = new Map<number, StandingsGroup>();
  const divPlace = new Map<number, number>();
  for (const d of sd.byDivision) d.rows.forEach((r, i) => {
    divOf.set(r.team.id, d);
    divPlace.set(r.team.id, i + 1);
  });
  const confOf = new Map<number, StandingsGroup>();
  for (const c of sd.byConference) c.rows.forEach(r => confOf.set(r.team.id, c));

  // 1. who makes it
  const how = new Map<number, string>();
  const q = format.qualify;
  if (q === 'division' || q === 'wildcard') {
    for (const d of sd.byDivision) d.rows.slice(0, format.perGroup).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in ${d.name}`));
  }
  if (q === 'conference') {
    for (const c of hasConf ? sd.byConference : [{ name: 'the league', rows: sd.rows }]) {
      c.rows.slice(0, format.perGroup).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in ${c.name}`));
    }
  }
  if (q === 'league') sd.rows.slice(0, format.total).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in the league`));
  if (q === 'wildcard') {
    for (const c of hasConf ? sd.byConference : [{ name: '', rows: sd.rows }]) {
      c.rows.filter(r => !how.has(r.team.id)).slice(0, format.wildcards)
        .forEach((r, i) => how.set(r.team.id, `Wild card ${i + 1}${c.name ? ` · ${c.name}` : ''}`));
    }
  }

  // 2. bracket groups: never narrower than where teams qualified
  const qScope = q === 'division' ? 0 : q === 'league' ? 2 : hasConf ? 1 : 2;
  let scope: number = Math.max(SCOPES[format.bracket], qScope);
  if (scope === 1 && !hasConf) scope = 2;
  const scopeName = (['division', 'conference', 'league'] as const)[scope];
  const source = scope === 0 ? sd.byDivision : scope === 1 ? sd.byConference : [{ key: 'league', name: '', sort: 0, rows: sd.rows }];
  const groups: Plan['groups'] = [];
  for (const src of source) {
    let rows = src.rows.filter(r => how.has(r.team.id));
    if (!rows.length) continue;
    if (format.winnersFirst && scope > 0) {
      const leaders = rows.filter(r => divPlace.get(r.team.id) === 1);
      rows = [...leaders, ...rows.filter(r => !leaders.includes(r))];
    }
    groups.push({
      name: src.name || '',
      teams: rows.map((r, i) => ({ team: r.team, row: r, seed: i + 1, rank: rankOf.get(r.team.id)!, how: how.get(r.team.id)! })),
    });
  }
  const out = sd.rows.filter(r => !how.has(r.team.id))
    .map(r => ({ team: r.team, row: r, rank: r.rank, group: (scope === 0 ? divOf : confOf).get(r.team.id) }));
  const shape = bracketShape(groups.map(g => g.teams.length));
  return { format, scope: scopeName, groups, out, ...shape, rounds: roundList(format, shape, scopeName) };
}

/** Size of the bracket: rounds inside each group, then rounds between group champions. */
export function bracketShape(sizes: number[]) {
  const lg = (n: number) => (n <= 1 ? 0 : Math.ceil(Math.log2(n)));
  const groupRounds = sizes.length ? Math.max(...sizes.map(lg)) : 0;
  const crossRounds = lg(sizes.length);
  return { groupRounds, crossRounds, totalRounds: groupRounds + crossRounds, size: 2 ** (groupRounds + crossRounds) };
}

export function defaultRounds(shape: ReturnType<typeof bracketShape>, scopeName: string) {
  const { groupRounds, crossRounds, totalRounds } = shape;
  const tail = ['Final', 'Semifinals', 'Quarterfinals'];
  const label = scopeName === 'division' ? 'Division' : scopeName === 'conference' ? 'Conference' : '';
  const out: { name: string; bestOf: number }[] = [];
  for (let i = 0; i < totalRounds; i++) {
    const inGroup = i < groupRounds && crossRounds > 0 && !!label;
    const fromEnd = inGroup ? groupRounds - i : totalRounds - i;
    let name = tail[fromEnd - 1] ?? `Round ${i + 1}`;
    if (inGroup) name = `${label} ${name === 'Final' ? 'Finals' : name}`;
    else if (name === 'Final') name = 'League Final';
    out.push({ name, bestOf: totalRounds - i <= 2 ? 7 : 5 });
  }
  return out;
}

/** The league's round names and series lengths, or the defaults when the number of rounds changed. */
export function roundList(format: Format, shape: ReturnType<typeof bracketShape>, scopeName: string) {
  const def = defaultRounds(shape, scopeName);
  if (format.rounds.length !== def.length) return def;
  return def.map((d, i) => ({ name: format.rounds[i].name || d.name, bestOf: format.rounds[i].bestOf || d.bestOf }));
}

/** Standard bracket order: 1 v 8, 4 v 5, 2 v 7, 3 v 6 ... so the top seeds can only meet late. */
export function seedOrder(n: number): number[] {
  let o = [1];
  while (o.length < n) {
    const m = o.length * 2;
    o = o.flatMap(x => [x, m + 1 - x]);
  }
  return o;
}

/** Is a the higher seed? Same group: the lower seed number. Otherwise: the better regular season. */
export function better(a: Seeded, b: Seeded): boolean {
  if ((a.group || '') === (b.group || '') && a.seed !== b.seed) return a.seed < b.seed;
  return a.rank < b.rank;
}

/** First-round matchups (low null = a bye). */
export function firstRound(p: Plan): { slot: number; group: string | null; high: Seeded; low: Seeded | null }[] {
  const per = 2 ** p.groupRounds;
  const blocks = 2 ** p.crossRounds;
  const entrants: (Seeded | null)[] = [];
  for (const b of seedOrder(blocks)) {
    const grp = p.groups[b - 1];
    for (const sdn of seedOrder(per)) entrants.push(grp?.teams[sdn - 1] ? { ...grp.teams[sdn - 1], group: grp.name } : null);
  }
  const out: { slot: number; group: string | null; high: Seeded; low: Seeded | null }[] = [];
  for (let i = 0; i < entrants.length / 2; i++) {
    const a = entrants[2 * i];
    const b = entrants[2 * i + 1];
    if (!a && !b) continue;
    const [high, low] = !a || !b ? [(a || b)!, null] : better(a, b) ? [a, b] : [b, a];
    out.push({ slot: i + 1, group: p.groupRounds > 0 ? high.group ?? null : null, high, low });
  }
  return out;
}

/** Is game n of a best-of series at the higher seed's rink? */
export function homeIsHigh(pattern: Format['home'], bestOf: number, n: number): boolean {
  if (pattern === 'alt' || bestOf <= 3) return n % 2 === 1;
  const seq = (HOME_PATTERNS[pattern] || HOME_PATTERNS['2-2-1-1-1']).seq[bestOf] || 'HHLLHLHLH';
  return seq[n - 1] !== 'L';
}
