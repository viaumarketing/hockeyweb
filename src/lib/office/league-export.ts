// A copy of everything a league keeps on the platform, for its office to download: a zip with a CSV
// file for each kind of row, the league's profile and settings as JSON, and a manifest. Read in one
// snapshot (a read-only transaction), a page of rows at a time through a cursor, and zipped into
// the download as it goes, so a big league never sits in memory.
import 'server-only';
import type { PoolClient } from 'pg';
import { pool } from '@/db';
import type { League } from '@/lib/leagues';
import { toReadableStream, zipStream, type ZipFile } from './zip';

/** One file of the copy: the table's rows of this league, by its own league_id or through a parent's. */
export interface ExportPart {
  table: string;
  /** the column holding the league's id (default league_id) */
  key?: string;
  /** or: rows whose `fk` is the id of one of the league's rows in `parent` */
  fk?: string;
  parent?: string;
  /** the parent's column holding the league's id (default league_id) */
  parentKey?: string;
  /** columns left out (secrets) */
  omit?: string[];
}

const own = (table: string, omit?: string[]): ExportPart => ({ table, omit });
const child = (table: string, fk: string, parent: string, parentKey?: string): ExportPart => ({ table, fk, parent, parentKey });

export const EXPORT_PARTS: ExportPart[] = [
  own('seasons'), own('divisions'), own('season_teams'), own('venues'), own('teams'), own('players'), own('roster_entries'), own('rookie_seasons'), own('roster_moves'),
  own('games'), own('game_events'), own('shootout_attempts'),
  child('game_lineups', 'game_id', 'games'), child('game_player_stats', 'game_id', 'games'), child('game_shots', 'game_id', 'games'),
  child('goal_on_ice', 'event_id', 'game_events'), child('game_officials', 'game_id', 'games'), child('game_signoffs', 'game_id', 'games'),
  own('officials'), own('staff'), own('home_dates'), own('playoff_series'), own('playoff_teams'),
  own('penalty_classes'), own('penalty_types'), own('penalty_links'), own('suspensions'), child('suspension_moves', 'suspension_id', 'suspensions'),
  own('incident_reports'), child('penalty_reviews', 'event_id', 'game_events'),
  own('player_lists'), own('list_entries'), own('waivers'), child('waiver_claims', 'waiver_id', 'waivers'),
  own('trades'), child('trade_teams', 'trade_id', 'trades'), child('trade_items', 'trade_id', 'trades'),
  own('drafts'), child('draft_order', 'draft_id', 'drafts'), child('draft_prospects', 'draft_id', 'drafts'), child('draft_picks', 'draft_id', 'drafts'),
  own('award_types'), own('awards'), own('star_picks'), own('news'), own('recaps'), own('sponsors'), own('media_files'), own('league_domains'),
  own('videos'), own('cameras', ['ingest', 'input_id', 'old_inputs']),
  own('lineup_submissions'), own('shot_locations'), own('suspension_rules'), own('official_blackouts'),
  own('site_pages'), own('site_links'), own('photo_albums'), own('photos'), child('photo_tags', 'photo_id', 'photos'),
  own('registration_forms'), own('registrations'),
  own('ballots'), child('ballot_candidates', 'ballot_id', 'ballots'),
  // votes without who cast them
  { ...child('ballot_votes', 'ballot_id', 'ballots'), omit: ['user_id'] }, own('game_fan_votes', ['user_id']),
  own('social_accounts', ['token', 'refresh_token']), own('social_posts'),
  { table: 'packages', key: 'owner_league_id' }, child('package_prices', 'package_id', 'packages', 'owner_league_id'),
];

