// Reading the change history back: a page of saves (one transaction each), newest first, with
// the filters of the history page, and the names the lines mention. The wording is in
// history-text.ts.
import 'server-only';
import { and, desc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { auditLog } from '@/db/schema';
import { addDays, isIsoDay, zonedToUtc } from '@/lib/dates';
import type { League } from '@/lib/leagues';
import {
  AREAS, changeRefs, describe, gameText, HISTORY_TABLES, playerText, refsOf, teamText,
  type AreaKey, type Change, type Data, type Names, type Save,
} from './history-text';

export interface HistoryFilter {
  area: AreaKey | null;
  /** the person who saved */
  user: number | null;
  game: number | null;
  player: number | null;
  team: number | null;
  /** one thing's history: a suspension, a story */
  thing: { table: string; id: string } | null;
  /** league-local days, both included */
  from: string | null;
  to: string | null;
}

export const NO_FILTER: HistoryFilter = { area: null, user: null, game: null, player: null, team: null, thing: null, from: null, to: null };

/** Where a page of history starts: the save it comes after. */
export interface Cursor { at: string; tx: number }

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:?\d{2})?$/;
export const cursorText = (c: Cursor) => `${c.at}~${c.tx}`;
export function parseCursor(v: unknown): Cursor | null {
  const m = /^(.+)~(-?\d{1,18})$/.exec(String(v ?? ''));
  if (!m || !STAMP.test(m[1])) return null;
  return { at: m[1], tx: Number(m[2]) };
}

export const parseThing = (v: unknown): HistoryFilter['thing'] => {
  const m = /^([a-z_]{2,40}):([0-9a-z:._-]{1,120})$/.exec(String(v ?? ''));
  return m && HISTORY_TABLES.has(m[1]) ? { table: m[1], id: m[2] } : null;
};
export const dayParam = (v: unknown) => (isIsoDay(String(v ?? '')) ? String(v) : null);

function conditions(leagueId: number, tz: string, f: HistoryFilter): SQL[] {
  const w: SQL[] = [eq(auditLog.leagueId, leagueId)];
  if (f.area) w.push(inArray(auditLog.tableName, [...AREAS[f.area].tables]));
  if (f.user) w.push(eq(auditLog.userId, f.user));
  if (f.game) w.push(eq(auditLog.gameId, f.game));
  if (f.player) w.push(eq(auditLog.playerId, f.player));
  if (f.team) w.push(eq(auditLog.teamId, f.team));
  if (f.thing) w.push(eq(auditLog.tableName, f.thing.table), eq(auditLog.rowId, f.thing.id));
  if (f.from) w.push(gte(auditLog.at, zonedToUtc(f.from, '00:00', tz)));
  if (f.to) w.push(lt(auditLog.at, zonedToUtc(addDays(f.to, 1), '00:00', tz)));
  return w;
}

