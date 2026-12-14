// The change history in words. audit_log keeps every row a person added, changed or deleted
// (drizzle/0002_audit.sql: one transaction is one save); this turns one save's rows into the
// lines a league admin reads, "Made TOR at MTL, Sat, Dec 5 final: 2–3 in overtime", with each
// value before and after it. Pure: the names of the teams, players and games the rows mention
// come in a Names lookup (history.ts fetches them for the page), so the wording is tested
// without a database.
import { formatDay, formatStamp, formatTime } from '@/lib/dates';
import { mmss, periodLabel, posName, ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { linkWords } from '@/lib/hockey/penalties';
import { DEFAULT_SETTINGS } from '@/lib/hockey/settings';
import { TIEBREAKER_BY_KEY } from '@/lib/hockey/standings';
import { formatMoney } from '@/lib/money';
import { isSlot, periodName, slotTitle, type StarPeriod, type StarSlot } from './star-rules';

export type Op = 'insert' | 'update' | 'delete';
export type Data = Record<string, unknown>;

/** One row of audit_log. */
export interface Change {
  id: number;
  at: Date;
  txId: number;
  userId: number | null;
  actorName: string | null;
  actorRole: string | null;
  via: string | null;
  table: string;
  rowId: string | null;
  op: Op;
  gameId: number | null;
  playerId: number | null;
  teamId: number | null;
  seasonId: number | null;
  old: Data | null;
  new: Data | null;
}

/** "Label: from → to". from undefined: a value set when the thing was added. */
export interface Detail {
  label: string;
  from?: string;
  to: string;
  /** colours: shown as swatches beside the codes */
  swatch?: { from?: string | null; to?: string | null };
  /** long text (a story, an about page): the words before and after, shown on demand */
  long?: { from: string | null; to: string | null };
}

export interface Line {
  text: string;
  details: Detail[];
  /** where to see it: its office page, or the history of its game, player or team */
  href: string | null;
  table: string;
  op: Op;
  gameId: number | null;
}

/** One save: what one person changed in one go. */
export interface Save {
  key: string;
  at: Date;
  who: string;
  userId: number | null;
  role: string;
  /** where it was saved, when the lines don't say: "the scorekeeping console", "an invitation" */
  where: string;
  lines: Line[];
}

/** The rows the history mentions, as they are now (null: deleted since, or not looked up). */
export interface Names {
  /** '/office/<slug>' */
  base: string;
  tz: string;
  /** regulation periods, for overtime labels */
  periods: number;
  get(table: string, id: unknown): Data | null;
}

// ---- What is where ----

export const AREAS = {
  games: { label: 'Games and scores', tables: ['games', 'game_events', 'goal_on_ice', 'game_shots', 'game_lineups', 'game_player_stats', 'game_officials', 'game_signoffs', 'officials', 'official_blackouts', 'lineup_submissions'] },
  rosters: { label: 'Rosters and players', tables: ['roster_entries', 'roster_moves', 'players', 'staff', 'rookie_seasons'] },
  discipline: { label: 'Discipline', tables: ['suspensions', 'suspension_rules', 'penalty_reviews', 'incident_reports'] },
  movement: { label: 'Trades, waivers, lists and drafts', tables: ['trades', 'trade_items', 'waivers', 'waiver_claims', 'player_lists', 'list_entries', 'drafts', 'draft_picks'] },
  league: { label: 'Teams, seasons and schedule', tables: ['teams', 'seasons', 'divisions', 'season_teams', 'venues', 'home_dates', 'playoff_teams', 'playoff_series'] },
  content: { label: 'News, pages, photos and sponsors', tables: ['news', 'sponsors', 'media_files', 'site_pages', 'site_links', 'photo_albums', 'photos', 'social_accounts'] },
  awards: { label: 'Awards and fan voting', tables: ['awards', 'award_types', 'star_picks', 'ballots', 'ballot_candidates'] },
  settings: { label: 'Settings and rules', tables: ['leagues', 'league_domains', 'penalty_classes', 'penalty_types', 'penalty_links'] },
  staff: { label: 'Office staff and accounts', tables: ['league_members', 'users'] },
  video: { label: 'Cameras and video', tables: ['cameras', 'videos'] },
  store: { label: 'Passes and packages', tables: ['packages', 'package_leagues', 'package_prices', 'purchases', 'promo_codes'] },
  registration: { label: 'Registration', tables: ['registration_forms', 'registrations'] },
} as const;
export type AreaKey = keyof typeof AREAS;
export const isArea = (k: unknown): k is AreaKey => typeof k === 'string' && Object.hasOwn(AREAS, k);

/** Every table the history shows, for "the history of this one thing" links. */
export const HISTORY_TABLES = new Set<string>(Object.values(AREAS).flatMap(a => a.tables));

const ROLE_NAMES: Record<string, string> = {
  admin: 'League admin', editor: 'Editor', scorekeeper: 'Scorekeeper', team: 'Team manager',
  'platform-admin': 'Platform staff', owner: 'Platform staff', fan: '', official: 'Official', signup: '',
};
export const roleName = (r: string | null | undefined) => (r ? ROLE_NAMES[r] ?? r : '');

const SECTIONS: Record<string, string> = {
  settings: 'League settings', rules: 'Rules & standings', staff: 'Staff & roles', history: 'Change history',
  news: 'News', sponsors: 'Sponsors', media: 'Media library', discipline: 'Discipline', movement: 'Trades, waivers & lists',
  awards: 'Awards & records', games: 'Games & scoring', schedule: 'Schedule builder', officials: 'Officials',
  seasons: 'Seasons & divisions', teams: 'Teams', players: 'Players & rosters', venues: 'Venues', playoffs: 'Playoffs',
  video: 'Cameras & video', store: 'Passes & packages', reports: 'Reports', lineups: 'Lineups', registration: 'Registration',
  pages: 'Pages & menu', photos: 'Photos', 'fan voting': 'Fan voting', voting: 'Fan voting', 'social media': 'Social media', social: 'Social media', 'player stats': 'Player stats', 'shot locations': 'Player stats',
  'penalty lengths': 'Penalties', infractions: 'Penalties', 'connected penalties': 'Penalties', 'penalty rules': 'Penalties',
};

/** Where a save was made, from audit_log.via ("office: news/15", "console", "invitation"). */
export function whereFrom(via: string | null | undefined): string {
  const v = String(via || '').trim();
  if (!v) return '';
  const office = /^office:\s*([a-z][a-z -]*?)\s*(?:\/|$)/i.exec(v) || /^office:\s*([a-z-]+)/i.exec(v);
  if (office) {
    const where = office[1].toLowerCase();
    return SECTIONS[where] || SECTIONS[where.split(/[ -]/)[0]] || humanize(office[1]);
  }
  if (/^my officiating/i.test(v)) return 'their officials’ page';
  if (/^(console|scoring)/i.test(v)) return 'the scorekeeping console';
  if (/^invitation/i.test(v)) return 'an invitation';
  if (/^import/i.test(v)) return 'a file import';
  if (/^api/i.test(v)) return 'the API';
  if (/^(platform|admin)/i.test(v)) return 'the platform console';
  return '';
}

// ---- Values in words ----

/** What an id column names. */
const REF: Record<string, string> = {
  team_id: 'teams', home_team_id: 'teams', away_team_id: 'teams', so_winner_team_id: 'teams', other_team_id: 'teams',
  from_team_id: 'teams', to_team_id: 'teams', original_team_id: 'teams', proposed_by_team_id: 'teams',
  high_team_id: 'teams', low_team_id: 'teams', opponent_id: 'teams',
  player_id: 'players', assist1_id: 'players', assist2_id: 'players', served_by_id: 'players',
  star1_id: 'players', star2_id: 'players', star3_id: 'players',
  game_id: 'games', season_id: 'seasons', division_id: 'divisions', venue_id: 'venues', home_venue_id: 'venues',
  penalty_class_id: 'penalty_classes', class_id: 'penalty_classes', award_type_id: 'award_types', staff_id: 'staff',
  add_class_id: 'penalty_classes', type_id: 'penalty_types', add_type_id: 'penalty_types', linked_to_id: 'game_events',
  official_id: 'officials', list_id: 'player_lists', camera_id: 'cameras', series_id: 'playoff_series',
  suspension_id: 'suspensions', package_id: 'packages', price_id: 'package_prices', draft_id: 'drafts',
  trade_id: 'trades', event_id: 'game_events', waiver_id: 'waivers', claim_id: 'waiver_claims', entry_id: 'list_entries',
  pick_id: 'draft_picks',
  user_id: 'users', created_by: 'users', decided_by: 'users', made_by: 'users', placed_by: 'users', ended_by: 'users',
  added_by: 'users', official_by: 'users', uploaded_by: 'users', submitted_by: 'users', applied_by: 'users',
  paid_by: 'users', reviewed_by: 'users', updated_by: 'users', rule_id: 'suspension_rules', form_id: 'registration_forms',
  album_id: 'photo_albums', cover_photo_id: 'photos', ballot_id: 'ballots', connected_by: 'users',
};
export const refTable = (col: string): string | null => REF[col] ?? null;

/** Never shown as a change of their own. */
const HIDE = new Set([
  'id', 'league_id', 'created_at', 'updated_at', 'created_by', 'search_name', 'version', 'starts_at', 'sort_order',
  'stripe_product_id', 'stripe_mode', 'stripe_customer_id', 'stripe_checkout_id', 'stripe_subscription_id',
  'stripe_payment_intent_id', 'stripe_coupon_id', 'stripe_promotion_code_id', 'old_inputs', 'ingest', 'state_at',
  'checked_at', 'signature', 'totp_last_step', 'alert_prefs', 'clock_mode', 'times_redeemed', 'key', 'content_type',
  'size', 'source', 'uploaded_by', 'added_by', 'placed_by', 'made_by', 'kind_label', 'updated_by', 'thumb_key',
  'width', 'height',
]);
/** Hidden columns a table does show: a camera's source is what sends its picture. */
const TABLE_SHOW: Record<string, string[]> = { cameras: ['source'] };
const hiddenCol = (table: string, col: string) => (HIDE.has(col) && !TABLE_SHOW[table]?.includes(col)) || !!TABLE_HIDE[table]?.includes(col);
/** The columns a table's own lines already say. */
const TABLE_HIDE: Record<string, string[]> = {
  news: ['kind', 'game_id'],
  media_files: ['league_id'],
  game_events: ['game_id', 'type', 'league_id', 'linked_to_id'],
  rookie_seasons: ['player_id', 'season_id'],
  suspensions: ['person_type', 'season_id', 'staff_id', 'event_id', 'player_id', 'rule_id'],
  league_members: ['user_id'],
  roster_entries: ['player_id', 'season_id'],
  game_lineups: ['game_id', 'team_id', 'player_id'],
  game_shots: ['game_id', 'team_id', 'period'],
  game_player_stats: ['game_id', 'team_id', 'player_id'],
  awards: ['award_type_id'],
  star_picks: ['period', 'starts_on', 'ends_on', 'slot', 'season_id', 'line', 'auto', 'approved_by', 'approved_at', 'player_id', 'team_id'],
  trades: ['executed'],
  penalty_reviews: ['event_id', 'decided_by', 'decided_at'],
  incident_reports: ['decided_by', 'decided_at'],
  suspension_rules: ['active'],
  official_blackouts: ['official_id'],
  game_officials: ['paid_by'],
  lineup_submissions: ['game_id', 'team_id', 'players', 'submitted_by', 'applied_by'],
  registration_forms: ['questions', 'waivers', 'currency', 'slug'],
  // personal and medical details stay out of the history
  registrations: ['answers', 'waivers', 'email', 'user_id', 'purchase_id', 'reviewed_by', 'reviewed_at', 'birthdate', 'currency', 'form_id', 'first_name', 'last_name', 'position'],
  photos: ['album_id'],
  ballots: ['groups', 'slug'],
  ballot_candidates: ['ballot_id', 'group_id', 'player_id'],
  social_accounts: ['token', 'refresh_token', 'expires_at', 'last_error', 'external_id', 'posts', 'network'],
};

const LABELS: Record<string, string> = {
  name: 'Name', first_name: 'First name', last_name: 'Last name', title: 'Headline', summary: 'Summary', body: 'Text',
  slug: 'Web address', city: 'City', abbr: 'Short name', abbreviation: 'Abbreviation', short_name: 'Short name',
  primary_color: 'Main colour', secondary_color: 'Second colour', logo_key: 'Logo', image_key: 'Picture',
  photo_key: 'Photo', avatar_key: 'Picture', tagline: 'Tagline', about: 'About', website_url: 'Website',
  website: 'Website', contact_email: 'Contact email', email: 'Email', phone: 'Phone', social: 'Social links',
  timezone: 'Time zone', status: 'Status', listed: 'In the league directory', region: 'Region', country: 'Country',
  level: 'Level', url: 'Website', tier: 'Level', active: 'Active', team_id: 'Team', player_id: 'Player',
  game_id: 'Game', season_id: 'Season', division_id: 'Division', date: 'Date', time: 'Time', venue_id: 'Rink',
  home_venue_id: 'Home rink', venue_name: 'Rink', notes: 'Notes', note: 'Note', role: 'Role', number: 'Number',
  position: 'Position', shoots: 'Shoots', birthdate: 'Birth date', hometown: 'Hometown', nationality: 'Nationality',
  height: 'Height', weight: 'Weight (lb)', bio: 'Biography', kind: 'Kind', description: 'Description',
  alt: 'Description', author: 'Byline', featured: 'Pinned to the top', published_at: 'Goes live',
  game_type: 'Type', game_number: 'Game number', home_team_id: 'Home team', away_team_id: 'Visiting team',
  home_score: 'Home score', away_score: 'Visiting score', final_type: 'Ended in', so_winner_team_id: 'Shootout winner',
  attendance: 'Attendance', star1_id: 'First star', star2_id: 'Second star', star3_id: 'Third star',
  series_id: 'Playoff series', auto_cancelled: 'Not needed', stream_url: 'Stream link', camera_id: 'Camera',
  free_video: 'Free to watch', official_at: 'Made official', official_by: 'Made official by', elapsed: 'Time',
  period: 'Period', assist1_id: 'First assist', assist2_id: 'Second assist', strength: 'Strength', pim: 'Penalty minutes',
  penalty_class_id: 'Penalty length', infraction: 'Infraction', served_by_id: 'Served by', letter: 'Captain letter',
  other_team_id: 'Other team', games: 'Games', start_date: 'Starts', end_date: 'Ends', served_adjust: 'Games served elsewhere',
  ended_at: 'Ended', end_note: 'Why it ended', public: 'Shown on the website', person_name: 'Name',
  person_role: 'Role', minutes: 'Minutes', power_play: 'Power play', review: 'Goes to the review list',
  class_id: 'Length', award_type_id: 'Award', winner: 'Given to', auto: 'Decided by', is_current: 'Current season',
  games_per_team: 'Games per team', playoff_format: 'Playoff format', conference: 'Conference', address: 'Address',
  founded: 'Founded', tickets_url: 'Tickets link', tickets_info: 'Tickets', is_primary: 'Main address',
  domain: 'Address', decision: 'Decision', decision_note: 'Decision note', reporter: 'Reported by', official_id: 'Official',
  staff_id: 'Staff member', shots: 'Shots', toi_seconds: 'Time on ice', starter: 'Starter', side: 'Side',
  signed_at: 'Signed', label: 'Label', amount: 'Price', currency: 'Currency', interval: 'Billed every',
  access_days: 'Access (days)', access_until: 'Access until', trial_days: 'Free trial (days)', visibility: 'Shown',
  scope: 'Leagues', features: 'Features', highlight: 'Highlight', code: 'Code', percent_off: 'Discount',
  amount_off: 'Discount', duration: 'Lasts', max_redemptions: 'Uses allowed', expires_at: 'Expires',
  league_note: 'League note', max_size: 'Most players', exclusive: 'A player on one team’s list only',
  team_editable: 'Teams edit it', locked: 'Locked', rounds: 'Rounds', order_type: 'Order', pick_seconds: 'Seconds per pick',
  draft_at: 'Starts', reason: 'Reason', clears_at: 'Clears', placed_at: 'Placed', hidden: 'Hidden', provider: 'Service',
  seed: 'Seed', group_name: 'Group', rank: 'Rank', how: 'How', round: 'Round', round_name: 'Round', best_of: 'Best of',
  high_team_id: 'Higher seed', low_team_id: 'Lower seed', opponent_id: 'Opponent', disabled_at: 'Turned off',
  email_verified_at: 'Email confirmed', platform_role: 'Platform role', password: 'Password',
  totp_enabled_at: 'Two-step sign-in', current_team: 'Current team', overall: 'Overall pick', pick: 'Pick',
  original_team_id: 'Original team', skipped: 'Skipped', effective_date: 'Effective', price_id: 'Price', package_id: 'Package',
  cancel_at_period_end: 'Ends at the end of the period', canceled_at: 'Cancelled', current_period_end: 'Paid until',
  is_import: 'Import player', fee: 'Fee', expenses: 'Expenses', paid_at: 'Paid', starts_on: 'First day', ends_on: 'Last day',
  title_fr: 'French title', body_fr: 'French text', menu: 'In the menu', label_fr: 'French label', taken_on: 'Date',
  cover_photo_id: 'Cover photo', caption: 'Caption', photographer: 'Photographer', submitted_at: 'Sent',
  applied_at: 'Used by the scorekeeper', rule_id: 'Automatic rule',
};
const TABLE_LABELS: Record<string, Record<string, string>> = {
  leagues: { name: 'League name', status: 'Status' },
  teams: { name: 'Team name', active: 'Plays this season' },
  sponsors: { active: 'Shown on the site', team_id: 'Sponsor of' },
  penalty_classes: { name: 'Name', active: 'Used' },
  penalty_types: { name: 'Infraction', active: 'Used' },
  award_types: { active: 'Given' },
  players: { photo_key: 'Photo' },
  incident_reports: { kind: 'Kind of report', body: 'Report' },
  suspensions: { kind: 'Length', games: 'Games', team_id: 'Team', game_id: 'Game' },
  roster_moves: { kind: 'Move' },
  waivers: { status: 'Status' },
  purchases: { amount: 'Amount', label: 'What' },
  suspension_rules: { name: 'Name', penalty_class_id: 'Penalty length', count: 'Penalties that trigger it', kind: 'Length', games: 'Games', step_up: 'More games each time after', review: 'The office confirms first' },
  lineup_submissions: { note: 'Note for the scorekeeper' },
  registration_forms: { title: 'Title', intro: 'Introduction', capacity: 'Spots', opens_at: 'Opens', closes_at: 'Closes', auto_approve: 'Approves sign-ups by itself', season_id: 'Season', team_id: 'Team' },
  registrations: { team_id: 'Placed on', player_id: 'Player', paid_at: 'Paid', note: 'Office note', amount: 'Fee' },
  site_pages: { title: 'Title', status: 'Status', team_id: 'Site' },
  site_links: { label: 'Label', team_id: 'Site' },
  photo_albums: { title: 'Title', status: 'Status', team_id: 'Team', game_id: 'Game', published_at: 'Published' },
  ballots: { title: 'Title', intro: 'Introduction', listed: 'Only listed players', daily: 'Fans vote once a day', results: 'Results shown', opens_at: 'Opens', closes_at: 'Closes', status: 'Status', season_id: 'Season' },
  staff: { photo_key: 'Photo', bio: 'Bio' },
  cameras: { source: 'What sends the picture' },
};
const label = (table: string, col: string) => TABLE_LABELS[table]?.[col] || LABELS[col] || humanize(col);

const WORDS: Record<string, Record<string, string>> = {
  'games.status': { scheduled: 'scheduled', live: 'being played', final: 'final', postponed: 'postponed', cancelled: 'cancelled' },
  'news.status': { draft: 'a draft', published: 'published' },
  'suspensions.status': { active: 'in effect', lifted: 'lifted', rescinded: 'rescinded', pending: 'waiting for the office' },
  'suspension_rules.kind': { games: 'a number of games', indefinite: 'indefinite' },
  'registrations.status': { pending_payment: 'not paid', submitted: 'to review', approved: 'approved', waitlist: 'on the waiting list', rejected: 'declined', cancelled: 'cancelled' },
  'registration_forms.status': { draft: 'a draft', open: 'open', closed: 'closed' },
  'registration_forms.kind': { season: 'season registration', tryout: 'tryout', camp: 'camp', other: 'registration' },
  'site_pages.status': { draft: 'a draft', published: 'published' },
  'photo_albums.status': { draft: 'a draft', published: 'published' },
  'ballots.status': { draft: 'a draft', open: 'open', closed: 'closed' },
  'ballots.results': { live: 'while voting is open', after: 'once voting closes', office: 'only to the office' },
  'cameras.source': { spiideo: 'a Spiideo camera', encoder: 'streaming software or a hardware encoder', phone: 'a phone', other: 'something else' },
  'suspensions.kind': { games: 'a number of games', date: 'until a date', indefinite: 'indefinite' },
  'suspensions.person_type': { player: 'player', staff: 'team staff', other: 'someone else' },
  'roster_entries.status': Object.fromEntries(Object.entries(ROSTER_STATUS_LABEL).map(([k, v]) => [k, v.toLowerCase()])),
  'roster_moves.kind': { added: 'added', ap: 'affiliate call-up', released: 'released', moved: 'moved' },
  'incident_reports.status': { open: 'open', closed: 'closed' },
  'trades.status': { pending: 'waiting for the other team', league: 'waiting for the league', approved: 'approved', rejected: 'rejected', cancelled: 'cancelled' },
  'waivers.status': { on: 'on waivers', decide: 'claims to decide', claimed: 'claimed', cleared: 'cleared', cancelled: 'taken off' },
  'waiver_claims.status': { pending: 'waiting', approved: 'approved', rejected: 'rejected', withdrawn: 'withdrawn', closed: 'closed' },
  'drafts.status': { setup: 'being set up', live: 'under way', paused: 'paused', complete: 'complete' },
  'player_lists.kind': { protected: 'protected list', affiliate: 'affiliate list', custom: 'list' },
  'packages.status': { draft: 'being set up', active: 'on sale', archived: 'not sold any more' },
  'leagues.status': { active: 'open', archived: 'archived', draft: 'being set up' },
  final_type: { REG: 'regulation', OT: 'overtime', SO: 'a shootout' },
  strength: { EV: 'even strength', PP: 'power play', SH: 'short-handed', EN: 'empty net', PS: 'penalty shot' },
  game_type: { regular: 'regular season', playoff: 'playoffs', exhibition: 'exhibition' },
  role: { admin: 'League admin', editor: 'Editor', scorekeeper: 'Scorekeeper', team: 'Team manager', referee: 'referee', linesman: 'linesman' },
  letter: { C: 'captain (C)', A: 'alternate (A)' },
  shoots: { L: 'left', R: 'right' },
  side: { home: 'home team', away: 'visiting team', referee: 'referee' },
  winner: { player: 'a player', team: 'a team', person: 'a person' },
  order_type: { straight: 'the same order each round', snake: 'snake order' },
  visibility: { public: 'on the packages page', unlisted: 'only by its link' },
  scope: { selected: 'the chosen leagues', all: 'every league' },
};

/** An empty value in words, where "none" would read oddly. */
const EMPTY_WORDS: Record<string, string> = { 'cameras.source': 'not said' };

const LONG_TEXT = new Set(['about', 'body', 'bio', 'description', 'tickets_info', 'notes', 'note', 'decision_note', 'end_note', 'league_note', 'summary', 'reason', 'intro', 'body_fr']);
const MONEY = new Set(['amount', 'amount_off', 'fee', 'expenses']);
const COLOR = /_colou?r$/;
const CUT = 2000;

const str = (v: unknown) => (v == null ? '' : String(v));
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const empty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const short = (v: string, n = 90) => (v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v);
const cut = (v: unknown) => (empty(v) ? null : str(v).length > CUT ? `${str(v).slice(0, CUT)}…` : str(v));
export function humanize(c: string): string {
  return c.replace(/_id$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase().replace(/^./, x => x.toUpperCase());
}
export function listOf(a: string[]): string {
  return a.length < 3 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Names ----

const full = (r: Data | null) => (r ? `${str(r.first_name)} ${str(r.last_name)}`.trim() : '');
export function teamText(N: Names, id: unknown): string {
  const t = N.get('teams', id);
  return t ? `${str(t.city)} ${str(t.name)}`.trim() : 'a team since deleted';
}
export function abbrText(N: Names, id: unknown): string {
  const t = N.get('teams', id);
  return t ? str(t.abbr) || str(t.name) : 'a deleted team';
}
export function playerText(N: Names, id: unknown): string {
  return full(N.get('players', id)) || 'a player since deleted';
}
const matchup = (N: Names, g: Data) => `${abbrText(N, g.away_team_id)} at ${abbrText(N, g.home_team_id)}`;
/** "TOR at MTL, Sat, Dec 5": the game now, or `row`, what the history kept of it (a deleted game). */
export function gameText(N: Names, id: unknown, row?: Data | null): string {
  const g = (row && row.home_team_id != null ? row : null) || N.get('games', id);
  if (!g || g.home_team_id == null) return 'a game since deleted';
  return `${matchup(N, g)}, ${formatDay(str(g.date))}`;
}
function userText(N: Names, id: unknown): string {
  return str(N.get('users', id)?.name) || 'someone';
}
/** A row's name, for a value that points at it. */
function nameOf(N: Names, table: string, id: unknown): string {
  switch (table) {
    case 'teams': return teamText(N, id);
    case 'players': return playerText(N, id);
    case 'games': return gameText(N, id);
    case 'users': return userText(N, id);
    case 'game_events': { const e = N.get('game_events', id); return e ? eventText(N, e) : 'a game event since deleted'; }
    case 'officials': case 'list_entries': return full(N.get(table, id)) || 'one since deleted';
    case 'playoff_series': { const s = N.get(table, id); return s ? str(s.round_name) || `Round ${str(s.round)}` : 'a series since deleted'; }
    case 'suspensions': { const s = N.get(table, id); return s ? `${str(s.person_name)}’s suspension` : 'a suspension since deleted'; }
    case 'package_prices': return str(N.get(table, id)?.label) || 'a price since deleted';
    case 'waivers': return full(N.get(table, id)) || 'a waiver since ended';
    case 'registration_forms': case 'photo_albums': case 'ballots': return str(N.get(table, id)?.title) || 'one since deleted';
    case 'photos': { const p = N.get(table, id); return p ? (p.caption ? `the photo “${short(str(p.caption), 60)}”` : 'a photo') : 'a photo since deleted'; }
    default: return str(N.get(table, id)?.name) || 'one since deleted';
  }
}

/** One value as words: "Jordan Smith", "Sat, Dec 5, 2026", "power play", "yes". */
export function valueText(table: string, col: string, v: unknown, N: Names, row?: Data | null): string {
  if (empty(v)) return EMPTY_WORDS[`${table}.${col}`] ?? 'none';
  const ref = REF[col];
  if (ref) return nameOf(N, ref, v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  const words = WORDS[`${table}.${col}`] || WORDS[col];
  if (words && words[str(v)]) return words[str(v)];
  if (/_key$/.test(col)) return 'a picture';
  if (col === 'elapsed' || col === 'toi_seconds' || col === 'duration_sec') return mmss(Number(v));
  if (col === 'period') return periodLabel(Number(v), N.periods);
  if (col === 'position') return posName(str(v));
  if (MONEY.has(col)) return formatMoney(Number(v), str(row?.currency) || 'cad');
  if (col === 'percent_off') return `${str(v)}%`;
  if (/(^|_)date$|^birthdate$|^access_until$/.test(col)) return formatDay(str(v), 'medium');
  if (col === 'time' || col === 'defaultGameTime') return formatTime(str(v));
  if (/_at$|_end$/.test(col)) {
    const d = new Date(str(v));
    return Number.isNaN(d.getTime()) ? str(v) : formatStamp(d, N.tz);
  }
  if (Array.isArray(v)) return short(v.map(str).join(', '));
  if (typeof v === 'object') return 'changed';
  return short(str(v));
}

// The league's rules (leagues.settings) keep only what differs from the defaults: compared with
// the defaults filled in, a change reads "Points for a win: 2 → 3".
const SETTING_LABELS: Record<string, string> = {
  'points.win': 'Points for a win', 'points.otl': 'Points for an overtime loss', 'points.sol': 'Points for a shootout loss',
  'points.tie': 'Points for a tie', 'periods.count': 'Periods', 'periods.minutes': 'Period length (minutes)',
  'periods.otMinutes': 'Overtime length (minutes)', 'periods.playoffOtMinutes': 'Playoff overtime length (minutes)',
  'periods.shootout': 'Shootout after overtime', tiebreakers: 'Standings order', 'clinch.show': 'Clinched and eliminated marks',
  'video.access': 'Who can watch video', 'video.gamePass.enabled': 'Single-game passes',
  'video.gamePass.amount': 'Single-game pass price', 'video.gamePass.currency': 'Single-game pass currency',
  apGameLimit: 'Affiliate player game limit', reviewMinutes: 'Penalty minutes that need a review',
  'recaps.mode': 'Game recaps', 'recaps.writer': 'Recaps written by', defaultGameTime: 'Usual puck drop',
  'roster.maxPlayers': 'Most players on a roster', 'roster.maxGoalies': 'Most goalies on a roster',
  'roster.maxOverage': 'Most overage players', 'roster.overageAge': 'Overage from age', 'roster.maxImports': 'Most import players',
  'roster.maxDressedSkaters': 'Most skaters dressed', 'roster.maxDressedGoalies': 'Most goalies dressed',
  'roster.enforce': 'Over a roster limit', 'lineups.teams': 'Teams send their lineups before games',
  'lineups.lockMinutes': 'Lineups lock (minutes before the start)', shotMap: 'Shot locations',
  'officiating.currency': 'Officials’ pay currency', 'languages.default': 'Website language',
  'languages.switcher': 'Visitors can switch between English and French', 'fanVote.game': 'Fans vote for the player of the game',
  'fanVote.hours': 'Fan voting stays open (hours after the game)',
};
const SETTING_WORDS: Record<string, Record<string, string>> = {
  'video.access': { free: 'everyone', account: 'anyone signed in', package: 'pass and package holders' },
  'recaps.mode': { draft: 'written as drafts', publish: 'published right away', off: 'not written' },
  'recaps.writer': { template: 'the built-in writer', claude: 'Claude' },
  'roster.enforce': { warn: 'warn', block: 'don’t allow it' },
  'languages.default': { en: 'English', fr: 'French' },
};

function flatten(o: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o as Data)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (prefix) out[prefix] = o;
  return out;
}

function settingText(path: string, v: unknown, settings: Data | null): string {
  if (empty(v)) return path === 'apGameLimit' ? 'no limit' : 'none';
  if (path === 'tiebreakers' && Array.isArray(v)) return v.map(k => TIEBREAKER_BY_KEY.get(String(k))?.label || String(k)).join(', ');
  if (SETTING_WORDS[path]?.[str(v)]) return SETTING_WORDS[path][str(v)];
  if (path === 'video.gamePass.amount') return formatMoney(Number(v), str(flatten(settings)['video.gamePass.currency']) || 'cad');
  if (path.startsWith('officiating.fees.')) return formatMoney(Number(v), str(flatten(settings)['officiating.currency']) || 'cad');
  if (path === 'defaultGameTime') return formatTime(str(v));
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (Array.isArray(v)) return short(v.map(str).join(', '));
  return short(str(v));
}

export function settingsDetails(oldS: unknown, newS: unknown): Detail[] {
  const defaults = flatten(DEFAULT_SETTINGS);
  const o = flatten(oldS || {}), n = flatten(newS || {});
  const out: Detail[] = [];
  for (const path of [...new Set([...Object.keys(defaults), ...Object.keys(o), ...Object.keys(n)])]) {
    const from = path in o ? o[path] : defaults[path];
    const to = path in n ? n[path] : defaults[path];
    if (same(from, to)) continue;
    const fee = /^officiating\.fees\.([^.]+)\.([^.]+)$/.exec(path);
    const name = SETTING_LABELS[path]
      || (fee ? `${humanize(fee[1])} fee, ${WORDS.game_type[fee[2]] || fee[2]}` : '')
      || (path.startsWith('waivers.') ? `Waivers: ${humanize(path.slice(8)).toLowerCase()}` : humanize(path.replace(/\./g, ' ')));
    out.push({ label: name, from: settingText(path, from, oldS as Data), to: settingText(path, to, newS as Data) });
  }
  return out;
}

const SOCIAL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', x: 'X', youtube: 'YouTube', tiktok: 'TikTok' };
const POST_KINDS: Record<string, string> = { finals: 'final scores', recaps: 'recaps', news: 'news', stars: 'players of the week' };

/** "Label: from → to" for one column (a JSON column can give several). */
function detailsOf(table: string, col: string, from: unknown, to: unknown, op: Op, N: Names, row: Data): Detail[] {
  if (col === 'settings' && table === 'leagues') return settingsDetails(from, to);
  if (col === 'social') {
    const o = (from || {}) as Data, n = (to || {}) as Data;
    return [...new Set([...Object.keys(o), ...Object.keys(n)])].filter(k => !same(o[k], n[k])).map(k => ({
      label: SOCIAL[k] || humanize(k), ...(op === 'insert' ? {} : { from: empty(o[k]) ? 'none' : str(o[k]) }), to: empty(n[k]) ? 'none' : str(n[k]),
    }));
  }
  const name = label(table, col);
  if (op === 'insert') {
    if (empty(to) || to === false || (to === true && ['active', 'public', 'listed'].includes(col))) return [];
    if (table === 'users' && col === 'password') return [];
  }
  if (/_key$/.test(col)) {
    const t = empty(to) ? 'none' : empty(from) ? 'a picture' : 'a new picture';
    return [{ label: name, ...(op === 'insert' ? {} : { from: empty(from) ? 'none' : 'a picture' }), to: t }];
  }
  if (col === 'password') return [{ label: name, to: 'changed' }];
  if (LONG_TEXT.has(col) && (str(from).length > 100 || str(to).length > 100 || /\n/.test(str(from) + str(to)))) {
    const size = (v: unknown) => plural(str(v).length, 'character');
    const t = empty(to) ? 'none' : !empty(from) && str(from).length === str(to).length ? `edited (${size(to)})` : size(to);
    return [{ label: name, ...(op === 'insert' ? {} : { from: empty(from) ? 'none' : size(from) }), to: t, long: { from: cut(from), to: cut(to) } }];
  }
  if (typeof (to ?? from) === 'object' && !Array.isArray(to ?? from) && (to ?? from) !== null) return [{ label: name, to: 'changed' }];
  const d: Detail = {
    label: name,
    ...(op === 'insert' ? {} : { from: valueText(table, col, from, N, row) }),
    to: valueText(table, col, to, N, row),
  };
  if (COLOR.test(col)) d.swatch = { from: empty(from) ? null : str(from), to: empty(to) ? null : str(to) };
  return [d];
}

/** Columns not worth a line when a new row starts them at zero. */
const QUIET_ZERO = new Set(['served_adjust', 'sort_order']);

/** The columns a change set (insert) or changed (update), in words. */
export function details(c: Change, N: Names, leave: string[] = []): Detail[] {
  if (c.op === 'delete') return [];
  const o = c.old || {}, n = c.new || {};
  const row = { ...o, ...n };
  const out: Detail[] = [];
  for (const col of Object.keys(n)) {
    if (leave.includes(col) || hiddenCol(c.table, col)) continue;
    if (c.op === 'update' && same(o[col], n[col])) continue;
    if (c.op === 'insert' && QUIET_ZERO.has(col) && Number(n[col]) === 0) continue;
    out.push(...detailsOf(c.table, col, o[col], n[col], c.op, N, row));
  }
  return out;
}

// ---- One line per changed row ----

const VERB: Record<Op, string> = { insert: 'Added', update: 'Changed', delete: 'Deleted' };
const score = (g: Data) => `${str(g.away_score ?? 0)}–${str(g.home_score ?? 0)}`;

/** "a goal by Jordan Smith from Alex Roy (TOR, 2nd 5:32, power play)" */
export function eventText(N: Names, e: Data): string {
  const when = e.period != null ? `${periodLabel(Number(e.period), N.periods)} ${mmss(Number(e.elapsed) || 0)}` : '';
  const team = e.team_id != null ? abbrText(N, e.team_id) : '';
  const where = [team, when].filter(Boolean).join(', ');
  if (e.type === 'goal') {
    const helpers = [e.assist1_id, e.assist2_id].filter(x => x != null).map(x => playerText(N, x));
    const extra = e.strength && e.strength !== 'EV' ? `, ${WORDS.strength[str(e.strength)] || str(e.strength)}` : '';
    return `a goal ${e.player_id != null ? `by ${playerText(N, e.player_id)}` : '(no scorer)'}${helpers.length ? ` from ${listOf(helpers)}` : ''} (${where}${extra})`;
  }
  if (e.type === 'penalty') {
    const what = [str(e.infraction), e.pim ? `${str(e.pim)} min` : ''].filter(Boolean).join(', ');
    return `a penalty ${e.player_id != null ? `to ${playerText(N, e.player_id)}` : '(bench penalty)'} (${where}${what ? `: ${what}` : ''})`;
  }
  if (e.type === 'goalie') return `a goalie change: ${e.player_id != null ? `${playerText(N, e.player_id)} in goal for ${team}` : `${team} pulled their goalie`}${when ? ` (${when})` : ''}`;
  return `a game event (${where})`;
}
const periodWords = (p: number, regulation: number) => (p <= regulation ? `the ${periodLabel(p, regulation)} period` : p === regulation + 1 ? 'overtime' : `overtime ${p - regulation}`);
function suspensionLength(w: Data): string {
  if (w.kind === 'date') return `until ${formatDay(str(w.end_date), 'medium')}`;
  if (w.kind === 'indefinite') return 'indefinitely';
  return `for ${plural(Number(w.games) || 0, 'game')}`;
}

interface Built extends Line {
  /** to put lines of one save together */
  group?: string;
  names?: string[];
  playerId?: number | null;
  teamId?: number | null;
  tradeId?: number | null;
  eventId?: number | null;
  sortOnly?: boolean;
}

const NOUNS: Record<string, [string, string]> = {
  teams: ['team', 'teams'], seasons: ['season', 'seasons'], divisions: ['division', 'divisions'], venues: ['rink', 'rinks'],
  sponsors: ['sponsor', 'sponsors'], penalty_classes: ['penalty length', 'penalty lengths'], penalty_types: ['infraction', 'infractions'],
  award_types: ['award', 'awards'], officials: ['official', 'officials'], player_lists: ['list', 'lists'], drafts: ['draft', 'drafts'],
  cameras: ['camera', 'cameras'], packages: ['package', 'packages'], package_prices: ['price', 'prices'],
  promo_codes: ['promo code', 'promo codes'], playoff_series: ['playoff series', 'playoff series'], staff: ['staff member', 'staff'],
  news: ['story', 'stories'], media_files: ['image', 'images'], home_dates: ['home date', 'home dates'],
  league_domains: ['web address', 'web addresses'], players: ['player', 'players'],
  suspension_rules: ['automatic suspension rule', 'automatic suspension rules'], site_pages: ['page', 'pages'],
  site_links: ['menu link', 'menu links'], photo_albums: ['photo album', 'photo albums'], photos: ['photo', 'photos'],
  ballots: ['ballot', 'ballots'], ballot_candidates: ['listed player', 'listed players'],
  registration_forms: ['registration form', 'registration forms'],
};
function subjectName(table: string, w: Data, N: Names): string {
  switch (table) {
    case 'teams': return `${str(w.city)} ${str(w.name)}`.trim();
    case 'players': case 'officials': return full(w);
    case 'news': return `“${short(str(w.title), 80)}”`;
    case 'package_prices': return str(w.label);
    case 'promo_codes': return str(w.code);
    case 'playoff_series': return str(w.round_name) || `Round ${str(w.round)}`;
    case 'home_dates': return `of ${abbrText(N, w.team_id)} on ${formatDay(str(w.date))}`;
    case 'league_domains': return str(w.domain);
    case 'staff': return `${str(w.name)}${w.role ? ` (${str(w.role)})` : ''}${w.team_id != null ? `, ${abbrText(N, w.team_id)}` : ''}`;
    case 'penalty_classes': return `${str(w.name)}${w.minutes != null ? ` (${str(w.minutes)} min)` : ''}`;
    default: return str(w.name);
  }
}

function lineFor(c: Change, N: Names): Built | null {
  const o = c.old || {}, n = c.new || {};
  const numericRow = c.rowId != null && /^\d+$/.test(c.rowId);
  const cur = numericRow ? N.get(c.table, c.rowId) : null;
  // the row as it was before this change (for a change: what it was about), or as it was added
  const was: Data = { ...(cur || {}), ...(c.op === 'insert' ? n : {}), ...o };
  for (const [k, v] of [['game_id', c.gameId], ['player_id', c.playerId], ['team_id', c.teamId], ['season_id', c.seasonId]] as const) {
    if (was[k] == null && v != null && c.table !== 'games' && c.table !== 'players' && c.table !== 'teams' && c.table !== 'seasons') was[k] = v;
  }
  const changed = (k: string) => c.op === 'update' && k in n && !same(o[k], n[k]);
  const keys = c.op === 'update' ? Object.keys(n).filter(k => !same(o[k], n[k]) && !(HIDE.has(k) && !TABLE_SHOW[c.table]?.includes(k))) : [];
  const only = (...ks: string[]) => keys.length > 0 && keys.every(k => ks.includes(k));
  const verb = VERB[c.op];
  const b = N.base;
  const L: Built = { text: '', details: [], href: null, table: c.table, op: c.op, gameId: c.gameId };
  const gameHref = (id: unknown) => (id != null ? `${b}/history?game=${str(id)}` : null);

  // sort order alone (moved earlier or later in a list): one line for the whole list, below
  if (c.op === 'update' && Object.keys(n).length && Object.keys(n).every(k => k === 'sort_order')) {
    L.sortOnly = true;
    L.group = `sort:${c.table}`;
    return L;
  }

  switch (c.table) {
    case 'games': {
      const g = gameText(N, c.rowId, c.op === 'insert' ? n : was);
      L.href = gameHref(c.rowId);
      L.gameId = Number(c.rowId);
      if (c.op === 'insert') {
        L.text = `Added the game ${g}`;
        L.details = details(c, N, ['season_id', 'home_team_id', 'away_team_id', 'date', 'status', 'home_score', 'away_score', 'period', 'intermission', 'clock_remaining_ms', 'clock_running', 'clock_started_at']);
        break;
      }
      if (c.op === 'delete') { L.text = `Deleted the game ${g}`; break; }
      const leave = ['status', 'home_score', 'away_score', 'final_type'];
      const now = { ...was, ...n };
      const ending = now.final_type && now.final_type !== 'REG' ? ` in ${WORDS.final_type[str(now.final_type)] || str(now.final_type)}` : '';
      if (changed('status') && n.status === 'final') L.text = `Made ${g} final: ${score(now)}${ending}`;
      else if (changed('status') && o.status === 'final') L.text = `Reopened ${g} (it is ${valueText('games', 'status', n.status, N)} again)`;
      else if (changed('status') && n.status === 'live') L.text = `Started ${g}`;
      else if (changed('status') && n.status === 'scheduled') L.text = `Put ${g} back on the schedule`;
      else if (changed('status')) L.text = `Marked ${g} ${valueText('games', 'status', n.status, N)}`;
      else if (changed('date') || changed('time')) {
        const od = str(o.date ?? was.date), nd = str(n.date ?? was.date), ot = (o.time ?? was.time) as string | null, nt = (n.time ?? was.time) as string | null;
        L.text = od === nd
          ? `Moved ${matchup(N, was)} on ${formatDay(nd, 'medium')} from ${formatTime(ot)} to ${formatTime(nt)}`
          : `Moved ${matchup(N, was)} from ${formatDay(od, 'medium')}, ${formatTime(ot)} to ${formatDay(nd, 'medium')}, ${formatTime(nt)}`;
        leave.push('date', 'time');
      } else if (changed('official_at')) {
        L.text = n.official_at ? `Made the result of ${g} official` : `The result of ${g} stopped being official (it changed)`;
        leave.push('official_at', 'official_by');
      } else if (changed('home_score') || changed('away_score')) L.text = `Changed the score of ${g}`;
      else if (changed('final_type')) { L.text = `Changed how ${g} ended`; leave.pop(); }
      else L.text = `Changed ${g}`;
      const finishing = changed('status') && (n.status === 'final' || o.status === 'final');
      if ((changed('home_score') || changed('away_score')) && (!finishing || o.status === 'final')) {
        L.details.push({ label: 'Score', from: score({ ...was, ...o }), to: score(now) });
      }
      L.details.push(...details(c, N, leave));
      break;
    }
    case 'game_events': {
      const g = gameText(N, was.game_id);
      L.href = gameHref(was.game_id);
      L.gameId = was.game_id == null ? null : Number(was.game_id);
      L.eventId = Number(c.rowId);
      L.text = `${verb} ${eventText(N, c.op === 'update' ? { ...was, ...n } : was)} in ${g}`;
      if (c.op === 'update') {
        L.text = `Changed ${eventText(N, was)} in ${g}`;
        L.details = details(c, N, ['period', 'elapsed']);
        if (changed('period') || changed('elapsed')) {
          const t = (x: Data) => `${periodLabel(Number(x.period), N.periods)} ${mmss(Number(x.elapsed) || 0)}`;
          L.details.push({ label: 'Time', from: t(was), to: t({ ...was, ...n }) });
        }
      }
      break;
    }
    case 'goal_on_ice': {
      const ev = N.get('game_events', was.event_id);
      L.eventId = Number(was.event_id);
      L.gameId = ev?.game_id == null ? null : Number(ev.game_id);
      L.href = gameHref(L.gameId);
      L.group = `ice:${str(was.event_id)}`;
      L.names = [playerText(N, was.player_id)];
      L.text = ev ? `Changed who was on the ice for ${eventText(N, ev)} in ${gameText(N, ev.game_id)}` : 'Changed who was on the ice for a goal since deleted';
      break;
    }
    case 'game_shots': {
      const g = gameText(N, c.gameId);
      const what = `${abbrText(N, was.team_id)}’s shots in ${periodWords(Number(was.period), N.periods)} of ${g}`;
      L.href = gameHref(c.gameId);
      L.text = c.op === 'update' ? `Changed ${what}: ${str(o.shots)} → ${str(n.shots)}` : c.op === 'insert' ? `Entered ${what}: ${str(n.shots)}` : `Cleared ${what}`;
      break;
    }
    case 'game_lineups': {
      L.href = gameHref(c.gameId);
      L.group = `lineup:${str(c.gameId)}:${str(was.team_id)}:${c.op}`;
      L.names = [playerText(N, was.player_id)];
      const whose = `${abbrText(N, was.team_id)}’s lineup for ${gameText(N, c.gameId)}`;
      L.text = c.op === 'update' ? `Changed ${playerText(N, was.player_id)} in ${whose}` : whose;
      if (c.op === 'update') L.details = details(c, N);
      break;
    }
    case 'game_player_stats': {
      L.href = gameHref(c.gameId);
      L.text = `${c.op === 'delete' ? 'Cleared' : 'Changed'} ${playerText(N, was.player_id)}’s shots and ice time in ${gameText(N, c.gameId)}`;
      L.details = details(c, N);
      break;
    }
    case 'game_officials': {
      // an update keeps only what changed: the official is named by the row id ("game:official")
      const officialId = was.official_id ?? /^\d+:(\d+)$/.exec(str(c.rowId))?.[1];
      const who = full(N.get('officials', officialId)) || 'an official since deleted';
      const g = gameText(N, c.gameId);
      L.href = gameHref(c.gameId);
      if (c.op === 'update' && changed('paid_at')) {
        L.text = n.paid_at ? `Marked ${who} paid for ${g}` : `Took back ${who}’s payment for ${g}`;
        L.details = details(c, N, ['official_id', 'paid_at']);
      } else if (c.op === 'update' && only('fee', 'expenses')) {
        L.text = `Changed what ${g} pays ${who}`;
        L.details = details(c, N, ['official_id']);
      } else {
        L.text = c.op === 'insert' ? `Put ${who} on the crew for ${g}${was.role ? ` (${str(was.role)})` : ''}` : c.op === 'delete' ? `Took ${who} off the crew for ${g}` : `Changed ${who}’s place on the crew for ${g}`;
        if (c.op === 'update') L.details = details(c, N, ['official_id']);
      }
      break;
    }
    case 'game_signoffs': {
      const g = gameText(N, c.gameId);
      const side = WORDS.side[str(was.side)] || str(was.side);
      L.href = gameHref(c.gameId);
      L.text = c.op === 'delete' ? `Removed the ${side}’s signature from the game sheet of ${g}` : `${str(was.name) || 'Someone'} signed the game sheet of ${g} for the ${side}`;
      break;
    }
    case 'roster_entries': {
      const p = playerText(N, was.player_id), t = teamText(N, was.team_id);
      L.playerId = was.player_id == null ? null : Number(was.player_id);
      L.teamId = was.team_id == null ? null : Number(was.team_id);
      L.href = L.playerId ? `${b}/history?player=${L.playerId}` : null;
      if (c.op === 'insert') { L.text = `Added ${p} to the ${t} roster${was.number ? ` (#${str(was.number)})` : ''}`; L.details = details(c, N, ['team_id', 'number', 'status']); if (n.status && n.status !== 'active') L.details.push({ label: 'Status', to: valueText('roster_entries', 'status', n.status, N) }); }
      else if (c.op === 'delete') L.text = `Took ${p} off the ${t} roster`;
      else if (only('status')) L.text = `Marked ${p} ${valueText('roster_entries', 'status', n.status, N)} on the ${t} roster`;
      else { L.text = `Changed ${p} on the ${t} roster`; L.details = details(c, N); }
      break;
    }
    case 'rookie_seasons': {
      const p = playerText(N, was.player_id);
      const season = str(N.get('seasons', was.season_id)?.name) || 'a season since deleted';
      L.playerId = was.player_id == null ? null : Number(was.player_id);
      L.href = L.playerId ? `${b}/history?player=${L.playerId}` : null;
      L.text = c.op === 'delete' ? `${p} is no longer a rookie in ${season}` : `Marked ${p} as a rookie in ${season}`;
      break;
    }
    case 'penalty_links': {
      const w = linkWords(
        { typeId: num(was.type_id), classId: num(was.class_id), addClassId: num(was.add_class_id) ?? 0, addTypeId: num(was.add_type_id) },
        id => { const r = N.get('penalty_classes', id); return r ? { name: str(r.name), minutes: Number(r.minutes) } : null; },
        id => { const r = N.get('penalty_types', id); return r ? { name: str(r.name) } : null; },
      );
      L.href = `${b}/rules/penalties#links`;
      L.text = c.op === 'delete' ? `Stopped adding ${w.gives} with ${w.when}` : `Connected penalties: ${w.when} also gives ${w.gives}`;
      break;
    }
    case 'roster_moves': {
      const p = playerText(N, was.player_id), t = abbrText(N, was.team_id);
      L.playerId = was.player_id == null ? null : Number(was.player_id);
      L.href = L.playerId ? `${b}/history?player=${L.playerId}` : null;
      const move = was.kind === 'ap' ? `${p} called up by ${t} as an affiliate player`
        : was.kind === 'released' ? `${p} released by ${t}`
        : was.kind === 'moved' ? `${p} moved to ${t}${was.other_team_id != null ? ` from ${abbrText(N, was.other_team_id)}` : ''}`
        : `${p} added by ${t}`;
      L.text = c.op === 'insert' ? `Recorded a roster move: ${move} (${formatDay(str(was.date))})` : c.op === 'delete' ? `Deleted the roster move: ${move}` : `Changed the roster move: ${move}`;
      if (c.op === 'update') L.details = details(c, N);
      break;
    }
    case 'players': {
      const p = c.op === 'update' ? full(was) || playerText(N, c.rowId) : full(was);
      L.href = cur ? `${b}/history?player=${c.rowId}` : null;
      if (c.op === 'update' && only('is_import')) { L.text = n.is_import ? `Marked ${p} as an import player` : `${p} is no longer an import player`; break; }
      L.text = c.op === 'insert' ? `Added the player ${p}` : c.op === 'delete' ? `Deleted the player ${p}` : `Changed ${p}’s profile`;
      L.details = details(c, N, c.op === 'insert' ? ['first_name', 'last_name'] : []);
      break;
    }
    case 'suspensions': {
      const who = str(was.person_name) || (was.player_id != null ? playerText(N, was.player_id) : 'someone');
      const team = was.team_id != null ? ` (${abbrText(N, was.team_id)})` : '';
      L.href = cur ? `${b}/discipline/suspensions/${c.rowId}` : null;
      if (c.op === 'insert' && was.rule_id != null) {
        L.text = `A rule suspended ${who}${team} ${suspensionLength(was)} (“${nameOf(N, 'suspension_rules', was.rule_id)}”)${was.status === 'pending' ? ', waiting for the office' : ''}`;
        L.details = details(c, N).filter(d => ['Starts', 'Game'].includes(d.label));
      } else if (c.op === 'insert') {
        L.text = `Suspended ${who}${team} ${suspensionLength(was)}${was.infraction ? `: ${str(was.infraction)}` : ''}`;
        L.details = details(c, N).filter(d => ['Starts', 'Game', 'Shown on the website', 'Games served elsewhere'].includes(d.label));
      } else if (c.op === 'delete') L.text = `Deleted ${who}’s suspension (${suspensionLength(was)}${was.infraction ? `, ${str(was.infraction)}` : ''})`;
      else if (changed('status') && o.status === 'pending' && n.status === 'active') { L.text = `Confirmed ${who}’s automatic suspension${team}`; L.details = details(c, N, ['status', 'public']); }
      else if (changed('status') && o.status === 'pending' && n.status === 'rescinded') { L.text = `Dismissed ${who}’s automatic suspension${team}`; L.details = details(c, N, ['status', 'ended_at', 'public']); }
      else if (changed('status') && (n.status === 'lifted' || n.status === 'rescinded')) { L.text = `${n.status === 'lifted' ? 'Lifted' : 'Rescinded'} ${who}’s suspension`; L.details = details(c, N, ['status', 'ended_at']); }
      else if (changed('status') && n.status === 'active') { L.text = `Put ${who}’s suspension back in effect`; L.details = details(c, N, ['status', 'ended_at', 'end_note']); }
      else { L.text = `Changed ${who}’s suspension`; L.details = details(c, N); }
      break;
    }
    case 'penalty_reviews': {
      const ev = N.get('game_events', c.rowId ?? was.event_id);
      const what = ev ? `${eventText(N, ev)} in ${gameText(N, ev.game_id)}` : 'a penalty since deleted';
      L.href = `${b}/discipline`;
      L.text = c.op === 'delete' ? `Put ${what} back on the review list` : `Reviewed ${what}: no suspension`;
      if (c.op !== 'delete' && n.note) L.details.push({ label: 'Note', to: short(str(n.note), 200) });
      break;
    }
    case 'incident_reports': {
      const about = str(was.person_name) || (was.player_id != null ? playerText(N, was.player_id) : was.team_id != null ? teamText(N, was.team_id) : 'a game');
      const g = was.game_id != null ? ` in ${gameText(N, was.game_id)}` : '';
      L.href = cur ? `${b}/discipline/reports/${c.rowId}` : null;
      if (c.op === 'insert') { L.text = `Filed an incident report about ${about}${g}`; L.details = details(c, N, ['game_id', 'player_id', 'team_id', 'person_name', 'status']); }
      else if (c.op === 'delete') L.text = `Deleted the incident report about ${about}${g}`;
      else if (changed('status') && n.status === 'closed') { L.text = `Closed the incident report about ${about}${g}`; L.details = details(c, N, ['status']); }
      else if (changed('status') && n.status === 'open') { L.text = `Reopened the incident report about ${about}${g}`; L.details = details(c, N, ['status']); }
      else { L.text = `Changed the incident report about ${about}${g}`; L.details = details(c, N); }
      break;
    }
    case 'awards': {
      const winner = was.player_id != null ? playerText(N, was.player_id) : str(was.person_name) || (was.team_id != null ? teamText(N, was.team_id) : 'someone');
      const award = nameOf(N, 'award_types', was.award_type_id);
      const season = was.season_id != null ? ` (${nameOf(N, 'seasons', was.season_id)})` : '';
      L.href = `${b}/awards`;
      L.text = c.op === 'insert' ? `Named ${winner} the winner of the ${award}${season}` : c.op === 'delete' ? `Took ${winner} off the winners of the ${award}${season}` : `Changed a winner of the ${award}${season}`;
      if (c.op === 'update') L.details = details(c, N);
      break;
    }
    case 'star_picks': {
      const period: StarPeriod = str(was.period) === 'month' ? 'month' : 'week';
      const slot: StarSlot = isSlot(was.slot) ? was.slot : 'forward';
      const title = slotTitle(slot, period).toLowerCase();
      const start = str(was.starts_on);
      const when = start ? periodName(period, start, str(was.ends_on) || undefined) : '';
      const now = { ...was, ...n };
      const who = (v: unknown) => (v != null ? playerText(N, v) : null);
      L.href = start ? `${b}/awards/stars?${period === 'month' ? 'period=month&' : ''}start=${start}` : `${b}/awards/stars`;
      L.playerId = now.player_id == null ? null : Number(now.player_id);
      if (c.op === 'insert') L.text = who(n.player_id) ? `Named ${who(n.player_id)} the ${title}, ${when}` : `Left out the ${title}, ${when}`;
      else if (c.op === 'delete') L.text = `Took back the ${title} pick${who(was.player_id) ? ` (${who(was.player_id)})` : ''}, ${when}`;
      else if (changed('player_id')) {
        L.text = who(n.player_id) ? `Made ${who(n.player_id)} the ${title} instead of ${who(o.player_id) ?? 'nobody'}, ${when}` : `Left out the ${title}, ${when} (it was ${who(o.player_id) ?? 'nobody'})`;
      } else if (changed('approved_at')) {
        L.text = n.approved_at ? `Approved ${who(now.player_id) ?? 'nobody'} as the ${title}, ${when}` : `Took the ${title}, ${when}, off the site`;
      } else L.text = `Changed the ${title} pick, ${when}`;
      break;
    }
    case 'league_members': {
      const who = userText(N, was.user_id);
      const role = `${WORDS.role[str(was.role)] || str(was.role)}${was.team_id != null ? ` for ${teamText(N, was.team_id)}` : ''}`;
      const self = c.userId != null && Number(was.user_id) === c.userId;
      L.href = `${b}/staff`;
      if (c.op === 'insert') L.text = self && /^invitation/.test(str(c.via)) ? `Accepted an invitation: ${role}` : `Gave ${who} a role: ${role}`;
      else if (c.op === 'delete') L.text = self ? `Gave up their own role: ${role}` : `Took away ${who}’s role: ${role}`;
      else { L.text = `Changed ${self ? 'their own' : `${who}’s`} role`; L.details = details(c, N); }
      break;
    }
    case 'users': {
      const who = c.op === 'update' && c.userId != null && Number(c.rowId) === c.userId ? null : str(was.name) || userText(N, c.rowId);
      const whose = who ? `${who}’s` : 'their own';
      if (c.op === 'insert') L.text = `Made an account for ${who}`;
      else if (c.op === 'delete') L.text = `Deleted the account of ${who}`;
      else if (changed('disabled_at')) L.text = n.disabled_at ? `Turned off ${whose} account` : `Turned ${whose} account back on`;
      else if (changed('totp_enabled_at')) L.text = `${n.totp_enabled_at ? 'Turned on' : 'Turned off'} two-step sign-in for ${who || 'their own account'}`;
      else if (only('password')) L.text = `Changed ${whose} password`;
      else { L.text = `Changed ${whose} account`; L.details = details(c, N, ['disabled_at', 'totp_enabled_at']); }
      break;
    }
    case 'leagues': {
      L.href = `${b}/settings`;
      if (c.op !== 'update') { L.text = `${c.op === 'insert' ? 'Created' : 'Deleted'} the league ${str(was.name)}`; break; }
      if (only('settings')) {
        const before = (o.settings || {}) as Data, after = (n.settings || {}) as Data;
        const parts = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => !same(before[k], after[k]));
        const fan = (after.fanVote || {}) as Data;
        const one = parts.length === 1 ? parts[0] : null;
        [L.text, L.href] = one === 'officiating' ? ['Changed the officials’ fees', `${b}/officials/pay`]
          : one === 'roster' ? ['Changed the roster limits', `${b}/rules`]
          : one === 'lineups' ? ['Changed how teams send their lineups', `${b}/lineups`]
          : one === 'shotMap' ? [after.shotMap ? 'Turned on shot locations' : 'Turned off shot locations', `${b}/rules/stats`]
          : one === 'languages' ? ['Changed the website’s languages', `${b}/settings/branding`]
          : one === 'fanVote' ? [fan.game ? `Turned the fans’ player of the game on (open ${plural(Number(fan.hours ?? 24), 'hour')} after each game)` : 'Turned the fans’ player of the game off', `${b}/voting`]
          : ['Changed the league’s rules', `${b}/rules`];
      }
      else if (only('primary_color', 'secondary_color', 'logo_key')) { L.text = 'Changed the league’s colours and logo'; L.href = `${b}/settings/branding`; }
      else if (changed('status')) L.text = n.status === 'archived' ? 'Archived the league' : `Changed the league’s status to ${valueText('leagues', 'status', n.status, N)}`;
      else L.text = 'Changed the league’s details';
      L.details = details(c, N);
      break;
    }
    case 'league_domains': {
      const d = str(was.domain);
      L.href = `${b}/settings/domains`;
      if (c.op === 'insert') L.text = `Added the web address ${d}${was.team_id != null ? ` for ${teamText(N, was.team_id)}` : ''}`;
      else if (c.op === 'delete') L.text = `Removed the web address ${d}`;
      else if (changed('is_primary') && n.is_primary) L.text = `Made ${d} the main web address`;
      else { L.text = `Changed the web address ${d}`; L.details = details(c, N); }
      break;
    }
    case 'news': {
      const t = subjectName('news', was, N);
      const now = { ...was, ...n };
      const live = now.published_at ? new Date(str(now.published_at)).getTime() : null;
      const future = now.status === 'published' && live != null && live > c.at.getTime() + 60_000;
      L.href = cur ? `${b}/news/${c.rowId}` : null;
      if (c.op === 'insert') {
        L.text = `Wrote the story ${t}${now.status !== 'published' ? ' (a draft)' : future ? ` and scheduled it for ${formatStamp(new Date(live!), N.tz)}` : ' and published it'}`;
        L.details = details(c, N, ['title', 'slug', 'status', 'published_at', 'body', 'summary', 'author', 'image_key']);
        if (n.image_key) L.details.push({ label: 'Picture', to: 'a picture' });
      } else if (c.op === 'delete') L.text = `Deleted the story ${t}`;
      else {
        const leave: string[] = [];
        if (changed('status') && n.status === 'draft') { L.text = `Took the story ${t} off the site (back to a draft)`; leave.push('status', 'published_at'); }
        else if ((changed('status') || changed('published_at')) && now.status === 'published') {
          L.text = future ? `Scheduled the story ${t} for ${formatStamp(new Date(live!), N.tz)}` : `Published the story ${t}`;
          leave.push('status', 'published_at');
        } else if (only('featured')) L.text = `${n.featured ? 'Pinned' : 'Unpinned'} the story ${t}`;
        else L.text = `Edited the story ${t}`;
        if (!only('featured')) L.details = details(c, N, leave);
      }
      break;
    }
    case 'media_files': {
      L.href = `${b}/media`;
      L.text = c.op === 'insert' ? `Uploaded the image ${str(was.name)}` : c.op === 'delete' ? `Deleted the image ${str(was.name)}` : `Changed the name or description of the image ${str(was.name)}`;
      if (c.op === 'update') L.details = details(c, N);
      break;
    }
    case 'trades': {
      L.href = cur ? `${b}/movement/trades/${c.rowId}` : `${b}/movement/trades`;
      L.tradeId = Number(c.rowId);
      if (c.op === 'insert') L.text = was.proposed_by_team_id != null ? `${abbrText(N, was.proposed_by_team_id)} proposed a trade` : 'Recorded a trade';
      else if (c.op === 'delete') L.text = 'Deleted a trade';
      else if (changed('status') && str(o.status) === 'approved') {
        L.text = 'Undid the trade: everyone went back to their old team';
      } else if (changed('status')) {
        L.text = ({ approved: 'Approved the trade', rejected: 'Turned down the trade', cancelled: 'Withdrew the trade', league: 'Sent the trade to the league for approval' } as Record<string, string>)[str(n.status)] || 'Changed the trade';
        L.details = details(c, N, ['status', 'decided_by', 'decided_at']);
      } else { L.text = 'Changed the trade'; L.details = details(c, N); }
      break;
    }
    case 'trade_items': {
      L.href = was.trade_id != null ? `${b}/movement/trades/${was.trade_id}` : `${b}/movement/trades`;
      L.tradeId = was.trade_id == null ? null : Number(was.trade_id);
      const what = was.player_id != null ? playerText(N, was.player_id) : str(was.description) || humanize(str(was.kind));
      L.text = `${c.op === 'insert' ? 'Added' : c.op === 'delete' ? 'Took out' : 'Changed'} a trade piece: ${what} (${abbrText(N, was.from_team_id)} to ${abbrText(N, was.to_team_id)})`;
      break;
    }
    case 'waivers': {
      const p = full(was) || (was.player_id != null ? playerText(N, was.player_id) : 'a player');
      L.href = cur ? `${b}/movement/waivers/${c.rowId}` : `${b}/movement/waivers`;
      if (c.op === 'insert') L.text = `Put ${p} on waivers (${abbrText(N, was.team_id)})`;
      else if (c.op === 'delete') L.text = `Deleted the waiver of ${p}`;
      else if (changed('status')) L.text = ({ claimed: `${p} was claimed off waivers`, cleared: `${p} cleared waivers`, cancelled: `Took ${p} off waivers`, decide: `${p}’s waiver closed with claims to decide` } as Record<string, string>)[str(n.status)] || `Changed the waiver of ${p}`;
      else { L.text = `Changed the waiver of ${p}`; L.details = details(c, N); }
      break;
    }
    case 'waiver_claims': {
      const w = N.get('waivers', was.waiver_id);
      const p = full(w) || 'a player';
      const team = abbrText(N, was.team_id);
      L.href = w ? `${b}/movement/waivers/${was.waiver_id}` : `${b}/movement/waivers`;
      if (c.op === 'insert') L.text = `${team} put in a claim for ${p}`;
      else if (c.op === 'delete') L.text = `Deleted ${team}’s claim for ${p}`;
      else if (changed('status')) L.text = ({ approved: `Approved ${team}’s claim for ${p}`, rejected: `Turned down ${team}’s claim for ${p}`, withdrawn: `${team} withdrew their claim for ${p}`, closed: `Closed ${team}’s claim for ${p}` } as Record<string, string>)[str(n.status)] || `Changed ${team}’s claim for ${p}`;
      else { L.text = `Changed ${team}’s claim for ${p}`; L.details = details(c, N); }
      break;
    }
    case 'list_entries': {
      const p = full(was) || (was.player_id != null ? playerText(N, was.player_id) : 'a player');
      const list = nameOf(N, 'player_lists', was.list_id);
      const team = was.team_id != null ? ` (${abbrText(N, was.team_id)})` : '';
      L.href = N.get('player_lists', was.list_id) ? `${b}/movement/lists/${was.list_id}` : `${b}/movement/lists`;
      L.text = c.op === 'insert' ? `Added ${p} to the list ${list}${team}` : c.op === 'delete' ? `Took ${p} off the list ${list}${team}` : `Changed ${p} on the list ${list}${team}`;
      if (c.op === 'update') L.details = details(c, N);
      break;
    }
    case 'draft_picks': {
      const d = nameOf(N, 'drafts', N.get('draft_picks', c.rowId)?.draft_id ?? was.draft_id);
      const named = (v: Data) => str(v.player_name) || (v.player_id != null ? playerText(N, v.player_id) : '');
      const who = named(n) || named(was);
      const at = `in the draft ${d} (round ${str(was.round)}, pick ${str(was.pick)})`;
      const undone = (changed('player_name') || changed('player_id')) && n.player_name == null && n.player_id == null;
      L.href = `${b}/drafts`;
      if (c.op === 'update' && (changed('player_name') || changed('player_id') || changed('entry_id')) && who) {
        L.text = undone ? `Undid ${abbrText(N, was.team_id)}’s pick of ${named(was)} ${at}` : `${abbrText(N, was.team_id)} picked ${who} ${at}`;
      } else if (c.op === 'update' && changed('skipped')) L.text = `${n.skipped ? 'Skipped' : 'Put back'} ${abbrText(N, was.team_id)}’s pick ${at}`;
      else { L.text = `${verb} a pick ${at}`; if (c.op === 'update') L.details = details(c, N); }
      break;
    }
    case 'season_teams': {
      const t = abbrText(N, was.team_id), s = nameOf(N, 'seasons', was.season_id);
      L.href = `${b}/history?team=${str(was.team_id)}`;
      L.text = c.op === 'insert' ? `Put ${t} in the season ${s}${was.division_id != null ? ` (${nameOf(N, 'divisions', was.division_id)})` : ''}` : c.op === 'delete' ? `Took ${t} out of the season ${s}` : `Moved ${t} to the division ${nameOf(N, 'divisions', n.division_id)} (${s})`;
      break;
    }
    case 'playoff_teams': {
      const t = abbrText(N, was.team_id), s = nameOf(N, 'seasons', was.season_id);
      L.href = `${b}/playoffs`;
      L.text = c.op === 'delete' ? `Took ${t} out of the playoffs (${s})` : `${c.op === 'insert' ? 'Seeded' : 'Changed the seed of'} ${t}${was.seed != null || n.seed != null ? ` #${str(n.seed ?? was.seed)}` : ''} in the playoffs (${s})`;
      if (c.op === 'update') L.details = details(c, N, ['seed']);
      break;
    }
    case 'package_leagues': {
      L.href = `${b}/store`;
      L.text = `${c.op === 'delete' ? 'Took the league out of' : 'Added the league to'} the package ${nameOf(N, 'packages', was.package_id)}`;
      break;
    }
    case 'purchases': {
      L.href = `${b}/store`;
      const what = `${str(was.label) || 'a purchase'}${was.email ? ` (${str(was.email)})` : ''}`;
      if (c.op === 'insert') L.text = was.source === 'comp' ? `Gave free access: ${what}` : `Recorded ${what}`;
      else if (c.op === 'delete') L.text = `Deleted ${what}`;
      else { L.text = `Changed ${what}`; L.details = details(c, N); }
      break;
    }
    case 'seasons': {
      L.href = `${b}/seasons`;
      if (c.op === 'update' && only('is_current') && n.is_current) { L.text = `Made ${str(was.name)} the current season`; break; }
      L.text = `${verb} the season ${str(was.name)}`;
      L.details = details(c, N, c.op === 'insert' ? ['name'] : []);
      break;
    }
    case 'videos': {
      L.href = `${b}/video`;
      const g = was.game_id != null ? gameText(N, was.game_id) : 'a game';
      L.text = c.op === 'update' && only('hidden') ? `${n.hidden ? 'Hid' : 'Showed'} the video of ${g}` : `${verb} the video of ${g}`;
      if (c.op === 'update' && !only('hidden')) L.details = details(c, N);
      break;
    }
    case 'lineup_submissions': {
      const team = teamText(N, was.team_id), g = gameText(N, was.game_id);
      const ids = (v: unknown) => (Array.isArray(v) ? v.map(p => Number((p as Data)?.playerId)).filter(x => x > 0) : []);
      L.href = gameHref(was.game_id);
      L.teamId = was.team_id == null ? null : Number(was.team_id);
      if (c.op === 'insert') {
        L.text = `Sent the ${team} lineup for ${g}`;
        L.details = [{ label: 'Players', to: plural(ids(n.players).length, 'player') }, ...details(c, N, ['submitted_at'])];
      } else if (c.op === 'delete') L.text = `Removed the ${team} lineup for ${g}`;
      else if (only('applied_at', 'applied_by')) {
        L.text = n.applied_at ? `Put the ${team} lineup on the game sheet of ${g}` : `The ${team} lineup is no longer marked used for ${g}`;
      } else {
        L.text = `Sent the ${team} lineup again for ${g}`;
        const before = ids(o.players), after = ids(n.players);
        const added = after.filter(x => !before.includes(x)), out = before.filter(x => !after.includes(x));
        if (added.length) L.details.push({ label: 'Added', to: listOf(added.map(x => playerText(N, x))) });
        if (out.length) L.details.push({ label: 'Taken out', to: listOf(out.map(x => playerText(N, x))) });
        if (changed('players') && !added.length && !out.length) L.details.push({ label: 'Players', to: 'numbers, letters or the starting goalie changed' });
        L.details.push(...details(c, N, ['submitted_at', 'applied_at']));
      }
      break;
    }
    case 'suspension_rules': {
      const t = `the automatic suspension rule “${short(str(was.name), 80)}”`;
      L.href = `${b}/discipline/rules`;
      if (c.op === 'insert') { L.text = `Added ${t}`; L.details = details(c, N, ['name']); }
      else if (c.op === 'delete') L.text = `Deleted ${t}`;
      else if (only('active')) L.text = `${n.active ? 'Turned on' : 'Turned off'} ${t}`;
      else { L.text = `Changed ${t}`; L.details = details(c, N); }
      break;
    }
    case 'officials': {
      const who = full(was) || 'an official since deleted';
      L.href = `${b}/officials`;
      if (c.op === 'update' && only('user_id')) {
        L.text = n.user_id == null ? `Unlinked ${who}’s account` : /^invitation/i.test(str(c.via)) ? `${who} linked their account` : `Linked ${who} to the account of ${userText(N, n.user_id)}`;
        break;
      }
      L.text = `${verb} the official ${who}`;
      L.details = details(c, N, c.op === 'insert' ? ['first_name', 'last_name'] : []);
      break;
    }
    case 'official_blackouts': {
      const who = full(N.get('officials', was.official_id)) || 'an official since deleted';
      const first = str(was.starts_on), last = str(was.ends_on);
      const days = first && last && first !== last ? `from ${formatDay(first, 'medium')} to ${formatDay(last, 'medium')}` : `on ${formatDay(first || last, 'medium')}`;
      const self = /^my officiating/i.test(str(c.via));
      L.href = `${b}/officials/availability`;
      if (c.op === 'insert') L.text = `${self ? `${who} marked themselves away` : `Marked ${who} away`} ${days}${was.note ? ` (${short(str(was.note), 80)})` : ''}`;
      else if (c.op === 'delete') L.text = self ? `${who} took back their days away (${days})` : `Took ${who}’s days away off (${days})`;
      else { L.text = `Changed ${who}’s days away (${days})`; L.details = details(c, N); }
      break;
    }
    case 'registration_forms': {
      const t = `the registration form “${short(str(was.title), 80)}”`;
      const count = (v: unknown, one: string) => plural(Array.isArray(v) ? v.length : 0, one);
      L.href = cur ? `${b}/registration/${c.rowId}` : `${b}/registration`;
      if (c.op === 'insert') { L.text = `Made ${t}`; L.details = details(c, N, ['title', 'status']); }
      else if (c.op === 'delete') L.text = `Deleted ${t}`;
      else if (only('status')) L.text = n.status === 'open' ? `Opened ${t}` : n.status === 'closed' ? `Closed ${t}` : `Moved ${t} back to a draft`;
      else { L.text = `Changed ${t}`; L.details = details(c, N); }
      for (const [col, one] of [['questions', 'question'], ['waivers', 'waiver']] as const) {
        if (c.op === 'insert' ? Array.isArray(n[col]) && (n[col] as unknown[]).length > 0 : changed(col)) {
          L.details.push({ label: humanize(col), ...(c.op === 'insert' ? {} : { from: count(o[col], one) }), to: count(n[col], one) });
          if (c.op === 'update' && count(o[col], one) === count(n[col], one)) L.details[L.details.length - 1].to += ' (edited)';
        }
      }
      break;
    }
    case 'registrations': {
      const form = str(N.get('registration_forms', was.form_id)?.title);
      const who = `${full(was) || 'someone'}${form ? ` (${short(form, 60)})` : ''}`;
      L.href = cur && was.form_id != null ? `${b}/registration/${str(was.form_id)}/${c.rowId}` : `${b}/registration`;
      L.playerId = (n.player_id ?? was.player_id) == null ? null : Number(n.player_id ?? was.player_id);
      if (c.op === 'insert') L.text = `Registered ${who}`;
      else if (c.op === 'delete') L.text = `Deleted the registration of ${who}`;
      else if (changed('status')) {
        L.text = ({
          approved: `Approved the registration of ${who}`, waitlist: `Put the registration of ${who} on the waiting list`,
          rejected: `Declined the registration of ${who}`, cancelled: `Cancelled the registration of ${who}`,
          submitted: `The registration of ${who} is ready to review`, pending_payment: `The registration of ${who} is waiting for payment`,
        } as Record<string, string>)[str(n.status)] || `Changed the registration of ${who}`;
        L.details = details(c, N, ['status']);
      } else { L.text = `Changed the registration of ${who}`; L.details = details(c, N); }
      break;
    }
    case 'site_pages': {
      const t = `the page “${short(str(was.title), 80)}”${was.team_id != null ? ` (${abbrText(N, was.team_id)} site)` : ''}`;
      L.href = cur ? `${b}/pages/${c.rowId}` : `${b}/pages`;
      if (c.op === 'insert') {
        L.text = `Made ${t}${was.status === 'published' ? ' and published it' : ' (a draft)'}`;
        L.details = details(c, N, ['title', 'slug', 'status', 'body', 'body_fr', 'team_id']);
      } else if (c.op === 'delete') L.text = `Deleted ${t}`;
      else if (only('status')) L.text = n.status === 'published' ? `Published ${t}` : `Took ${t} off the site (back to a draft)`;
      else if (only('menu')) L.text = n.menu ? `Put ${t} in the menu` : `Took ${t} out of the menu`;
      else { L.text = `Edited ${t}`; L.details = details(c, N); }
      break;
    }
    case 'site_links': {
      const t = `the menu link “${short(str(was.label), 60)}”${was.team_id != null ? ` (${abbrText(N, was.team_id)} site)` : ''}`;
      L.href = `${b}/pages${was.team_id != null ? `?site=${str(was.team_id)}` : ''}`;
      if (c.op === 'insert') L.text = `Added ${t} (${short(str(was.url), 80)})`;
      else if (c.op === 'delete') L.text = `Removed ${t}`;
      else { L.text = `Changed ${t}`; L.details = details(c, N); }
      break;
    }
    case 'photo_albums': {
      const t = `the photo album “${short(str(was.title), 80)}”`;
      L.href = cur ? `${b}/photos/${c.rowId}` : `${b}/photos`;
      if (c.op === 'insert') { L.text = `Made ${t}`; L.details = details(c, N, ['title', 'slug', 'status', 'published_at']); }
      else if (c.op === 'delete') L.text = `Deleted ${t} and its photos`;
      else if (changed('status')) { L.text = n.status === 'published' ? `Published ${t}` : `Took ${t} off the site (back to a draft)`; L.details = details(c, N, ['status', 'published_at']); }
      else if (only('cover_photo_id')) L.text = `Chose a new cover for ${t}`;
      else { L.text = `Changed ${t}`; L.details = details(c, N); }
      break;
    }
    case 'photos': {
      const album = N.get('photo_albums', was.album_id);
      const where = album ? `“${short(str(album.title), 60)}”` : 'an album since deleted';
      L.href = album ? `${b}/photos/${str(was.album_id)}` : `${b}/photos`;
      if (c.op === 'update') {
        L.text = only('caption') ? `Changed a photo’s caption in ${where}` : `Changed a photo in ${where}`;
        L.details = details(c, N);
      } else {
        // one line for the photos of one album uploaded or deleted in the same save (see linesFor)
        L.group = `photos:${str(was.album_id)}:${c.op}`;
        L.names = [str(was.caption)];
        L.text = where;
      }
      break;
    }
    case 'ballots': {
      const t = `the ballot “${short(str(was.title), 80)}”`;
      const groups = (v: unknown) => plural(Array.isArray(v) ? v.length : 0, 'group');
      L.href = cur ? `${b}/voting/${c.rowId}` : `${b}/voting`;
      if (c.op === 'insert') {
        L.text = `Created ${t}`;
        L.details = [...details(c, N, ['title', 'status']), { label: 'Groups', to: groups(n.groups) }];
      } else if (c.op === 'delete') L.text = `Deleted ${t} and its votes`;
      else {
        if (changed('status')) L.text = n.status === 'open' ? `Opened ${t}` : n.status === 'closed' ? `Closed ${t}` : `Moved ${t} back to a draft`;
        else L.text = `Changed ${t}`;
        L.details = details(c, N, ['status']);
        if (changed('groups')) L.details.push({ label: 'Groups', from: groups(o.groups), to: groups(n.groups) + (groups(o.groups) === groups(n.groups) ? ' (edited)' : '') });
      }
      break;
    }
    case 'ballot_candidates': {
      const ballot = N.get('ballots', was.ballot_id);
      const list = Array.isArray(ballot?.groups) ? (ballot.groups as Data[]) : [];
      const group = str(list.find(g => str(g.id) === str(was.group_id))?.label) || 'a group';
      L.href = ballot ? `${b}/voting/${str(was.ballot_id)}` : `${b}/voting`;
      L.group = `cand:${str(was.ballot_id)}:${str(was.group_id)}:${c.op}`;
      L.names = [playerText(N, was.player_id)];
      L.text = `${group} on ${ballot ? `“${short(str(ballot.title), 60)}”` : 'a ballot since deleted'}`;
      break;
    }
    case 'social_accounts': {
      const net = SOCIAL[str(was.network)] || (was.network === 'webhook' ? 'Webhook' : humanize(str(was.network)));
      const t = `${net}: ${short(str(was.name), 60)}`;
      L.href = `${b}/social`;
      if (c.op === 'insert') L.text = `Connected the social media account ${t}`;
      else if (c.op === 'delete') L.text = `Disconnected the social media account ${t}`;
      else if (only('posts')) {
        L.text = `Changed what ${t} posts`;
        const kinds = (v: unknown) => {
          const k = (v || {}) as Data;
          const on = (['finals', 'recaps', 'news', 'stars'] as const).filter(x => k[x]).map(x => POST_KINDS[x]);
          return on.length ? listOf(on) : 'nothing';
        };
        L.details = [{ label: 'Posts', from: kinds(o.posts), to: kinds(n.posts) }];
      } else if (changed('status') && n.status === 'active') { L.text = `Reconnected the social media account ${t}`; L.details = details(c, N, ['status', 'connected_by']); }
      else { L.text = `Changed the social media account ${t}`; L.details = details(c, N, ['connected_by']); }
      break;
    }
    default: {
      const noun = NOUNS[c.table]?.[0] || humanize(c.table).toLowerCase();
      const name = subjectName(c.table, was, N);
      L.text = `${verb} the ${noun}${name ? ` ${name}` : ''}`;
      L.details = details(c, N, c.op === 'insert' ? ['name'] : []);
      L.href = ({
        sponsors: `${b}/sponsors`, penalty_classes: `${b}/rules/penalties`, penalty_types: `${b}/rules/penalties`,
        award_types: `${b}/awards`, teams: cur ? `${b}/history?team=${c.rowId}` : null, divisions: `${b}/seasons`,
        venues: `${b}/venues`, officials: `${b}/officials`, player_lists: cur ? `${b}/movement/lists/${c.rowId}` : `${b}/movement/lists`, drafts: cur ? `${b}/drafts/${c.rowId}` : `${b}/drafts`,
        cameras: `${b}/video`, packages: `${b}/store`, package_prices: `${b}/store`, promo_codes: `${b}/store`,
        playoff_series: `${b}/playoffs`, home_dates: `${b}/schedule`, staff: `${b}/teams`,
      } as Record<string, string | null>)[c.table] ?? null;
    }
  }
  return L;
}

/**
 * The lines of one save, in the order they were made. Rows that belong together are one line:
 * the players put in a lineup, the sponsors put in a new order, the players on the ice for a
 * goal; the score a goal changed shows with the goal.
 */
export function linesFor(changes: Change[], N: Names): Line[] {
  const built: Built[] = [];
  for (const c of changes) {
    const L = lineFor(c, N);
    if (!L) continue;
    if (L.group) {
      const prev = built.find(x => x.group === L.group);
      if (prev) { prev.names = [...(prev.names || []), ...(L.names || [])]; continue; }
    }
    built.push(L);
  }
  const has = (f: (x: Built) => boolean) => built.some(f);
  const out: Built[] = [];
  for (const L of built) {
    if (L.sortOnly) {
      const nouns = NOUNS[L.table]?.[1] || humanize(L.table).toLowerCase();
      L.text = `Changed the order of the ${nouns}`;
      L.href = ({
        sponsors: `${N.base}/sponsors`, penalty_classes: `${N.base}/rules/penalties`, suspension_rules: `${N.base}/discipline/rules`,
        site_pages: `${N.base}/pages`, site_links: `${N.base}/pages`, photos: `${N.base}/photos`, ballot_candidates: `${N.base}/voting`,
      } as Record<string, string>)[L.table] ?? null;
    }
    if (L.table === 'game_lineups' && L.op !== 'update') {
      L.text = L.op === 'insert' ? `Added ${listOf(L.names || [])} to ${L.text}` : `Took ${listOf(L.names || [])} out of ${L.text}`;
    }
    // the photos of an album deleted in the same save, the players of a ballot deleted with it: part of it
    if (L.table === 'photos' && L.op === 'delete' && has(x => x.table === 'photo_albums' && x.op === 'delete')) continue;
    if (L.table === 'ballot_candidates' && L.op === 'delete' && has(x => x.table === 'ballots' && x.op === 'delete')) continue;
    if (L.table === 'photos' && L.op !== 'update' && !L.sortOnly) {
      const k = (L.names || []).length;
      L.text = L.op === 'insert' ? `Uploaded ${plural(k, 'photo')} to ${L.text}` : `Deleted ${plural(k, 'photo')} from ${L.text}`;
    }
    if (L.table === 'ballot_candidates' && !L.sortOnly) {
      L.text = L.op === 'insert' ? `Listed ${listOf(L.names || [])} in ${L.text}` : L.op === 'delete' ? `Took ${listOf(L.names || [])} off ${L.text}` : `Changed ${listOf(L.names || [])} in ${L.text}`;
    }
    // the players on the ice for a goal added or changed in the same save: part of the goal
    if (L.table === 'goal_on_ice' && has(x => x.table === 'game_events' && x.eventId === L.eventId)) continue;
    // the pieces of a trade proposed or decided in the same save: part of the trade
    if (L.table === 'trade_items' && has(x => x.table === 'trades' && x.tradeId === L.tradeId)) {
      const t = built.find(x => x.table === 'trades' && x.tradeId === L.tradeId)!;
      t.details.push({ label: 'Piece', to: L.text.replace(/^[^:]+: /, '') });
      continue;
    }
    // a roster move recorded with the roster change it describes
    if (L.table === 'roster_moves' && L.op === 'insert' && has(x => x.table === 'roster_entries' && x.playerId === L.playerId)) continue;
    out.push(L);
  }
  // the score a goal changed shows with the goal
  return out.filter(L => {
    if (L.table !== 'games' || L.op !== 'update' || L.details.length !== 1 || L.details[0].label !== 'Score') return true;
    const ev = out.find(x => x.table === 'game_events' && x.gameId === L.gameId);
    if (!ev) return true;
    ev.details.push(L.details[0]);
    return false;
  }).map(({ text, details: d, href, table, op, gameId }) => ({ text, details: d, href, table, op, gameId }));
}

/** Saves (one per transaction), newest first. `changes` may come in any order. */
export function describe(changes: Change[], N: Names): Save[] {
  const byTx = new Map<number, Change[]>();
  for (const c of [...changes].sort((a, b) => a.id - b.id)) {
    const list = byTx.get(c.txId);
    if (list) list.push(c);
    else byTx.set(c.txId, [c]);
  }
  return [...byTx.entries()]
    .map(([tx, rows]) => {
      const first = rows[0];
      return {
        key: String(tx),
        at: first.at,
        who: first.actorName || 'Someone',
        userId: first.userId,
        role: roleName(first.actorRole),
        where: whereFrom(first.via),
        lines: linesFor(rows, N),
      };
    })
    .filter(s => s.lines.length)
    .sort((a, b) => b.at.getTime() - a.at.getTime() || Number(b.key) - Number(a.key));
}

/** The ids a page of history mentions, to look up their names: [table, id]. */
export function refsOf(rows: Data[], table?: string): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  const add = (t: string, v: unknown) => {
    const n = Number(v);
    if (v != null && v !== '' && Number.isInteger(n) && n > 0) out.push([t, n]);
  };
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      const t = REF[k];
      if (t) add(t, v);
    }
    if (table === 'game_events' || r.type === 'goal' || r.type === 'penalty') add('games', r.game_id);
  }
  return out;
}

/** Tables whose row id is not their own id (a key made of other columns). */
const NOT_BY_ID = new Set(['game_officials', 'ballot_candidates', 'lineup_submissions', 'game_lineups', 'game_shots', 'game_player_stats', 'goal_on_ice', 'game_signoffs']);

/** The ids a change mentions, its own row included. */
export function changeRefs(c: Change): Array<[string, number]> {
  const out = refsOf([c.old || {}, c.new || {}]);
  if (c.rowId && /^\d+$/.test(c.rowId) && !NOT_BY_ID.has(c.table)) out.push([c.table === 'penalty_reviews' ? 'game_events' : c.table, Number(c.rowId)]);
  if (c.gameId) out.push(['games', c.gameId]);
  if (c.playerId) out.push(['players', c.playerId]);
  if (c.teamId) out.push(['teams', c.teamId]);
  if (c.seasonId) out.push(['seasons', c.seasonId]);
  if (c.table === 'goal_on_ice') {
    const ev = Number(String(c.rowId || '').split(':')[0]);
    if (ev) out.push(['game_events', ev]);
  }
  if (c.table === 'game_officials') {
    const off = /^\d+:(\d+)$/.exec(String(c.rowId || ''))?.[1];
    if (off) out.push(['officials', Number(off)]);
  }
  if (c.table === 'lineup_submissions') {
    for (const list of [c.old?.players, c.new?.players]) {
      if (Array.isArray(list)) for (const p of list) { const id = Number((p as Data)?.playerId); if (id > 0) out.push(['players', id]); }
    }
  }
  return out;
}

/** The history's own words for empty filters. */
export function describeFilter(area: AreaKey | null): string {
  return area ? AREAS[area].label.toLowerCase() : 'anything';
}

export { label as columnLabel, short as shortText };
