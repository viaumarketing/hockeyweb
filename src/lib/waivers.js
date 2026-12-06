'use strict';
// Waivers. A team that releases a player from a protected list doesn't always let the player go at
// once: a player who fits the league's waiver rule (where they're from and how old they are) goes on
// waivers for a number of business days (weekends and the league's holidays don't count), and every
// other team may claim the player in that time. When claims close, the league decides them in waiver
// order (the team lowest in the standings first, or the first claim made, as the league chose): the
// claim it approves takes the player's rights onto that team's list. With no claim approved, the
// player is released.
//
// While on waivers the player stays on the list they were released from, so no other team can add
// them to theirs, but they don't count against the list's size limit, can't be traded, and the team
// can't take them back: only the league can cancel the waivers.

const { all, get, run, tx, insert, update } = require('../db');
const fmt = require('./format');
const { getSettings, currentSeason } = require('./settings');
const lists = require('./lists');
const alerts = () => require('./notify');   // staff alerts: a player to claim, claims to decide, results

const STATUS = { on: 'On waivers', decide: 'Claims to decide', claimed: 'Claimed', cleared: 'Released', cancelled: 'Waivers cancelled' };
const CLAIM_STATUS = { pending: 'Waiting', approved: 'Approved', rejected: 'Turned down', withdrawn: 'Withdrawn', closed: 'Not awarded' };
const OPEN = ['on', 'decide'];
const ORDERS = { standings: 'The team lowest in the standings first', first: 'The first claim made first' };