// The columns looked up for a name, table by table (never a secret: no password, no stream key).
const COLS: Record<string, string[]> = {
  teams: ['id', 'city', 'name', 'abbr'],
  players: ['id', 'first_name', 'last_name'],
  games: ['id', 'date', 'time', 'home_team_id', 'away_team_id', 'game_type', 'status', 'home_score', 'away_score', 'final_type'],
  game_events: ['id', 'game_id', 'type', 'team_id', 'period', 'elapsed', 'player_id', 'assist1_id', 'assist2_id', 'strength', 'infraction', 'pim'],
  seasons: ['id', 'name'], divisions: ['id', 'name'], venues: ['id', 'name'], award_types: ['id', 'name'],
  penalty_classes: ['id', 'name', 'minutes'], penalty_types: ['id', 'name'], player_lists: ['id', 'name'], drafts: ['id', 'name'],
  cameras: ['id', 'name'], playoff_series: ['id', 'round', 'round_name'],
  staff: ['id', 'name', 'role', 'team_id'], officials: ['id', 'first_name', 'last_name'],
  suspensions: ['id', 'person_name', 'player_id', 'team_id', 'kind', 'games', 'end_date', 'infraction'],
  incident_reports: ['id', 'person_name', 'player_id', 'team_id', 'game_id'],
  awards: ['id', 'award_type_id', 'player_id', 'team_id', 'person_name', 'season_id'],
  news: ['id', 'title', 'status', 'team_id', 'published_at'], sponsors: ['id', 'name', 'team_id'], media_files: ['id', 'name'],
  roster_entries: ['id', 'player_id', 'team_id', 'season_id', 'number', 'status'],
  roster_moves: ['id', 'player_id', 'team_id', 'kind', 'other_team_id', 'date'],
  league_members: ['id', 'user_id', 'role', 'team_id'], home_dates: ['id', 'team_id', 'date'], videos: ['id', 'game_id'],
  list_entries: ['id', 'first_name', 'last_name', 'player_id', 'team_id', 'list_id'],
  waivers: ['id', 'first_name', 'last_name', 'player_id', 'team_id'], trades: ['id', 'status', 'proposed_by_team_id'],
  purchases: ['id', 'label', 'email', 'source'],
  suspension_rules: ['id', 'name'], registration_forms: ['id', 'title'], registrations: ['id', 'first_name', 'last_name', 'form_id'],
  site_pages: ['id', 'title', 'team_id'], site_links: ['id', 'label', 'team_id'], photo_albums: ['id', 'title'],
  photos: ['id', 'caption', 'album_id'], ballots: ['id', 'title', 'groups'], official_blackouts: ['id', 'official_id', 'starts_on', 'ends_on'],
  // no league_id of their own: named by id
  users: ['id', 'name'], packages: ['id', 'name'], package_prices: ['id', 'label'],
  draft_picks: ['id', 'draft_id', 'round', 'pick', 'team_id'], trade_items: ['id', 'trade_id'], waiver_claims: ['id', 'waiver_id', 'team_id'],
};
const NO_LEAGUE = new Set(['users', 'packages', 'package_prices', 'draft_picks', 'trade_items', 'waiver_claims']);

async function fetchRows(table: string, ids: number[], leagueId: number): Promise<Data[]> {
  const cols = COLS[table];
  if (!cols || !ids.length) return [];
  const list = sql.join(cols.map(c => sql.identifier(c)), sql`, `);
  const idList = sql.join(ids.map(i => sql`${i}`), sql`, `);
  const scope = NO_LEAGUE.has(table) ? sql`` : sql` and league_id = ${leagueId}`;
  const res = await db.execute<Data>(sql`select ${list} from ${sql.identifier(table)} where id in (${idList})${scope}`);
  return res.rows;
}

/** The rows the changes mention, as they are now (three levels: a goal → its game → its teams). */
async function lookup(leagueId: number, start: Array<[string, number]>): Promise<Map<string, Data>> {
  const known = new Map<string, Data>();
  const tried = new Set<string>();
  let want = start;
  for (let round = 0; round < 3 && want.length; round++) {
    const byTable = new Map<string, number[]>();
    for (const [t, id] of want) {
      const k = `${t}:${id}`;
      if (tried.has(k) || !COLS[t]) continue;
      tried.add(k);
      const ids = byTable.get(t);
      if (ids) ids.push(id);
      else byTable.set(t, [id]);
    }
    const fetched = await Promise.all([...byTable].map(async ([t, ids]) => [t, await fetchRows(t, ids, leagueId)] as const));
    want = [];
    for (const [t, rows] of fetched) {
      for (const r of rows) {
        known.set(`${t}:${Number(r.id)}`, r);
        want.push(...refsOf([r], t));
      }
    }
  }
  return known;
}

function namesFor(league: League, known: Map<string, Data>): Names {
  return {
    base: `/office/${league.slug}`,
    tz: league.timezone,
    periods: league.rules.periods.count,
    get: (t, id) => known.get(`${t}:${Number(id)}`) ?? null,
  };
}

const toChange = (r: typeof auditLog.$inferSelect): Change => ({
  id: r.id, at: r.at, txId: Number(r.txId), userId: r.userId, actorName: r.actorName, actorRole: r.actorRole, via: r.via,
  table: r.tableName, rowId: r.rowId, op: r.op as Change['op'], gameId: r.gameId, playerId: r.playerId, teamId: r.teamId,
  seasonId: r.seasonId, old: (r.oldData as Data | null) ?? null, new: (r.newData as Data | null) ?? null,
});

