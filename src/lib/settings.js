'use strict';
const { all, get, run, getVersion } = require('../db');

const DEFAULTS = {
  league_name: 'Junior Hockey League',
  league_short: 'JHL',
  tagline: 'Where the next generation of hockey plays.',
  logo_url: '',
  primary_color: '#0b2346',
  accent_color: '#c8102e',
  timezone: 'America/Toronto',
  points_win: '2',
  points_otl: '1',
  points_sol: '1',
  points_tie: '1',
  tiebreakers: 'pts,gp,rw,row,w,diff,gf',   // standings order, see TIEBREAKERS in stats.js
  playoff_format: '',                       // JSON, see playoffs.js
  clinch_marks: '1',                        // show x / y / z / e (clinched, eliminated) in the standings, see clinch.js
  schedule_matchups: '',                    // JSON, see schedule.js (normalizeMatchups)
  period_minutes: '20',
  ot_minutes: '5',
  playoff_ot_minutes: '20',
  contact_email: '',
  contact_phone: '',
  address: '',
  facebook: '',
  instagram: '',
  twitter: '',
  youtube: '',
  about: '',
  site_url: '',
  base_domain: '',
  ap_game_limit: '0',
  review_pim: '20',
  video_access: 'free',                     // who can watch game video: free (everyone) | account (signed in) | paid (a pass)
  pass_game: '499',                         // pass prices in cents; empty: not sold
  pass_month: '1499',
  pass_season: '7999',
  pass_currency: 'cad',
  alerts_on: '1',                           // fans get game alerts (phone and email), see notify.js
  alerts_gameday_hour: '9',                 // the hour, league time, game-day emails go out
  recaps: 'draft',                          // a news story about each final game: draft (the office publishes it) | publish | off, see recap.js
  recap_writer: 'template',                 // who writes it: template (the site's own sentences) | claude (needs ANTHROPIC_API_KEY)
  history_complete: '0',                    // 1: the site has every game the league has played, so career totals are whole careers (records.js, milestones.js)
  awards_ready: '0',                        // 1: the starter awards were added once (awards.js); a league that deletes them doesn't get them back
  totp_required: '',                        // two-step sign-in: '' each person chooses | admin (league admins must) | all (every office account), see twostep.js
  // waivers (waivers.js): releases from protected lists of players who fit the rule
  waivers_on: '0',
  waiver_places: '',                        // where players come from, by hometown: provinces, states, countries or towns (comma or line apart); empty: anywhere
  waiver_age_min: '',                       // ages the rule covers; empty: no limit
  waiver_age_max: '',
  waiver_age_on: 'season',                  // season: the age a player turns in the year the season starts (on December 31) | today: his age today
  waiver_days: '2',                         // business days on waivers
  waiver_hour: '17',                        // claims close at this hour (league time) on the last business day
  waiver_order: 'standings',                // which claim comes first: standings (the lowest team in the standings) | first (the first claim made)
  waiver_holidays: '',                      // days that aren't business days: one 'YYYY-MM-DD Name' a line
  // the daily report to team managers (digest.js): trades, waivers and suspensions
  digest_on: '1',
  digest_hour: '7',                         // the hour, league time, it goes out
  digest_admins: '0',                       // 1: league admins get it too
  // when the demo league was removed from this site (seed.removeDemo); empty: it wasn't
  demo_removed_at: '',
};

const NUMERIC = ['period_minutes', 'ot_minutes', 'playoff_ot_minutes'];
const ZERO_OK = ['points_win', 'points_otl', 'points_sol', 'points_tie'];

let cache = null;
let cacheV = 0;

function getSettings() {
  const v = getVersion();
  if (cache && cacheV === v) return cache;
  const s = { ...DEFAULTS };
  for (const row of all('SELECT key, value FROM settings')) s[row.key] = row.value ?? '';
  for (const k of NUMERIC) s[k] = Number(s[k]) || Number(DEFAULTS[k]);
  for (const k of ZERO_OK) s[k] = s[k] === '' || s[k] == null || Number.isNaN(Number(s[k])) ? Number(DEFAULTS[k]) : Math.max(0, Number(s[k]));   // 0 points is allowed
  s.ap_game_limit = Math.max(0, Math.floor(Number(s.ap_game_limit) || 0));
  s.review_pim = Math.max(0, Math.floor(Number(s.review_pim) || 0));
  cache = s;
  cacheV = v;
  return s;
}

function setSettings(obj) {
  for (const [k, v] of Object.entries(obj)) {
    if (!(k in DEFAULTS)) continue;
    run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v == null ? '' : String(v));
  }
}

function currentSeason() {
  return get('SELECT * FROM seasons WHERE is_current = 1 ORDER BY id DESC LIMIT 1')
    || get('SELECT * FROM seasons ORDER BY id DESC LIMIT 1')
    || null;
}

function allSeasons() {
  return all('SELECT * FROM seasons ORDER BY start_date DESC, id DESC');
}

// DEMO_SIMULATOR=1 on the server runs the demo: its live games, demo cameras and free passes. Not
// once the demo league was removed from the site, even with the variable still set.
const demoMode = () => !!process.env.DEMO_SIMULATOR && !getSettings().demo_removed_at;

module.exports = { DEFAULTS, getSettings, setSettings, currentSeason, allSeasons, demoMode };