function badReq(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const clean = v => (v == null ? '' : String(v).trim());
const team = id => require('./stats').teamsMap().map.get(id) || { id, abbr: '?', city: '', name: 'Unknown team' };
const teamName = t => `${t.city ? t.city + ' ' : ''}${t.name}`.trim();
const pad = n => String(n).padStart(2, '0');

// ---------------------------------------------------------------------------
// Where a player is from: their hometown, as the league typed it ("Peterborough, ON",
// "Kemptville ON", "Lévis, Québec", "Stockholm, Sweden")
// ---------------------------------------------------------------------------
const PROVINCES = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia',
  NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
};
const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
// lower case, no accents or full stops: "Québec" → "quebec", "St. Catharines" → "st catharines"
const norm = v => String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\./g, '').replace(/[^a-z0-9,'\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
const CODES = new Map(), NAMES = new Map();
for (const [country, set] of [['Canada', PROVINCES], ['United States', STATES]]) {
  for (const [code, name] of Object.entries(set)) {
    const r = { code, name, country };
    CODES.set(code.toLowerCase(), r);
    NAMES.set(norm(name), r);
  }
}
// other ways a province is written, after a comma ("Lévis, Que.", "Regina, Sask.")
for (const [alias, code] of Object.entries({ que: 'QC', pq: 'QC', sask: 'SK', alta: 'AB', ont: 'ON', pei: 'PE', nfld: 'NL', newfoundland: 'NL', labrador: 'NL', nwt: 'NT', 'yukon territory': 'YT', 'washington dc': 'DC' })) {
  NAMES.set(alias, CODES.get(code.toLowerCase()));
}
const COUNTRIES = new Map([['canada', 'Canada'], ['can', 'Canada'], ['usa', 'United States'], ['us', 'United States'], ['united states', 'United States'],
  ['united states of america', 'United States'], ['america', 'United States'],
  // where else junior players come from
  ...['Sweden', 'Finland', 'Czechia', 'Slovakia', 'Russia', 'Germany', 'Switzerland', 'Denmark', 'Norway', 'Latvia', 'Austria', 'France', 'Belarus',
    'Ukraine', 'Kazakhstan', 'Slovenia', 'Poland', 'Hungary', 'Italy', 'Netherlands', 'United Kingdom', 'Japan', 'China', 'Australia', 'Mexico']
    .map(c => [norm(c), c]),
  ['czech republic', 'Czechia'], ['uk', 'United Kingdom'], ['england', 'United Kingdom'], ['scotland', 'United Kingdom'], ['great britain', 'United Kingdom']]);
const regionOf = p => CODES.get(p) || NAMES.get(p) || null;

// "Kemptville ON" → { town: 'kemptville', region: Ontario, country: 'Canada', parts: ['kemptville', 'on'] }
function whereFrom(hometown) {
  const h = norm(hometown);
  if (!h.replace(/[,\s'-]/g, '')) return null;
  let parts = h.split(',').map(x => x.trim()).filter(Boolean);
  if (parts.length === 1) {
    // no comma: a province or state code or name at the end ("Kemptville ON", "Kingston Ontario")
    const words = parts[0].split(' ');
    for (let k = Math.min(4, words.length - 1); k >= 1; k--) {
      const tail = words.slice(-k).join(' ');
      if ((k === 1 && tail.length === 2 && CODES.has(tail)) || NAMES.has(tail) && norm(NAMES.get(tail).name) === tail) {
        parts = [words.slice(0, -k).join(' '), tail];
        break;
      }
    }
  }
  const rest = parts.slice(1);
  const region = rest.map(regionOf).find(Boolean) || null;
  // the country: after the town, or on its own ("Sweden")
  const country = region ? region.country : (rest.length ? rest : parts).map(p => COUNTRIES.get(p)).find(Boolean) || null;
  return { town: parts[0], region, country, parts };
}

// The league's places, one a line (or several on a line when each is a province, state or
// country: "ON, QC, Manitoba"). "Smiths Falls, ON" is one place: a town in a province.
function parsePlaces(text) {
  const out = [];
  for (const line of String(text || '').split(/[\r\n;]+/)) {
    const raw = line.trim();
    if (!raw) continue;
    const pieces = raw.split(',').map(x => x.trim()).filter(Boolean);
    const known = p => regionOf(norm(p)) || COUNTRIES.has(norm(p));
    for (const p of pieces.length > 1 && !pieces.every(known) ? [raw] : pieces) {
      const n = norm(p), r = regionOf(n), c = COUNTRIES.get(n);
      if (r) out.push({ kind: 'region', region: r, label: r.name });
      else if (c) out.push({ kind: 'country', country: c, label: c });
      else {
        const bits = n.split(',').map(x => x.trim()).filter(Boolean);
        const where = bits.slice(1).map(regionOf).find(Boolean) || null;
        out.push({ kind: 'town', town: bits[0], region: where, label: p.replace(/\s+/g, ' ') });
      }
    }
  }
  return out;
}

// A hometown that doesn't say enough to tell: no province or state ("Ottawa", or "Ottawa, Canada" for a
// rule by province), or no country for a rule by country
function vague(w, places) {
  if (w.region) return false;
  return places.some(p => (p.kind === 'region' && (!w.country || w.country === p.region.country)) || (p.kind === 'country' && !w.country));
}

function placeMatches(place, w) {
  if (place.kind === 'region') return !!w.region && w.region.code === place.region.code || w.parts.includes(norm(place.region.name));
  if (place.kind === 'country') return w.country === place.country;
  if (w.town !== place.town && !(w.parts.length === 1 && w.parts[0] === place.town)) return false;
  // a town and its province: both must agree (when the hometown says where it is)
  return !place.region || !w.region || w.region.code === place.region.code;
}

// ---------------------------------------------------------------------------
// How old a player is, for the rule
// ---------------------------------------------------------------------------
// The year the current season starts: its start date, or (with none) this year from July on
function seasonYear(s = getSettings()) {
  const cur = currentSeason();
  if (cur && /^\d{4}-/.test(cur.start_date || '')) return Number(cur.start_date.slice(0, 4));
  const t = fmt.todayISO(s.timezone);
  return Number(t.slice(0, 4)) - (Number(t.slice(5, 7)) < 7 ? 1 : 0);
}
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && fmt.toISO(fmt.parseISO(d)) === d;
// hockey's way (the age the player turns in the year the season starts, on December 31) or their age today
function ageOf(birthdate, s = getSettings(), today = fmt.todayISO(s.timezone)) {
  if (!validDate(birthdate)) return null;
  return s.waiver_age_on === 'today' ? fmt.age(birthdate, today) : seasonYear(s) - Number(birthdate.slice(0, 4));
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------
const intOr = (v, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const days = s => intOr(s.waiver_days, 1, 15) || 2;
const hour = s => intOr(s.waiver_hour, 0, 23) ?? 17;

function rule(s = getSettings()) {
  const min = intOr(s.waiver_age_min, 10, 30), max = intOr(s.waiver_age_max, 10, 30);
  const places = parsePlaces(s.waiver_places);
  const ages = min != null && max != null ? (min === max ? `age ${min}` : `ages ${min} to ${max}`) : min != null ? `age ${min} and older` : max != null ? `age ${max} and younger` : '';
  return {
    on: s.waivers_on === '1', places, min, max, ages, days: days(s), hour: hour(s), order: s.waiver_order === 'first' ? 'first' : 'standings',
    ageOn: s.waiver_age_on === 'today' ? 'today' : 'season', year: seasonYear(s),
  };
}

// The rule in a sentence, for the league office's pages
const either = a => (a.length > 1 ? `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}` : a[0] || '');
function describe(r = rule()) {
  if (!r.on) return 'Waivers are off: a player released from a protected list is released at once.';
  const aged = r.min != null && r.max != null ? (r.min === r.max ? `aged ${r.min}` : `aged ${r.min} to ${r.max}`)
    : r.min != null ? `aged ${r.min} or older` : r.max != null ? `aged ${r.max} or younger` : '';
  const who = [r.places.length ? `from ${either(r.places.map(p => p.label))}` : '', aged ? `${aged}${r.ageOn === 'season' ? ` (the age they turn in ${r.year})` : ''}` : '']
    .filter(Boolean).join(' and ');
  return `A player released from a protected list${who ? ` who is ${who}` : ''} goes on waivers for ${r.days} business day${r.days === 1 ? '' : 's'}. `
    + `Claims close at ${fmt.fmtTime(`${pad(r.hour)}:00`)} on the last one.`;
}

// Whether a player released from a protected list goes on waivers. info: { birthdate, hometown }.
// What the league doesn't know counts against letting the player go: a player without a hometown or
// birth date on file, or whose hometown doesn't say its province or state, goes on waivers (the
// league can still release them at once).
function check(info, s = getSettings()) {
  const r = rule(s);
  if (!r.on) return { applies: false, off: true, text: 'Waivers are off' };
  const why = [], unknown = [];
  if (r.places.length) {
    const w = whereFrom(info.hometown);
    if (!w) unknown.push('hometown');
    else {
      const p = r.places.find(x => placeMatches(x, w));
      if (p) why.push(`from ${p.label}`);
      else if (vague(w, r.places)) unknown.push("hometown's province or state");
      else return { applies: false, text: `From ${clean(info.hometown)}: not one of the places the waiver rule covers` };
    }
  }
  if (r.min != null || r.max != null) {
    const a = ageOf(info.birthdate, s);
    if (a == null) unknown.push('birth date');
    else {
      if ((r.min != null && a < r.min) || (r.max != null && a > r.max)) return { applies: false, text: `Age ${a}: the waiver rule covers ${r.ages}` };
      why.push(`age ${a}`);
    }
  }
  const text = [why.length ? why.join(', ') : '', unknown.length ? `${unknown.join(' and ')} not on file` : ''].filter(Boolean).join('; ');
  return { applies: true, why, unknown, text: text ? text[0].toUpperCase() + text.slice(1) : 'Every release from a protected list' };
}
// for a list entry (lists.decorate's dob and home), on its list
function needs(e, list, s = getSettings()) {
  if (!list || list.kind !== 'protected') return { applies: false, text: '' };
  return check({ birthdate: e.dob, hometown: e.home }, s);
}

// ---------------------------------------------------------------------------
// Business days
// ---------------------------------------------------------------------------
// The league's holidays: 'YYYY-MM-DD Name' a line → Map(date → name)
function holidays(s = getSettings()) {
  const m = new Map();
  for (const line of String(s.waiver_holidays || '').split(/\r?\n/)) {
    const x = line.trim().match(/^(\d{4}-\d{2}-\d{2})\s*[,:–-]?\s*(.*)$/);
    if (x && validDate(x[1])) m.set(x[1], x[2].trim().slice(0, 60) || 'Holiday');
  }
  return m;
}
const businessDay = (date, hol) => { const d = fmt.dayOfWeek(date); return d > 0 && d < 6 && !hol.has(date); };

// When claims close for a player put on waivers at `placed` (ms): at the league's hour on the last
// of the business days after the day the player was put on ("2 business days" from a Friday: Monday and
// Tuesday, so Tuesday at 5:00 PM).
function closesAt(placed = Date.now(), s = getSettings()) {
  const hol = holidays(s), n = days(s);
  let date = fmt.localParts(placed, s.timezone).date;
  for (let k = 0, i = 0; k < n && i < 400; i++) {
    date = fmt.addDays(date, 1);
    if (businessDay(date, hol)) k++;
  }
  return { date, ms: fmt.zonedEpoch(date, `${pad(hour(s))}:00`, s.timezone) };
}
// "Wed, Dec 9 at 5:00 PM"
function when(ms, s = getSettings()) {
  const p = fmt.localParts(ms, s.timezone);
  return `${fmt.fmtDate(p.date)} at ${fmt.fmtTime(p.time)}`;
}

// Canada's holidays in a year, as most league offices keep them (a holiday on a weekend is taken on
// the Monday, or the Tuesday for Boxing Day after a weekend Christmas). The league edits the list.
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}
// the nth Monday of a month (n = 1, 2, 3)
function nthMonday(y, month, n) {
  let d = `${y}-${pad(month)}-01`;
  while (fmt.dayOfWeek(d) !== 1) d = fmt.addDays(d, 1);
  return fmt.addDays(d, 7 * (n - 1));
}
// a fixed holiday on a weekend is taken on the Monday after
const observed = d => (fmt.dayOfWeek(d) === 6 ? fmt.addDays(d, 2) : fmt.dayOfWeek(d) === 0 ? fmt.addDays(d, 1) : d);
function canadianHolidays(y) {
  let victoria = `${y}-05-24`;
  while (fmt.dayOfWeek(victoria) !== 1) victoria = fmt.addDays(victoria, -1);
  const xmasDow = fmt.dayOfWeek(`${y}-12-25`);
  // Christmas on a Saturday: Monday and Tuesday; on a Sunday: Monday (the 26th) and Tuesday;
  // on a Friday: Boxing Day is taken on the Monday
  const xmas = xmasDow === 6 ? `${y}-12-27` : xmasDow === 0 ? `${y}-12-26` : `${y}-12-25`;
  const boxing = xmasDow === 6 ? `${y}-12-28` : xmasDow === 0 ? `${y}-12-27` : xmasDow === 5 ? `${y}-12-28` : `${y}-12-26`;
  return [
    [observed(`${y}-01-01`), "New Year's Day"], [nthMonday(y, 2, 3), 'Family Day'], [fmt.addDays(easter(y), -2), 'Good Friday'],
    [victoria, 'Victoria Day'], [observed(`${y}-07-01`), 'Canada Day'], [nthMonday(y, 8, 1), 'Civic Holiday'],
    [nthMonday(y, 9, 1), 'Labour Day'], [nthMonday(y, 10, 2), 'Thanksgiving'], [xmas, 'Christmas Day'], [boxing, 'Boxing Day'],
  ];
}
// The holidays text with a year's Canadian holidays added (days already there are kept as they are)
function addHolidays(text, y) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const have = new Set(lines.map(l => l.slice(0, 10)));
  for (const [d, name] of canadianHolidays(y)) if (!have.has(d)) lines.push(`${d} ${name}`);
  return lines.sort().join('\n');
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
const SELECT = `SELECT w.*, COALESCE(e.player_id, w.player_id) AS pid, l.name AS list_name, l.public AS list_public,
    u.name AS placed_by_name, x.name AS ended_by_name
  FROM waivers w LEFT JOIN list_entries e ON e.id = w.entry_id LEFT JOIN player_lists l ON l.id = w.list_id
  LEFT JOIN users u ON u.id = w.placed_by LEFT JOIN users x ON x.id = w.ended_by`;

function claimsOf(waiverId) {
  return all(`SELECT c.*, u.name AS created_by_name, d.name AS decided_by_name FROM waiver_claims c
    LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users d ON d.id = c.decided_by WHERE c.waiver_id = ? ORDER BY c.created_at, c.id`, waiverId)
    .map(c => ({ ...c, team: team(c.team_id), statusText: CLAIM_STATUS[c.status] || c.status }));
}

// Waiver order for the claims still waiting: by the standings now (the lowest team first), or the
// first claim made first. Each gets its place (1, 2...) and, by the standings, the team's rank.
function ordered(claims, s = getSettings()) {
  const pending = claims.filter(c => c.status === 'pending');
  let out;
  if (s.waiver_order === 'first') out = pending.slice().sort((a, b) => a.created_at - b.created_at || a.id - b.id);
  else {
    const cur = currentSeason();
    const rows = cur ? require('./stats').standings(cur.id).rows : [];
    const rank = new Map(rows.map(r => [r.team.id, r.rank]));
    // a team not in this season's standings goes last
    out = pending.map(c => ({ ...c, rank: rank.get(c.team_id) ?? null }))
      .sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.created_at - b.created_at || a.id - b.id);
  }
  return out.map((c, i) => ({ ...c, place: i + 1 }));
}

function decorate(w, s = getSettings()) {
  const claims = claimsOf(w.id);
  const won = w.claim_id ? claims.find(c => c.id === w.claim_id) || null : null;
  return {
    ...w, name: `${w.first_name} ${w.last_name}`.trim(), team: team(w.team_id), claims, won, wonTeam: won ? won.team : null,
    open: OPEN.includes(w.status), statusText: STATUS[w.status] || w.status, closes: when(w.clears_at, s),
    placedDate: fmt.localParts(w.placed_at, s.timezone).date, endedDate: w.ended_at ? fmt.localParts(w.ended_at, s.timezone).date : null,
    pending: claims.filter(c => c.status === 'pending').length,
  };
}

function getRow(id) {
  const w = get('SELECT * FROM waivers WHERE id = ?', Number(id));
  if (!w) throw badReq('Waiver not found', 404);
  return w;
}
function getWaiver(id) {
  const w = get(`${SELECT} WHERE w.id = ?`, Number(id));
  if (!w) throw badReq('Waiver not found', 404);
  return decorate(w);
}
function getClaim(id) {
  const c = get('SELECT * FROM waiver_claims WHERE id = ?', Number(id));
  if (!c) throw badReq('Claim not found', 404);
  return c;
}
// the open waiver a list entry is on, if any
const active = entryId => get(`SELECT * FROM waivers WHERE entry_id = ? AND status IN ('on', 'decide')`, Number(entryId)) || null;

// statuses: ['on', ...]; teamId: released by the team, or claimed by it; since/until (ms): put on
// waivers or ended in that time; publicOnly: from lists shown on the website
function list({ statuses, teamId, seasonId, since, until, publicOnly, limit = 200 } = {}) {
  const where = [], p = [];
  if (statuses) { where.push(`w.status IN (${statuses.map(() => '?').join(',')})`); p.push(...statuses); }
  if (teamId) { where.push(`(w.team_id = ? OR EXISTS (SELECT 1 FROM waiver_claims c WHERE c.waiver_id = w.id AND c.team_id = ? AND c.status = 'approved'))`); p.push(teamId, teamId); }
  if (seasonId) { where.push('w.season_id = ?'); p.push(seasonId); }
  if (since != null) { where.push('(w.placed_at >= ? OR w.ended_at >= ?)'); p.push(since, since); }
  if (until != null) { where.push('w.placed_at < ?'); p.push(until); }
  if (publicOnly) where.push('l.public = 1');
  const s = getSettings();
  return all(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(w.ended_at, w.placed_at) DESC, w.id DESC LIMIT ?`, ...p, limit)
    .map(w => decorate(w, s));
}

// What one person may see of a waiver's claims: the league sees them all, in waiver order; a team
// sees its own claim (claims are between a team and the league)
function claimsFor(w, user) {
  if (user && user.role === 'admin') return w.claims;
  return w.claims.filter(c => user && user.team_id === c.team_id);
}

// For the menu: claims to decide (the league), players a team could claim (a team manager)
function badge(user, now = Date.now()) {
  if (!user) return 0;
  if (user.role === 'admin') {
    return get(`SELECT COUNT(*) AS n FROM waivers w WHERE w.status IN ('on', 'decide') AND w.clears_at <= ?
      AND EXISTS (SELECT 1 FROM waiver_claims c WHERE c.waiver_id = w.id AND c.status = 'pending')`, now).n;
  }
  if (user.role !== 'team' || !user.team_id) return 0;
  return get(`SELECT COUNT(*) AS n FROM waivers w WHERE w.status = 'on' AND w.clears_at > ? AND w.team_id != ?
    AND NOT EXISTS (SELECT 1 FROM waiver_claims c WHERE c.waiver_id = w.id AND c.team_id = ?)`, now, user.team_id, user.team_id).n;
}

// ---------------------------------------------------------------------------
// Releasing a player, and putting a player on waivers
// ---------------------------------------------------------------------------
function canRelease(user, list, teamId) {
  if (!lists.canEdit(user, list, teamId)) throw badReq(list.locked ? 'This list is locked by the league' : 'You cannot change this list', 403);
}

function place(entryId, user, { now = Date.now() } = {}) {
  const e = lists.getEntry(entryId);
  const list = lists.getList(e.list_id);
  canRelease(user, list, e.team_id);
  if (active(e.id)) throw badReq(`${e.name} is already on waivers`, 409);
  const s = getSettings();
  const c = needs(e, list, s);
  if (!c.applies) throw badReq(`${e.name} doesn't go on waivers: ${c.text || 'waivers are for protected lists'}`);
  const season = currentSeason();
  const id = insert('waivers', {
    entry_id: e.id, list_id: list.id, team_id: e.team_id, season_id: season ? season.id : null, player_id: e.external ? null : e.player_id,
    first_name: e.first || '', last_name: e.last || '', position: e.pos || null, birthdate: e.dob || null, hometown: e.home || null,
    reason: c.text, placed_at: now, placed_by: user ? user.id : null, clears_at: closesAt(now, s).ms, status: 'on',
  });
  alerts().waiver('placed', id, user);
  return id;
}

// A team (or the league) lets a player on a list go. From a protected list, a player who fits the
// waiver rule goes on waivers; anyone else is released at once. The league may release a player at
// once anyway (skip). → { waiverId } or { released: true }
function release(entryId, user, { skip = false, now = Date.now() } = {}) {
  const e = lists.getEntry(entryId);
  const list = lists.getList(e.list_id);
  canRelease(user, list, e.team_id);
  const w = active(e.id);
  if (w) throw badReq(`${e.name} is on waivers: claims close ${when(w.clears_at)}`, 409);
  const c = needs(e, list);
  if (c.applies && !(skip && user && user.role === 'admin')) return { waiverId: place(e.id, user, { now }), entry: e };
  lists.removeEntry(e.id, user);
  return { released: true, entry: e };
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------
function claim(waiverId, teamId, user, { note = '', now = Date.now() } = {}) {
  process(now);
  const w = getRow(waiverId);
  teamId = Number(teamId);
  if (!user || !(user.role === 'admin' || (user.role === 'team' && user.team_id === teamId))) throw badReq('You cannot claim a player for that team', 403);
  if (!get('SELECT id FROM teams WHERE id = ?', teamId)) throw badReq('Choose the team making the claim');
  const name = `${w.first_name} ${w.last_name}`;
  if (w.status !== 'on' || now >= w.clears_at) throw badReq(`Claims for ${name} are closed`, 409);
  if (w.team_id === teamId) throw badReq(`The ${team(teamId).name} released ${name}, so they can't claim the player`, 409);
  const l = w.list_id ? get('SELECT * FROM player_lists WHERE id = ?', w.list_id) : null;
  if (l && l.max_size && lists.size(l.id, teamId) >= l.max_size) {
    throw badReq(`The ${teamName(team(teamId))} ${l.name} is full (${l.max_size} players). Release a player to make room, then claim.`, 409);
  }
  const old = get('SELECT * FROM waiver_claims WHERE waiver_id = ? AND team_id = ?', w.id, teamId);
  if (old && old.status === 'pending') throw badReq(`The ${team(teamId).name} have already claimed ${name}`, 409);
  if (old && old.status === 'rejected') throw badReq(`The league turned down the ${team(teamId).name}' claim for ${name}`, 409);
  const row = { status: 'pending', note: clean(note).slice(0, 500) || null, created_at: now, created_by: user.id, decided_at: null, decided_by: null, league_note: null };
  if (old) { update('waiver_claims', old.id, row); return old.id; }
  return insert('waiver_claims', { waiver_id: w.id, team_id: teamId, ...row });
}

// A team takes its claim back (the league can too), until the league decides it
function withdraw(claimId, user, { now = Date.now() } = {}) {
  const c = getClaim(claimId);
  if (!user || !(user.role === 'admin' || (user.role === 'team' && user.team_id === c.team_id))) throw badReq('You cannot withdraw that claim', 403);
  if (c.status !== 'pending') throw badReq('That claim has already been decided', 409);
  run("UPDATE waiver_claims SET status = 'withdrawn', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'", now, user.id, c.id);
  settle(c.waiver_id, now);   // claims closed and none left: the player is released
}

// The league approves a claim (once claims close, so every team has had its chance) or turns it
// down (at any time). Approving moves the player's rights to the claiming team's list; the other
// claims are closed. Turning down the last claim after claims close releases the player.
function decide(claimId, approve, user, { note = '', now = Date.now() } = {}) {
  if (!user || user.role !== 'admin') throw badReq('Only the league decides waiver claims', 403);
  process(now);
  const c = getClaim(claimId);
  const w = getRow(c.waiver_id);
  const name = `${w.first_name} ${w.last_name}`;
  if (c.status !== 'pending') throw badReq(`That claim has already been ${c.status === 'withdrawn' ? 'withdrawn' : 'decided'}`, 409);
  if (!OPEN.includes(w.status)) throw badReq(`${name} is no longer on waivers`, 409);
  const leagueNote = clean(note).slice(0, 500) || null;
  if (!approve) {
    run("UPDATE waiver_claims SET status = 'rejected', decided_at = ?, decided_by = ?, league_note = ? WHERE id = ? AND status = 'pending'", now, user.id, leagueNote, c.id);
    alerts().waiver('rejected', w.id, user, c.id);
    settle(w.id, now, user);
    return getWaiver(w.id);
  }
  if (now < w.clears_at) throw badReq(`Claims for ${name} close ${when(w.clears_at)}. The league decides them then, so every team has its chance.`, 409);
  const l = w.list_id ? get('SELECT * FROM player_lists WHERE id = ?', w.list_id) : null;
  if (l && l.max_size && lists.size(l.id, c.team_id) >= l.max_size) {
    throw badReq(`The ${teamName(team(c.team_id))} ${l.name} is full (${l.max_size} players): they need to release a player first, or turn this claim down`, 409);
  }
  if (!w.entry_id || !get('SELECT id FROM list_entries WHERE id = ?', w.entry_id)) throw badReq(`${name} is no longer on the list`, 409);
  tx(() => {
    // the rights go to the claiming team; the old team's notes about the player stay with the old team
    run('UPDATE list_entries SET team_id = ?, notes = ?, added_by = ?, added_at = ? WHERE id = ?',
      c.team_id, `Claimed off waivers from the ${teamName(team(w.team_id))}`, c.created_by, new Date(now).toISOString().slice(0, 19).replace('T', ' '), w.entry_id);
    run("UPDATE waiver_claims SET status = 'approved', decided_at = ?, decided_by = ?, league_note = ? WHERE id = ?", now, user.id, leagueNote, c.id);
    run("UPDATE waiver_claims SET status = 'closed', decided_at = ? WHERE waiver_id = ? AND status = 'pending'", now, w.id);
    update('waivers', w.id, { status: 'claimed', claim_id: c.id, ended_at: now, ended_by: user.id });
  });
  alerts().waiver('claimed', w.id, user);
  return getWaiver(w.id);
}

// ---------------------------------------------------------------------------
// The league office: cancelling, ending early
// ---------------------------------------------------------------------------
// Take a player off waivers: back on the team's list (a mistake put right). Claims are closed.
function cancel(waiverId, user, { note = '', now = Date.now() } = {}) {
  if (!user || user.role !== 'admin') throw badReq('Only the league can cancel waivers', 403);
  const w = getRow(waiverId);
  if (!OPEN.includes(w.status)) throw badReq(`${w.first_name} ${w.last_name} is no longer on waivers`, 409);
  end(w.id, 'cancelled', now, user, clean(note).slice(0, 500) || null);
  alerts().waiver('cancelled', w.id, user);
}

// Close claims now (the league agreed to shorten the waivers): with no claims the player is released at
// once; with claims, the league decides them.
function endNow(waiverId, user, { now = Date.now() } = {}) {
  if (!user || user.role !== 'admin') throw badReq('Only the league can end waivers early', 403);
  const w = getRow(waiverId);
  if (w.status !== 'on') throw badReq('Claims are already closed', 409);
  run("UPDATE waivers SET clears_at = ?, note = COALESCE(note, 'Claims closed early by the league') WHERE id = ? AND status = 'on'", Math.min(now, w.clears_at), w.id);
  return settle(w.id, now, user);
}

function end(id, status, now, user, note) {
  tx(() => {
    run("UPDATE waiver_claims SET status = 'closed', decided_at = ? WHERE waiver_id = ? AND status = 'pending'", now, id);
    run('UPDATE waivers SET status = ?, ended_at = ?, ended_by = ?, note = COALESCE(?, note) WHERE id = ?', status, now, user ? user.id : null, note, id);
  });
}

// Claims closed: waiting claims go to the league; none, and the player is released (the list entry goes)
function settle(id, now = Date.now(), user = null) {
  const w = get('SELECT * FROM waivers WHERE id = ?', id);
  if (!w || !OPEN.includes(w.status) || now < w.clears_at) return w ? w.status : null;
  if (get("SELECT 1 FROM waiver_claims WHERE waiver_id = ? AND status = 'pending'", w.id)) {
    if (w.status === 'on' && run("UPDATE waivers SET status = 'decide' WHERE id = ? AND status = 'on'", w.id).changes) alerts().waiver('decide', w.id);
    return 'decide';
  }
  tx(() => {
    if (w.entry_id) run('DELETE FROM list_entries WHERE id = ?', w.entry_id);
    run("UPDATE waivers SET status = 'cleared', ended_at = ?, ended_by = ? WHERE id = ?", now, user ? user.id : null, w.id);
  });
  alerts().waiver('cleared', w.id, user);
  return 'cleared';
}

// Every waiver whose claims have closed is settled; waivers whose player left the list some other
// way (the list was deleted, a draft pick undone) end. Runs each minute and before each waiver page.
function process(now = Date.now()) {
  for (const w of all(`SELECT id FROM waivers WHERE status IN ('on', 'decide') AND (entry_id IS NULL OR NOT EXISTS (SELECT 1 FROM list_entries e WHERE e.id = waivers.entry_id))`)) {
    end(w.id, 'cancelled', now, null, 'The player was no longer on the list');
  }
  for (const w of all(`SELECT id FROM waivers WHERE status IN ('on', 'decide') AND clears_at <= ?`, now)) settle(w.id, now);
}

// How many players on protected lists the rule covers now (to check a rule while setting it up)
function coverage(s = getSettings()) {
  const prot = lists.allLists().filter(l => l.kind === 'protected');
  let n = 0, total = 0;
  for (const l of prot) {
    for (const e of lists.entries(l.id)) {
      if (e.waiver) continue;
      total++;
      if (check({ birthdate: e.dob, hometown: e.home }, s).applies) n++;
    }
  }
  return { n, total, lists: prot };
}

module.exports = {
  STATUS, CLAIM_STATUS, ORDERS, OPEN, whereFrom, parsePlaces, seasonYear, ageOf, rule, describe, check, needs, holidays, businessDay, closesAt, when,
  easter, canadianHolidays, addHolidays, getWaiver, getClaim, active, list, ordered, claimsFor, badge, place, release, claim, withdraw,
  decide, cancel, endNow, settle, process, coverage,
};