/** A page of saves, newest first, each with the changes in it that match the filters. */
export async function historyPage(
  league: League, f: HistoryFilter, opts: { before?: Cursor | null; limit?: number } = {},
): Promise<{ saves: Save[]; next: Cursor | null }> {
  const limit = opts.limit ?? 25;
  const w = conditions(league.id, league.timezone, f);
  const page = [...w];
  if (opts.before) page.push(sql`(${auditLog.at}, ${auditLog.txId}) < (${opts.before.at}::timestamptz, ${opts.before.tx})`);
  // all the rows of one transaction share its start time (now()), so (at, tx) orders the saves
  const groups = await db
    .select({ tx: auditLog.txId, at: sql<string>`${auditLog.at}::text` })
    .from(auditLog)
    .where(and(...page))
    .groupBy(auditLog.at, auditLog.txId)
    .orderBy(desc(auditLog.at), desc(auditLog.txId))
    .limit(limit + 1);
  const more = groups.length > limit;
  const shown = groups.slice(0, limit);
  if (!shown.length) return { saves: [], next: null };
  const rows = await db.select().from(auditLog)
    .where(and(...w, inArray(auditLog.txId, shown.map(g => Number(g.tx)))))
    .orderBy(auditLog.id);
  const changes = rows.map(toChange);
  const known = await lookup(league.id, changes.flatMap(changeRefs));
  const last = shown[shown.length - 1];
  return { saves: describe(changes, namesFor(league, known)), next: more ? { at: last.at, tx: Number(last.tx) } : null };
}

/** The people who have saved something in this league, for the filter. */
export async function historyPeople(leagueId: number): Promise<Array<{ id: number; name: string }>> {
  const rows = await db
    .select({ id: auditLog.userId, name: sql<string>`max(${auditLog.actorName})` })
    .from(auditLog)
    .where(and(eq(auditLog.leagueId, leagueId), isNotNull(auditLog.userId)))
    .groupBy(auditLog.userId);
  return rows
    .map(r => ({ id: Number(r.id), name: r.name || 'Someone' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What a filtered history is about: "TOR at MTL, Sat, Dec 5", "Jordan Smith", "the story “…”". */
export async function historySubject(league: League, f: HistoryFilter): Promise<{ text: string; href: string | null } | null> {
  const base = `/office/${league.slug}`;
  const start: Array<[string, number]> = [];
  if (f.game) start.push(['games', f.game]);
  if (f.player) start.push(['players', f.player]);
  if (f.team) start.push(['teams', f.team]);
  const thingId = f.thing && /^\d+$/.test(f.thing.id) ? Number(f.thing.id) : null;
  if (f.thing && thingId) start.push([f.thing.table, thingId]);
  if (!start.length && !f.thing) return null;
  const N = namesFor(league, await lookup(league.id, start));
  if (f.game) return { text: gameText(N, f.game), href: N.get('games', f.game) ? `/${league.slug}/games/${f.game}` : null };
  if (f.player) return { text: playerText(N, f.player), href: null };
  if (f.team) return { text: `the ${teamText(N, f.team)}`, href: null };
  const t = f.thing!;
  const row = thingId ? N.get(t.table, thingId) : null;
  switch (t.table) {
    case 'suspensions': return { text: row ? `${String(row.person_name)}’s suspension` : 'a suspension since deleted', href: row ? `${base}/discipline/suspensions/${thingId}` : null };
    case 'news': return { text: row ? `the story “${String(row.title)}”` : 'a story since deleted', href: row ? `${base}/news/${thingId}` : null };
    case 'incident_reports': return { text: row ? `the incident report about ${String(row.person_name || 'a game')}` : 'an incident report since deleted', href: null };
    case 'sponsors': return { text: row ? `the sponsor ${String(row.name)}` : 'a sponsor since deleted', href: `${base}/sponsors` };
    default: return { text: row?.name ? String(row.name) : 'one thing', href: null };
  }
}
