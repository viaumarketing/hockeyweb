// Searching a league's site: players (current roster first, then alumni), teams and news stories,
// ignoring accents and case ("gagne" finds Gagné). Every word must start a word of the name or title.
import 'server-only';
import { and, asc, desc, eq, inArray, lte, notInArray, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { news, players, rosterEntries } from '@/db/schema';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import { words } from '@/lib/text';

export const MIN_QUERY = 2;
const ACCENTED = 'áàâäãåāçćčéèêëēęíìîïīñńóòôöõøōúùûüūýÿžźżšśł';
const PLAIN = 'aaaaaaaccceeeeeeiiiiinnooooooouuuuuyyzzzssl';

/** The words of a query, folded; empty when too short to search. */
export function queryWords(q: string | null | undefined): string[] {
  const w = words(q).split(' ').filter(Boolean).slice(0, 6);
  return w.join('').length >= MIN_QUERY ? w : [];
}

/** Does every query word start a word of the text? (Teams, in memory.) */
export function wordsMatch(text: string, q: string[]): boolean {
  const hay = ` ${words(text)}`;
  return q.length > 0 && q.every(w => hay.includes(` ${w}`));
}

/** SQL: every query word starts a word of an already folded column. */
const startsWords = (folded: SQL, q: string[]) => and(...q.map(w => sql`(' ' || ${folded}) like ${`% ${w}%`}`));
/** SQL: a text column folded like words(): lower case, accents off, punctuation as spaces. */
const foldSql = (col: SQL) => sql`regexp_replace(translate(lower(coalesce(${col}, '')), ${ACCENTED}, ${PLAIN}), '[^a-z0-9]+', ' ', 'g')`;

export interface PlayerHit {
  id: number;
  firstName: string;
  lastName: string;
  position: string;
  photoKey: string | null;
  team: TeamRow | null;
  number: string | null;
}

export interface SearchResults {
  q: string[];
  players: PlayerHit[];
  alumni: PlayerHit[];
  teams: TeamRow[];
  news: Array<{ slug: string; title: string; summary: string | null; publishedAt: Date | null; kind: string }>;
}

export async function searchSite(leagueId: number, seasonId: number | null, raw: string | null | undefined): Promise<SearchResults> {
  const q = queryWords(raw);
  const empty: SearchResults = { q, players: [], alumni: [], teams: [], news: [] };
  if (!q.length) return empty;
  const [teams, found, stories] = await Promise.all([
    leagueTeams(leagueId),
    db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position, photoKey: players.photoKey })
      .from(players).where(and(eq(players.leagueId, leagueId), startsWords(sql`${players.searchName}`, q)))
      .orderBy(asc(players.lastName), asc(players.firstName)).limit(60),
    db.select({ slug: news.slug, title: news.title, summary: news.summary, publishedAt: news.publishedAt, kind: news.kind })
      .from(news).where(and(eq(news.leagueId, leagueId), eq(news.status, 'published'), lte(news.publishedAt, sql`now()`),
        startsWords(foldSql(sql`${news.title}`), q)))
      .orderBy(desc(news.publishedAt)).limit(20),
  ]);
  const roster = seasonId && found.length ? await db.select({ playerId: rosterEntries.playerId, teamId: rosterEntries.teamId, number: rosterEntries.number })
    .from(rosterEntries).where(and(eq(rosterEntries.seasonId, seasonId), inArray(rosterEntries.playerId, found.map(p => p.id)), notInArray(rosterEntries.status, ['released', 'traded'])))
    .orderBy(asc(rosterEntries.id)) : [];
  const on = new Map(roster.map(r => [r.playerId, r]));
  const hits = found.map(p => {
    const r = on.get(p.id);
    return { ...p, team: r ? teams.get(r.teamId) ?? null : null, number: r?.number ?? null };
  });
  return {
    q,
    players: hits.filter(p => on.has(p.id)),
    alumni: hits.filter(p => !on.has(p.id)),
    teams: [...teams.values()].filter(t => wordsMatch(`${t.city} ${t.name} ${t.abbr ?? ''}`, q)).sort((a, b) => Number(b.active) - Number(a.active)),
    news: stories,
  };
}