/** Tables with a league_id that the copy leaves out, and why (a test checks each such table is in one list or the other). */
export const LEFT_OUT: Record<string, string> = {
  audit_log: 'The change history: it stays in the office (Change history).',
  league_members: 'Staff accounts are in staff-accounts.csv: names, emails and roles only.',
  purchases: 'Fans’ purchases: see Passes & packages in the office.',
  payments: 'Fans’ payments.',
  league_follows: 'Fans who follow the league.',
  team_follows: 'Fans who follow a team.',
  video_views: 'Who watched which video.',
  alerts_sent: 'Alerts sent to fans.',
  email_log: 'Emails sent to people.',
  api_keys: 'Secret keys.',
  league_billing: 'The league’s plan: see Billing in the office.',
  league_invoices: 'The league’s plan invoices: see Billing in the office.',
  package_leagues: 'The platform’s packages that include the league.',
};

/** Columns never written, whatever the table: anything secret. */
const SECRET = /(secret|token|password|_hash)$/i;

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

/** The rows' WHERE, with the league's id as $1. */
export function partWhere(p: ExportPart): string {
  if (p.fk && p.parent) return `${q(p.fk)} in (select id from ${q(p.parent)} where ${q(p.parentKey ?? 'league_id')} = $1)`;
  return `${q(p.key ?? 'league_id')} = $1`;
}

