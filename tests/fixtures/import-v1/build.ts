// A small V1 league database for the importer tests: V1's real schema (v1-schema.sql), a few
// rows in every table, and an uploads folder with a handful of images.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export const PASSWORDS = { admin: 'admin-pass-1', manager: 'manager-pass-1' };

/** A password hash exactly as V1 (src/lib/auth.js) made it. */
export function v1Hash(pw: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const png = (tag: string) => Buffer.concat([PNG, Buffer.from(tag)]); // same picture, different file
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0fixture-jpeg')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#c00"/></svg>');

export const T0 = Date.UTC(2026, 9, 1, 12); // 2026-10-01 12:00 UTC, for V1's millisecond times

function insert(db: DatabaseSync, table: string, row: Record<string, string | number | null>) {
  const keys = Object.keys(row);
  db.prepare(`insert into ${table} (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`).run(...keys.map(k => row[k]));
}

export interface Fixture {
  dir: string;
  dbPath: string;
  uploadsDir: string;
}

/** Make a temporary folder with league.db and uploads/. */
export async function buildFixture(): Promise<Fixture> {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-v1-'));
  const uploadsDir = path.join(dir, 'uploads');
  fs.mkdirSync(uploadsDir);
  fs.writeFileSync(path.join(uploadsDir, 'league-logo.png'), png('league'));
  fs.writeFileSync(path.join(uploadsDir, 'bears.png'), png('bears'));
  fs.writeFileSync(path.join(uploadsDir, 'alex.jpg'), JPEG);
  fs.writeFileSync(path.join(uploadsDir, 'news-pic.png'), png('news'));
  fs.writeFileSync(path.join(uploadsDir, 'sponsor.svg'), SVG);
  fs.writeFileSync(path.join(uploadsDir, 'notes.txt'), 'not an image at all, really');

  const dbPath = path.join(dir, 'league.db');
  // V1 ran with foreign keys on; off here so rows can go in any order (and the importer copes with orphans)
  const db = new DatabaseSync(dbPath, { enableForeignKeyConstraints: false });
  db.exec(fs.readFileSync(path.join(import.meta.dirname, 'v1-schema.sql'), 'utf8'));
  const I = (t: string, r: Record<string, string | number | null>) => insert(db, t, r);

  const settings: Record<string, string> = {
    league_name: 'Fixture Valley Hockey League', league_short: 'FVHL', tagline: 'Hockey in the valley.', timezone: 'America/Vancouver',
    primary_color: '#112233', accent_color: '#445566', logo_url: '/uploads/league-logo.png', points_win: '2', video_access: 'paid',
    pass_game: '599', pass_month: '1299', pass_season: '6999', pass_currency: 'cad', site_url: 'https://www.fvhl.test/', base_domain: 'fvhl.test',
    facebook: 'https://facebook.com/fvhl', contact_email: 'Office@FVHL.test', review_pim: '20', ap_game_limit: '5',
    playoff_format: '{"qualify":"division","per_group":2,"bracket":"league","rounds":[{"name":"Semis","best_of":3},{"name":"Final","best_of":5}]}',
  };
  for (const [key, value] of Object.entries(settings)) I('settings', { key, value });

  I('divisions', { id: 10, name: 'North', sort_order: 1 });
  I('divisions', { id: 20, name: 'South', sort_order: 2 });
  I('seasons', { id: 1, name: '2025-26', start_date: '2025-09-01', end_date: '2026-04-30', is_current: 0, created_at: '2025-08-01 10:00:00' });
  I('seasons', { id: 2, name: '2026-27', start_date: '2026-09-01', end_date: '2027-04-30', is_current: 1, created_at: '2026-08-01 10:00:00' });
  I('playoffs', { season_id: 1, format: '{"qualify":"league","total":2,"rounds":[{"name":"Final","best_of":3}]}' });

  I('cameras', { id: 1, name: 'Bear Den', provider: 'demo', input_id: 'demo-1', state: 'off', created_at: T0 });
  I('teams', {
    id: 1, slug: 'north-bears', city: 'North', name: 'Bears', abbr: 'NBR', division_id: 10, primary_color: '#000000', secondary_color: '#ffcc00',
    logo_url: '/uploads/bears.png', arena: 'Bear Den', arena_address: '1 Den Rd', custom_domain: 'www.bearshockey.test', camera_id: 1,
    website: 'www.bears.test', twitter: 'https://x.com/bears', created_at: '2025-08-01 10:00:00',
  });
  I('teams', { id: 2, slug: 'south-wolves', city: 'South', name: 'Wolves', abbr: 'SWV', division_id: 20, arena: 'Wolf Arena', created_at: '2025-08-01 10:00:00' });
  I('teams', { id: 3, slug: 'east-hawks', city: 'East', name: 'Hawks', abbr: 'EHK', division_id: 20, arena: 'bear  den', active: 0 });

  const players: [number, string, string, string, string | null, string | null][] = [
    [1, 'Alex', 'Able', 'F', '2007-03-04', '/uploads/alex.jpg'], [2, 'Ben', 'Baker', 'D', '2007-05-06', null],
    [3, 'Gus', 'Goalie', 'G', null, null], [4, 'Carl', 'Cole', 'C', null, null], [5, 'Dan', 'Dole', 'RW', null, null],
    [6, 'Gary', 'Guard', 'G', '2008-02-30', null], [7, 'Nobody', 'Free', 'F', null, null],
  ];
  for (const [id, first_name, last_name, position, birthdate, photo_url] of players) {
    I('players', { id, first_name, last_name, position, birthdate, photo_url, shoots: 'L', created_at: '2025-08-02 10:00:00' });
  }
  const roster: [number, number, number, string, string, string | null][] = [
    [2, 1, 1, '9', 'active', 'C'], [2, 1, 2, '4', 'active', null], [2, 1, 3, '31', 'AP', null],
    [2, 2, 4, '10', 'active', 'A'], [2, 2, 5, '11', 'active', null], [2, 2, 6, '1', 'active', null], [1, 1, 1, '19', 'active', null],
  ];
  roster.forEach(([season_id, team_id, player_id, number, status, letter], i) => I('roster', { id: i + 1, season_id, team_id, player_id, number, status, letter }));
  I('staff', { id: 1, team_id: 1, name: 'Coach Carter', role: 'Head Coach', email: 'carter@bears.test' });
  I('penalty_classes', { id: 1, name: 'Minor', minutes: 2, power_play: 1 });
  I('penalty_classes', { id: 2, name: 'Major', minutes: 5, power_play: 1, review: 1 });
  I('penalty_types', { id: 1, name: 'Tripping', class_id: 1 });
  I('penalty_types', { id: 2, name: 'Spearing', class_id: 2, review: 1, active: 0 });
  I('officials', { id: 1, first_name: 'Rita', last_name: 'Ref', role: 'referee', created_at: T0 });
  I('playoff_series', { id: 1, season_id: 1, round: 1, slot: 1, round_name: 'Final', best_of: 3, high_team_id: 1, low_team_id: 2 });
  I('playoff_teams', { season_id: 1, team_id: 1, seed: 1, rank: 1 });
  I('playoff_teams', { season_id: 1, team_id: 2, seed: 2, rank: 2 });

  // games: a regulation win, an overtime win, a shootout loss, one to be announced, a live one, and a playoff game
  const G = (r: Record<string, string | number | null>) => I('games', { season_id: 2, game_type: 'regular', updated_at: '2026-10-01 12:00:00', ...r });
  G({ id: 101, date: '2026-10-03', time: '19:00', home_team_id: 1, away_team_id: 2, venue: '', status: 'final', period: 3, home_score: 3, away_score: 1, final_type: 'REG', officials: 'Rita Ref', star1_id: 1 });
  G({ id: 102, date: '2026-10-10', time: '19:30', home_team_id: 2, away_team_id: 1, venue: 'Wolf Arena', status: 'final', period: 4, home_score: 2, away_score: 3, final_type: 'OT', officials: 'Sam Stripes' });
  G({ id: 103, date: '2026-10-17', time: '18:00', home_team_id: 1, away_team_id: 2, venue: 'Neutral Site Rink', status: 'final', period: 5, home_score: 2, away_score: 3, final_type: 'SO', so_winner_team_id: 2 });
  G({ id: 104, date: '2026-11-01', time: null, home_team_id: 2, away_team_id: 1, status: 'scheduled' });
  G({ id: 105, date: '2026-12-12', time: '19:00', home_team_id: 1, away_team_id: 2, status: 'live', period: 2, clock_remaining: 754, clock_running: 1, clock_set_at: T0, camera_id: 1, free_video: 1 });
  I('games', { id: 201, season_id: 1, game_type: 'playoff', series_id: 1, date: '2026-04-10', time: '19:00', home_team_id: 1, away_team_id: 2, status: 'final', period: 3, home_score: 4, away_score: 0, final_type: 'REG' });

  const E = (r: Record<string, string | number | null>) => I('game_events', { created_at: '2026-10-04 03:00:00', ...r });
  // game 101: 3-1 Bears
  E({ id: 1, game_id: 101, type: 'goalie', team_id: 1, period: 1, elapsed: 0, player_id: 3 });
  E({ id: 2, game_id: 101, type: 'goalie', team_id: 2, period: 1, elapsed: 0, player_id: 6 });
  E({ id: 3, game_id: 101, type: 'goal', team_id: 1, period: 1, elapsed: 300, player_id: 1, assist1_id: 2, strength: 'EV' });
  E({ id: 4, game_id: 101, type: 'penalty', team_id: 2, period: 1, elapsed: 400, player_id: 5, pim: 2, infraction: 'Tripping', penalty_class_id: 1 });
  E({ id: 5, game_id: 101, type: 'goal', team_id: 1, period: 1, elapsed: 500, player_id: 2, assist1_id: 1, strength: 'PP' });
  E({ id: 6, game_id: 101, type: 'goal', team_id: 2, period: 3, elapsed: 50, player_id: 4, assist1_id: 5, strength: 'EV' });
  E({ id: 7, game_id: 101, type: 'goal', team_id: 1, period: 3, elapsed: 1150, player_id: 1, strength: 'EN' });
  // game 102: Bears win 3-2 in overtime
  E({ id: 8, game_id: 102, type: 'goalie', team_id: 2, period: 1, elapsed: 0, player_id: 6 });
  E({ id: 9, game_id: 102, type: 'goalie', team_id: 1, period: 1, elapsed: 0, player_id: 3 });
  E({ id: 10, game_id: 102, type: 'goal', team_id: 2, period: 1, elapsed: 100, player_id: 4 });
  E({ id: 11, game_id: 102, type: 'goal', team_id: 1, period: 2, elapsed: 200, player_id: 1 });
  E({ id: 12, game_id: 102, type: 'goal', team_id: 2, period: 3, elapsed: 300, player_id: 5 });
  E({ id: 13, game_id: 102, type: 'goal', team_id: 1, period: 3, elapsed: 900, player_id: 2 });
  E({ id: 14, game_id: 102, type: 'goal', team_id: 1, period: 4, elapsed: 60, player_id: 1, assist1_id: 2 });

  for (const [tid, pid] of [[1, 1], [1, 2], [1, 3], [2, 4], [2, 5], [2, 6]]) {
    I('game_lineups', { game_id: 101, team_id: tid, player_id: pid });
    I('goal_onice', { event_id: 3, team_id: tid, player_id: pid });
  }
  I('game_shots', { game_id: 101, team_id: 1, period: 1, shots: 10 });
  I('game_shots', { game_id: 101, team_id: 2, period: 1, shots: 7 });
  I('game_player_stats', { game_id: 101, player_id: 1, team_id: 1, shots: 4, toi: 1100 });
  I('game_officials', { game_id: 101, official_id: 1, role: 'referee', slot: 1 });
  I('game_signoffs', { game_id: 101, side: 'home', name: 'Coach Carter', title: 'Head Coach', staff_id: 1, signature: 'M1 1L2 2', signed_at: T0 + 3 * 86_400_000, user_id: 1 });
  I('game_signoffs', { game_id: 101, side: 'referee', name: 'Rita Ref', official_id: 1, signed_at: T0 + 3 * 86_400_000 });
  I('videos', { id: 1, provider: 'demo', video_id: 'demo-game-101', camera_id: 1, game_id: 101, matched: 'auto', status: 'ready', duration: 7200, started_at: T0, created_at: T0 });

  I('news', { id: 1, slug: 'season-opens', title: 'The season opens', summary: 'Here we go.', body: 'Look: ![opening night](/uploads/news-pic.png)\n\n<img src="/uploads/news-pic.png">', image_url: '/uploads/news-pic.png', author: 'Office', featured: 1, published: 1, published_at: '2026-09-01 08:00:00', created_at: '2026-09-01 15:00:00' });
  I('news', { id: 2, slug: 'bears-beat-wolves', title: 'Bears beat Wolves 3-1', body: 'Recap.', image_url: '/games/101/share.png?v=abc', published: 1, published_at: '2026-10-03 22:00:00', created_at: '2026-10-04 05:00:00' });
  I('news', { id: 3, slug: 'coming-soon', title: 'Coming soon', body: 'Draft.', published: 0, published_at: '2027-01-01 12:00:00', created_at: '2026-10-05 05:00:00' });
  I('news', { id: 4, slug: 'lost-picture', title: 'Lost picture', body: 'Text.', image_url: '/uploads/nope.png', published: 1, published_at: '2026-10-06 09:00:00', created_at: '2026-10-06 16:00:00' });
  I('recaps', { game_id: 101, news_id: 2, hash: 'abc123', facts: 'f00d', writer: 'template', made_at: T0, updated_at: T0 });
  I('sponsors', { id: 1, name: 'Big Sponsor', url: 'www.bigsponsor.test', logo_url: '/uploads/sponsor.svg', tier: 'Gold', sort_order: 1 });
  I('sponsors', { id: 2, name: 'Team Sponsor', team_id: 1, logo_url: '/uploads/notes.txt', sort_order: 2 });
  I('home_dates', { id: 1, season_id: 2, team_id: 1, date: '2026-10-03', time: '19:00', venue: 'Bear Den', opponent_id: 2 });
  I('roster_moves', { id: 1, season_id: 2, team_id: 1, player_id: 3, kind: 'ap', date: '2026-10-01', created_at: T0, created_by: 1 });

  I('player_lists', { id: 1, name: 'Protected List', slug: 'protected-list', kind: 'protected', max_size: 40, public: 1 });
  I('list_entries', { id: 1, list_id: 1, team_id: 1, first_name: 'Pat', last_name: 'Prospect', birthdate: '2011-05-05', added_by: 1, added_at: '2026-06-06 21:00:00' });
  I('drafts', { id: 1, name: '2026 Draft', slug: '2026-draft', season_id: 2, draft_date: '2026-06-06 18:00', rounds: 1, status: 'complete', list_id: 1 });
  I('draft_order', { draft_id: 1, team_id: 1, position: 1 });
  I('draft_order', { draft_id: 1, team_id: 2, position: 2 });
  I('draft_prospects', { id: 1, draft_id: 1, first_name: 'Pat', last_name: 'Prospect', birthdate: '2011-05-05' });
  I('draft_picks', { id: 1, draft_id: 1, round: 1, pick: 1, overall: 1, team_id: 1, original_team_id: 1, prospect_id: 1, entry_id: 1, player_name: 'Pat Prospect', made_by: 1, made_at: '2026-06-07 01:05:00' });
  I('trades', { id: 1, status: 'approved', season_id: 2, created_by: 1, decided_by: 1, decided_at: '2026-10-20 15:00:00', created_at: '2026-10-19 10:00:00' });
  I('trade_teams', { trade_id: 1, team_id: 1, status: 'accepted' });
  I('trade_teams', { trade_id: 1, team_id: 2, status: 'accepted' });
  I('trade_items', { id: 1, trade_id: 1, from_team_id: 1, to_team_id: 2, kind: 'player', player_id: 2, description: 'Ben Baker' });
  I('trade_items', { id: 2, trade_id: 1, from_team_id: 2, to_team_id: 1, kind: 'pick', pick_id: 1, description: '2026 first round' });
  I('waivers', { id: 1, entry_id: 1, list_id: 1, team_id: 1, season_id: 2, first_name: 'Pat', last_name: 'Prospect', placed_at: T0, placed_by: 1, clears_at: T0 + 2 * 86_400_000, status: 'claimed', claim_id: 1, ended_at: T0 + 2 * 86_400_000 });
  I('waiver_claims', { id: 1, waiver_id: 1, team_id: 2, status: 'approved', created_at: T0 + 3_600_000, created_by: 3, decided_at: T0 + 2 * 86_400_000, decided_by: 1 });
  I('suspensions', { id: 1, season_id: 2, player_id: 5, person_name: 'Dan Dole', team_id: 2, game_id: 101, event_id: 4, infraction: 'Tripping', kind: 'games', games: 2, start_date: '2026-10-04', created_by: 1, created_at: '2026-10-04 12:00:00' });
  I('suspension_moves', { suspension_id: 1, team_id: 1, from_date: '2026-10-20' });
  I('penalty_reviews', { event_id: 4, decided_by: 1, decided_at: '2026-10-04 13:00:00', note: 'Reviewed' });
  I('incident_reports', { id: 1, game_id: 101, event_id: 4, team_id: 2, player_id: 5, kind: 'Match penalty', body: 'Report.', reporter: 'Rita Ref', official_id: 1, status: 'closed', decision: 'suspension', suspension_id: 1, decided_by: 1, decided_at: T0, created_at: T0 });
  I('award_types', { id: 1, name: 'MVP', winner: 'player', created_at: T0 });
  I('awards', { id: 1, season_id: 1, award_type_id: 1, player_id: 1, team_id: 1, created_by: 1, created_at: T0 });

  I('users', { id: 1, email: 'Admin@FVHL.test', name: 'Office Admin', password_hash: v1Hash(PASSWORDS.admin), role: 'admin', email_verified: 1, last_login_at: T0, alerts: '{"push":{"goal":true},"email":{"digest":false}}', created_at: '2025-08-01 10:00:00' });
  I('users', { id: 2, email: 'manager@fvhl.test', name: 'Team Manager', password_hash: v1Hash(PASSWORDS.manager), role: 'team', team_id: 1, totp_on: 1, totp_secret: 'JBSWY3DPEHPK3PXP', totp_at: T0, totp_step: 123, totp_backup: '{"salt":"x","hashes":[]}' });
  I('users', { id: 3, email: 'scorer@fvhl.test', name: 'Scorer', password_hash: 'not-a-hash', role: 'scorekeeper' });
  I('users', { id: 4, email: 'fan@fvhl.test', name: null, password_hash: v1Hash('fan-pass-1'), role: 'fan' });
  I('users', { id: 5, email: 'ADMIN@fvhl.test ', name: 'Admin Again', password_hash: v1Hash('other'), role: 'team', team_id: 2 });
  I('user_follows', { user_id: 4, team_id: 1 });
  I('sessions', { token: 'abc', user_id: 1, expires_at: T0 });
  I('push_subs', { id: 1, user_id: 4, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a', created_at: T0 });

  const day = 86_400_000;
  I('passes', { id: 1, user_id: 4, kind: 'game', game_id: 105, status: 'active', source: 'stripe', label: 'Game pass', amount: 599, currency: 'cad', starts_at: T0, checkout_id: 'cs_1', payment_id: 'pi_1', created_at: T0, updated_at: T0 });
  I('passes', { id: 2, user_id: 4, kind: 'month', status: 'active', source: 'stripe', label: 'Month pass', amount: 1299, currency: 'cad', starts_at: T0, ends_at: T0 + 30 * day, renews: 1, checkout_id: 'cs_2', payment_id: 'pi_2', subscription_id: 'sub_2', created_at: T0, updated_at: T0 });
  I('passes', { id: 3, user_id: 2, kind: 'season', season_id: 2, status: 'active', source: 'stripe', label: 'Season pass', amount: 6999, currency: 'cad', starts_at: T0, payment_id: 'pi_3', created_at: T0, updated_at: T0 });
  I('passes', { id: 4, user_id: 1, kind: 'month', status: 'active', source: 'office', label: 'Every-game pass · 30 days', amount: 0, starts_at: T0, ends_at: T0 + 30 * day, note: 'thanks', created_by: 1, created_at: T0, updated_at: T0 });
  I('passes', { id: 5, user_id: 4, kind: 'game', game_id: 101, status: 'refunded', source: 'stripe', amount: 599, currency: 'cad', starts_at: T0, payment_id: 'pi_5', created_at: T0, updated_at: T0 });

  I('changes', { id: 1, at: T0, grp: 7, user_id: 1, who: 'Office Admin', role: 'admin', via: 'POST /admin/games/101', tbl: 'games', op: 'change', row_id: 101, game_id: 101, old: '{"home_score":2,"home_team_id":1}', new: '{"home_score":3,"home_team_id":1}' });
  db.close();
  return { dir, dbPath, uploadsDir };
}
