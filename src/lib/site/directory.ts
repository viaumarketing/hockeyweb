// The platform's league directory: search and filters. Pure functions.
import { fold } from '@/lib/text';

export interface DirectoryLeague {
  name: string;
  shortName: string | null;
  abbreviation: string;
  level: string | null;
  region: string | null;
  country: string | null;
  tagline: string | null;
}

export interface DirectoryFilter {
  q?: string | null;
  level?: string | null;
  region?: string | null;
}

/** Leagues matching every word of the search (accents and case ignored) and the chosen level and region. */
export function filterLeagues<L extends DirectoryLeague>(list: L[], f: DirectoryFilter): L[] {
  const words = fold(f.q).split(/[^a-z0-9]+/).filter(Boolean);
  return list.filter(l => {
    if (f.level && l.level !== f.level) return false;
    if (f.region && l.region !== f.region) return false;
    if (!words.length) return true;
    const text = fold([l.name, l.shortName, l.abbreviation, l.level, l.region, l.country, l.tagline].filter(Boolean).join(' '));
    return words.every(w => text.includes(w));
  });
}

/** The levels and regions to filter by, with how many leagues each has, most common first. */
export function facets(list: DirectoryLeague[]): { levels: [string, number][]; regions: [string, number][] } {
  const count = (key: 'level' | 'region') => {
    const m = new Map<string, number>();
    for (const l of list) if (l[key]) m.set(l[key]!, (m.get(l[key]!) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  return { levels: count('level'), regions: count('region') };
}