/** A value as a CSV cell. A text starting like a formula (= + - @) gets a ' so spreadsheets show it as text; numbers stay as they are. */
export function csvCell(v: unknown): string {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const csvLine = (cells: unknown[]) => `${cells.map(csvCell).join(',')}\r\n`;

let cursors = 0;

/** The rows of one query, a page at a time, through a cursor (inside the snapshot's transaction). */
async function* pages(client: PoolClient, text: string, params: unknown[], size = 1000) {
  const name = `hw_export_${++cursors}`;
  await client.query(`declare ${name} no scroll cursor for ${text}`, params);
  try {
    for (;;) {
      const r = await client.query(`fetch ${size} from ${name}`);
      yield { fields: r.fields.map(f => f.name), rows: r.rows as Record<string, unknown>[] };
      if (r.rows.length < size) return;
    }
  } finally {
    await client.query(`close ${name}`).catch(() => {});
  }
}

export interface FileStat { file: string; rows: number; columns: string[] }

async function* tableCsv(client: PoolClient, p: ExportPart, leagueId: number, hasId: boolean, stat: FileStat): AsyncGenerator<string> {
  const text = `select * from ${q(p.table)} where ${partWhere(p)}${hasId ? ' order by id' : ''}`;
  let head: string[] | null = null;
  for await (const page of pages(client, text, [leagueId])) {
    if (!head) {
      head = page.fields.filter(f => !SECRET.test(f) && !p.omit?.includes(f));
      stat.columns = head;
      yield csvLine(head);
    }
    if (!page.rows.length) continue;
    const cols = head;
    stat.rows += page.rows.length;
    yield page.rows.map(r => csvLine(cols.map(c => r[c]))).join('');
  }
}

/** Which parts this database has (a table or column may be missing on an older or newer schema). */
async function availableParts(client: PoolClient): Promise<{ parts: ExportPart[]; withId: Set<string>; missing: string[] }> {
  const tables = [...new Set(EXPORT_PARTS.flatMap(p => [p.table, ...(p.parent ? [p.parent] : [])]))];
  const r = await client.query<{ t: string; c: string }>(
    `select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and table_name = any($1)`, [tables]);
  const cols = new Map<string, Set<string>>();
  for (const row of r.rows) (cols.get(row.t) ?? cols.set(row.t, new Set()).get(row.t)!).add(row.c);
  const has = (t: string, c: string) => !!cols.get(t)?.has(c);
  const parts: ExportPart[] = [];
  const missing: string[] = [];
  for (const p of EXPORT_PARTS) {
    const ok = p.fk && p.parent ? has(p.table, p.fk) && has(p.parent, 'id') && has(p.parent, p.parentKey ?? 'league_id') : has(p.table, p.key ?? 'league_id');
    if (ok) parts.push(p);
    else missing.push(p.table);
  }
  return { parts, withId: new Set([...cols].filter(([, c]) => c.has('id')).map(([t]) => t)), missing };
}

const once = (s: string) => [s];

/** The copy's files, read in one snapshot. The connection goes back to the pool when the download ends or stops. */
async function* exportFiles(league: Pick<League, 'id' | 'slug' | 'name'>, opts: { by: string; platform: string; now: Date }): AsyncGenerator<ZipFile> {
  const client = await pool.connect();
  let done = false;
  try {
    await client.query('begin isolation level repeatable read read only');
    const { parts, withId, missing } = await availableParts(client);
    const [row] = (await client.query('select * from leagues where id = $1', [league.id])).rows;
    yield { name: 'league.json', data: once(`${JSON.stringify(row ?? null, null, 2)}\n`) };

    const stats: FileStat[] = [];
    for (const p of parts) {
      const stat: FileStat = { file: `${p.table}.csv`, rows: 0, columns: [] };
      stats.push(stat);
      yield { name: stat.file, data: tableCsv(client, p, league.id, withId.has(p.table), stat) };
    }
    const staff = await client.query(`
      select u.name, u.email, m.role, case when t.id is null then null else concat_ws(' ', t.city, t.name) end as team, m.created_at as added
      from league_members m join users u on u.id = m.user_id left join teams t on t.id = m.team_id
      where m.league_id = $1 order by u.name nulls last, u.email, m.role`, [league.id]);
    const staffCols = ['name', 'email', 'role', 'team', 'added'];
    stats.push({ file: 'staff-accounts.csv', rows: staff.rows.length, columns: staffCols });
    yield { name: 'staff-accounts.csv', data: once(csvLine(staffCols) + staff.rows.map(r => csvLine(staffCols.map(c => r[c]))).join('')) };

    yield {
      name: 'manifest.json',
      data: once(`${JSON.stringify({
        league: { id: league.id, slug: league.slug, name: league.name },
        exportedAt: opts.now.toISOString(),
        exportedBy: opts.by,
        files: [{ file: 'league.json', rows: row ? 1 : 0 }, ...stats],
        leftOut: LEFT_OUT,
        ...(missing.length ? { notOnThisPlatform: missing } : {}),
      }, null, 2)}\n`),
    };
    yield {
      name: 'README.txt',
      data: once([
        `A copy of the ${league.name}'s data on ${opts.platform}, made ${opts.now.toISOString().slice(0, 16).replace('T', ' ')} UTC by ${opts.by}.`,
        '',
        'Each .csv file holds one kind of row: seasons, teams, players, games, game events, and so on.',
        'The columns keep the database\'s own names, and ids link the files together: in games.csv,',
        'home_team_id is the id of a row in teams.csv. Times are in UTC (ISO 8601).',
        '',
        'league.json holds the league\'s profile and settings. manifest.json lists every file with its',
        'number of rows, and what the copy leaves out and why (fans\' purchases, the change history...).',
        'Pictures and logos aren\'t in the copy: they stay on the platform (the *_key columns name them).',
        '',
      ].join('\r\n')),
    };
    await client.query('commit');
    done = true;
  } finally {
    if (!done) await client.query('rollback').catch(() => {});
    client.release();
  }
}

/** The bytes of the league's copy, as they're made. */
export function leagueExport(league: Pick<League, 'id' | 'slug' | 'name'>, opts: { by: string; platform: string; now?: Date }): AsyncGenerator<Buffer> {
  const now = opts.now ?? new Date();
  return zipStream(exportFiles(league, { ...opts, now }), now);
}

/** The league's copy as a download's body. */
export function leagueExportStream(league: Pick<League, 'id' | 'slug' | 'name'>, opts: { by: string; platform: string }): ReadableStream<Uint8Array> {
  return toReadableStream(leagueExport(league, opts), err => console.error(`[office] league ${league.id} data copy:`, (err as Error).message));
}
