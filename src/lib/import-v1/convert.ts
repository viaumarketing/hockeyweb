// Pure conversions from V1's SQLite values to V2's columns: times, passwords, settings, formats.
// V1 kept three kinds of time:
//   - 'YYYY-MM-DD HH:MM:SS' text from SQLite's CURRENT_TIMESTAMP or new Date().toISOString(): UTC
//   - 'YYYY-MM-DD HH:MM[:SS]' text on the league's wall clock: news publish times, draft times
//   - integers: milliseconds since 1970 (newer columns)
// and calendar days as 'YYYY-MM-DD' text, which V2 keeps as dates.
import type { AlertPrefs, LeagueSettings, PlayoffFormat, SocialLinks, VideoAccess } from '@/db/schema/types';
import { zonedToUtc } from '@/lib/dates';
import { DEFAULT_SETTINGS } from '@/lib/hockey/settings';
import { TIEBREAKERS } from '@/lib/hockey/standings';
import { cleanUrl, safeColor } from '@/lib/text';

export type V1Value = string | number | bigint | null | undefined | Uint8Array;

const str = (v: V1Value): string | null => {
  if (v == null || v instanceof Uint8Array) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

/** A real calendar day 'YYYY-MM-DD' (Date.parse takes Feb 30; PostgreSQL doesn't). */
export function realDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** Text, trimmed; empty is null. */
export const text = str;

/** An integer, or null. */
export function int(v: V1Value): number | null {
  if (v == null || v === '' || v instanceof Uint8Array) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** SQLite's 0/1 as a boolean. */
export const bool = (v: V1Value, dflt = false): boolean => (v == null || v === '' ? dflt : Number(v) !== 0 && v !== '0' && v !== 'false');

/** Milliseconds since 1970 (V1's integer times) as a Date. Small numbers are taken as seconds. */
export function msTime(v: V1Value): Date | null {
  const n = typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : str(v) != null && /^\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(d.getTime()) ? null : d;
}

const STAMP = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/** A UTC time written as text ('2026-12-13 03:35:34', ISO with or without a zone), or an integer. */
export function utcTime(v: V1Value): Date | null {
  if (typeof v === 'number' || typeof v === 'bigint') return msTime(v);
  const s = str(v);
  if (!s) return null;
  if (/^\d{9,}$/.test(s)) return msTime(s);
  const m = STAMP.exec(s);
  if (!m) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t);
  }
  const [, day, hh = '00', mm = '00', ss = '00', frac = '0', zone] = m;
  if (!realDay(day)) return null;
  const iso = `${day}T${hh}:${mm}:${ss}.${frac.padEnd(3, '0').slice(0, 3)}${zone ? (zone.toUpperCase() === 'Z' ? 'Z' : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone) : 'Z'}`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

/** A time on the league's wall clock ('2026-12-10 12:00:00'), in the league's time zone. */
export function localTime(v: V1Value, tz: string): Date | null {
  if (typeof v === 'number' || typeof v === 'bigint') return msTime(v);
  const s = str(v);
  if (!s) return null;
  const m = STAMP.exec(s);
  if (!m) return null;
  const [, day, hh, mm, , , zone] = m;
  if (!realDay(day)) return null;
  if (zone) return utcTime(s);
  return zonedToUtc(day, hh != null ? `${hh}:${mm}` : null, tz);
}

/** A calendar day 'YYYY-MM-DD', or null (V1 sometimes kept a time after it). */
export function day(v: V1Value): string | null {
  const s = str(v);
  if (!s) return null;
  const d = s.slice(0, 10);
  return realDay(d) ? d : null;
}

/** A clock time 'HH:MM' (or null for "to be announced"). */
export function clockTime(v: V1Value): string | null {
  const s = str(v);
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** An email address as V2 stores it: trimmed, lowercase. */
export const email = (v: V1Value): string | null => {
  const s = str(v)?.toLowerCase() ?? null;
  return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
};

/**
 * V1 password hashes are `scrypt$<salt>$<key>`: Node's scrypt (N=16384, r=8, p=1) over the password
 * with the salt's hex text itself as the salt, a 64-byte key written in hex. V2 writes
 * `scrypt$N$r$p$<salt base64>$<key base64>` with the salt's bytes, so the same check is
 * `scrypt$16384$8$1$base64(utf8(salt text))$base64(key)`. Anything else is null (the person
 * chooses a new password with "Forgot your password?").
 */
export function convertPasswordHash(v1: V1Value): string | null {
  const s = str(v1);
  if (!s) return null;
  const m = /^scrypt\$([^$]+)\$([0-9a-f]{128})$/i.exec(s);
  if (!m) return null;
  return `scrypt$16384$8$1$${Buffer.from(m[1], 'utf8').toString('base64')}$${Buffer.from(m[2], 'hex').toString('base64')}`;
}

/** V1's alert choices ({ push: {...}, email: {...} }) as V2's AlertPrefs. Only what the person chose. */
export function alertPrefs(raw: V1Value): AlertPrefs | null {
  const s = str(raw);
  if (!s) return null;
  let j: { push?: Record<string, unknown>; email?: Record<string, unknown> };
  try {
    j = JSON.parse(s) || {};
  } catch {
    return null;
  }
  const out: AlertPrefs = {};
  const b = (part: 'push' | 'email', k: string) => (typeof j[part]?.[k] === 'boolean' ? (j[part]![k] as boolean) : undefined);
  const set = (k: keyof AlertPrefs, v: boolean | undefined) => { if (v !== undefined) out[k] = v; };
  set('gameStart', b('push', 'start'));
  set('goals', b('push', 'goal'));
  set('finals', b('push', 'final'));
  set('changes', b('push', 'change'));
  set('emailGameDay', b('email', 'gameday'));
  set('emailFinals', b('email', 'final'));
  set('emailChanges', b('email', 'change'));
  set('staffEmail', b('email', 'office'));
  set('staffPush', b('push', 'office'));
  set('dailyReport', b('email', 'digest'));
  return Object.keys(out).length ? out : null;
}

/**
 * V1's push keys (the secret "push.vapid": { publicKey, privateJwk }) in the form V2 keeps them
 * ({ publicKey, privateKey }, both base64url). Null when missing or not keys.
 */
export function vapidFromV1(raw: V1Value): { publicKey: string; privateKey: string } | null {
  const s = str(raw);
  if (!s) return null;
  try {
    const j = JSON.parse(s) as { publicKey?: unknown; privateKey?: unknown; privateJwk?: { d?: unknown } };
    const publicKey = typeof j.publicKey === 'string' ? j.publicKey : null;
    const privateKey = typeof j.privateKey === 'string' ? j.privateKey : typeof j.privateJwk?.d === 'string' ? j.privateJwk.d : null;
    if (publicKey && privateKey && /^[A-Za-z0-9_-]{86,88}$/.test(publicKey) && /^[A-Za-z0-9_-]{42,44}$/.test(privateKey)) return { publicKey, privateKey };
  } catch {
    /* not JSON */
  }
  return null;
}

/** V1's playoff format (snake_case, with derived numbers) as V2's PlayoffFormat. */
export function playoffFormat(raw: V1Value | Record<string, unknown>): PlayoffFormat | null {
  let f: Record<string, unknown>;
  if (raw && typeof raw === 'object' && !(raw instanceof Uint8Array)) f = raw as Record<string, unknown>;
  else {
    const s = str(raw as V1Value);
    if (!s) return null;
    try {
      f = JSON.parse(s);
    } catch {
      return null;
    }
  }
  if (!f || typeof f !== 'object') return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : undefined);
  const out: PlayoffFormat = {};
  if (['division', 'conference', 'league', 'wildcard'].includes(String(f.qualify))) out.qualify = f.qualify as PlayoffFormat['qualify'];
  const perGroup = n(f.per_group ?? f.perGroup);
  if (perGroup !== undefined) out.perGroup = perGroup;
  const total = n(f.total);
  if (total !== undefined) out.total = total;
  const wildcards = n(f.wildcards);
  if (wildcards !== undefined) out.wildcards = wildcards;
  if (['division', 'conference', 'league'].includes(String(f.bracket))) out.bracket = f.bracket as PlayoffFormat['bracket'];
  const wf = f.winners_first ?? f.winnersFirst;
  if (wf !== undefined) out.winnersFirst = wf === true || wf === 1 || wf === '1';
  if (f.reseed !== undefined) out.reseed = f.reseed === true || f.reseed === 1 || f.reseed === '1';
  if (['2-2-1-1-1', '2-3-2', 'alt'].includes(String(f.home))) out.home = f.home as PlayoffFormat['home'];
  if (Array.isArray(f.rounds)) {
    out.rounds = f.rounds.slice(0, 8).map((r: Record<string, unknown>) => {
      const bestOf = n(r?.best_of ?? r?.bestOf);
      return { ...(r?.name ? { name: String(r.name).trim().slice(0, 40) } : {}), ...(bestOf ? { bestOf } : {}) };
    });
  }
  return out;
}

/** Social links from V1's columns (facebook, instagram, twitter, youtube): web addresses only. */
export function social(x: { facebook?: V1Value; instagram?: V1Value; twitter?: V1Value; youtube?: V1Value }): SocialLinks {
  const out: SocialLinks = {};
  const set = (k: keyof SocialLinks, v: V1Value) => {
    const u = cleanUrl(str(v));
    if (u) out[k] = u;
  };
  set('facebook', x.facebook);
  set('instagram', x.instagram);
  set('x', x.twitter);
  set('youtube', x.youtube);
  return out;
}

/** A colour V2 accepts (#rrggbb), or the fallback. */
export const color = (v: V1Value, fallback: string) => safeColor(str(v), fallback);

/** A domain name from a typed address ("https://www.tjhl.ca/" → "tjhl.ca"), or null for a platform or local host. */
export function domainOf(v: V1Value): string | null {
  const s = str(v);
  if (!s) return null;
  let host: string;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[')) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.railway.app') || host.endsWith('.up.railway.app')) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  return host;
}

// ---------------------------------------------------------------------------
// League settings
// ---------------------------------------------------------------------------

/** V1's defaults (src/lib/settings.js): what an unset key meant. */
export const V1_DEFAULTS: Record<string, string> = {
  league_name: 'Junior Hockey League',
  league_short: 'JHL',
  primary_color: '#0b2346',
  accent_color: '#c8102e',
  timezone: 'America/Toronto',
  points_win: '2',
  points_otl: '1',
  points_sol: '1',
  points_tie: '1',
  tiebreakers: 'pts,gp,rw,row,w,diff,gf',
  clinch_marks: '1',
  period_minutes: '20',
  ot_minutes: '5',
  playoff_ot_minutes: '20',
  ap_game_limit: '0',
  review_pim: '20',
  video_access: 'free',
  pass_game: '499',
  pass_month: '1499',
  pass_season: '7999',
  pass_currency: 'cad',
  alerts_on: '1',
  alerts_gameday_hour: '9',
  recaps: 'draft',
  recap_writer: 'template',
  waivers_on: '0',
  waiver_age_on: 'season',
  waiver_days: '2',
  waiver_hour: '17',
  waiver_order: 'standings',
  digest_on: '1',
  digest_hour: '7',
  digest_admins: '0',
};

export interface LeagueFromV1 {
  name: string;
  shortName: string;
  abbreviation: string;
  tagline: string | null;
  about: string | null;
  primaryColor: string;
  secondaryColor: string;
  timezone: string;
  contactEmail: string | null;
  contactPhone: string | null;
  mailingAddress: string | null;
  social: SocialLinks;
  settings: LeagueSettings;
  /** V1's pass prices (cents; null: not sold) for the league's own package */
  passes: { month: number | null; season: number | null; currency: string; sold: boolean };
  /** the league's own addresses: its domain, team subdomains */
  domains: { league: string[]; baseDomain: string | null };
  /** '/uploads/…' of the league's logo */
  logo: string | null;
  warnings: string[];
}

const validTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** V1's prices: whole cents from 50 to 1,000,000; anything else (empty included) is "not sold". */
const cents = (v: string | null | undefined): number | null => {
  const n = Number(v);
  return v != null && v !== '' && Number.isInteger(n) && n >= 50 && n <= 1_000_000 ? n : null;
};

const CURRENCIES = ['cad', 'usd', 'eur', 'gbp', 'aud', 'nzd'];

/**
 * The league's row and settings from V1's settings table. Settings keep only what differs from
 * V2's defaults (src/lib/hockey/settings.ts), the way the office saves them, but always the
 * league's own effective rules: where V1's defaults differ from V2's (video was free in V1), the
 * V1 value is written out.
 */
export function leagueFromSettings(raw: Record<string, string | null>, nameOverride?: string | null): LeagueFromV1 {
  const warnings: string[] = [];
  // V1's own reading (src/lib/settings.js getSettings): a saved row wins over the default, even empty
  const s: Record<string, string> = { ...V1_DEFAULTS };
  for (const [k, v] of Object.entries(raw)) s[k] = v == null ? '' : String(v).trim();
  const has = (k: string) => (s[k] ?? '') !== '';
  const get = (k: string): string | null => (has(k) ? s[k] : null);
  const zeroOk = (k: string) => (s[k] === '' || Number.isNaN(Number(s[k])) ? Number(V1_DEFAULTS[k]) : Math.max(0, Number(s[k])));
  const numeric = (k: string) => Number(s[k]) || Number(V1_DEFAULTS[k]);
  const D = DEFAULT_SETTINGS;
  const settings: LeagueSettings = {};

  // points
  const pts: NonNullable<LeagueSettings['points']> = {};
  for (const [k, key] of [['win', 'points_win'], ['otl', 'points_otl'], ['sol', 'points_sol'], ['tie', 'points_tie']] as const) {
    const v = zeroOk(key);
    if (v !== D.points[k]) pts[k] = v;
  }
  if (Object.keys(pts).length) settings.points = pts;

  // periods (V1 played three)
  const periods: NonNullable<LeagueSettings['periods']> = {};
  const pm = numeric('period_minutes'), ot = numeric('ot_minutes'), pot = numeric('playoff_ot_minutes');
  if (pm > 0 && pm !== D.periods.minutes) periods.minutes = pm;
  if (ot >= 0 && ot !== D.periods.otMinutes) periods.otMinutes = ot;
  if (pot > 0 && pot !== D.periods.playoffOtMinutes) periods.playoffOtMinutes = pot;
  if (Object.keys(periods).length) settings.periods = periods;

  // standings
  const known = new Set(TIEBREAKERS.map(t => t.key));
  const tbs = String(get('tiebreakers') || V1_DEFAULTS.tiebreakers).split(',').map(x => x.trim()).filter(Boolean);
  const okTbs = tbs.filter(k => known.has(k));
  if (okTbs.length !== tbs.length) warnings.push(`Unknown tiebreakers left out: ${tbs.filter(k => !known.has(k)).join(', ')}.`);
  if (okTbs.length && okTbs.join(',') !== D.tiebreakers.join(',')) settings.tiebreakers = okTbs;
  const clinch = s.clinch_marks !== '0';
  if (clinch !== D.clinch.show) settings.clinch = { show: clinch };

  // video and passes ('' = not sold)
  const access: VideoAccess = s.video_access === 'paid' ? 'package' : s.video_access === 'account' ? 'account' : 'free';
  const cur = (s.pass_currency || 'cad').toLowerCase();
  const currency = CURRENCIES.includes(cur) ? cur : 'cad';
  const gameCents = cents(s.pass_game);
  const video: NonNullable<LeagueSettings['video']> = {};
  if (access !== D.video.access) video.access = access;
  const gp = { enabled: gameCents != null, amount: gameCents ?? D.video.gamePass.amount, currency };
  if (gp.enabled !== D.video.gamePass.enabled || (gp.enabled && (gp.amount !== D.video.gamePass.amount || gp.currency !== D.video.gamePass.currency))) {
    video.gamePass = gp.enabled ? gp : { enabled: false };
  }
  if (Object.keys(video).length) settings.video = video;

  // discipline and rosters
  const ap = Math.max(0, Math.floor(Number(s.ap_game_limit) || 0));
  if (ap > 0) settings.apGameLimit = ap;
  const review = Math.max(0, Math.floor(Number(s.review_pim) || 0));
  if (review >= 1 && review <= 60 && review !== D.reviewMinutes) settings.reviewMinutes = review;
  else if (review === 0) warnings.push('V1 had the discipline review list off (review_pim 0); V2 lists penalties of 20 minutes or more for review.');
  else if (review > 60) settings.reviewMinutes = 60;

  // recaps
  const recaps: NonNullable<LeagueSettings['recaps']> = {};
  if ((s.recaps === 'publish' || s.recaps === 'off') && s.recaps !== D.recaps.mode) recaps.mode = s.recaps;
  if (s.recap_writer === 'claude') recaps.writer = 'claude';
  if (Object.keys(recaps).length) settings.recaps = recaps;

  // waivers (kept for the waivers module, in V1's terms)
  if (s.waivers_on === '1' || has('waiver_places') || has('waiver_age_min') || has('waiver_age_max')) {
    settings.waivers = {
      on: s.waivers_on === '1',
      places: (s.waiver_places || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean),
      ageMin: has('waiver_age_min') ? Number(s.waiver_age_min) : null,
      ageMax: has('waiver_age_max') ? Number(s.waiver_age_max) : null,
      ageOn: s.waiver_age_on === 'today' ? 'today' : 'season',
      days: Number(s.waiver_days) || 2,
      hour: Number(s.waiver_hour) || 17,
      order: s.waiver_order === 'first' ? 'first' : 'standings',
      holidays: (s.waiver_holidays || '').split('\n').map(line => {
        const m = /^(\d{4}-\d{2}-\d{2})\s*(.*)$/.exec(line.trim());
        return m && realDay(m[1]) ? { date: m[1], name: m[2].trim() || null } : null;
      }).filter(Boolean),
    };
  }

  // the rest, in V1's terms, for the modules that use them
  const extras: Record<string, unknown> = {};
  const alertsOn = s.alerts_on !== '0';
  const gamedayHour = Number(s.alerts_gameday_hour);
  if (!alertsOn || (Number.isFinite(gamedayHour) && gamedayHour !== 9)) extras.alerts = { on: alertsOn, gamedayHour: Number.isFinite(gamedayHour) ? gamedayHour : 9 };
  const digest = { on: s.digest_on !== '0', hour: Number(s.digest_hour) || 7, admins: s.digest_admins === '1' };
  if (!digest.on || digest.hour !== 7 || digest.admins) extras.digest = digest;
  if (s.history_complete === '1') extras.historyComplete = true;
  if (s.awards_ready === '1') extras.awardsReady = true;
  if (s.totp_required === 'admin' || s.totp_required === 'all') extras.twoStepRequired = s.totp_required;
  if (has('schedule_matchups')) {
    try {
      extras.scheduleMatchups = JSON.parse(s.schedule_matchups);
    } catch {
      warnings.push('The schedule generator\'s match-ups (schedule_matchups) could not be read and were left out.');
    }
  }
  Object.assign(settings, extras);

  // the league row
  const name = (nameOverride?.trim() || get('league_name') || V1_DEFAULTS.league_name).slice(0, 120);
  // V1 showed its default short name (JHL) when none was set: a name's initials fit better
  const short = raw.league_short != null ? s.league_short : '';
  const abbreviation = (short || name.split(/\s+/).map(w => w[0]).join('')).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || 'HL';
  let timezone = get('timezone') || 'America/Toronto';
  if (!validTimezone(timezone)) {
    warnings.push(`V1's time zone "${timezone}" isn't one V2 knows: America/Toronto is used.`);
    timezone = 'America/Toronto';
  }

  const domains: string[] = [];
  const base = domainOf(s.base_domain);
  const site = domainOf(s.site_url);
  if (site) domains.push(site);
  if (base && base !== site) domains.push(base);

  return {
    name,
    shortName: short || name,
    abbreviation,
    tagline: get('tagline'),
    about: get('about'),
    primaryColor: color(s.primary_color, '#0b2346'),
    secondaryColor: color(s.accent_color, '#c8102e'),
    timezone,
    contactEmail: email(s.contact_email),
    contactPhone: has('contact_phone') ? s.contact_phone.trim().slice(0, 40) || null : null,
    mailingAddress: has('address') ? s.address.trim().slice(0, 300) || null : null,
    social: social({ facebook: s.facebook, instagram: s.instagram, twitter: s.twitter, youtube: s.youtube }),
    settings,
    passes: { month: cents(s.pass_month), season: cents(s.pass_season), currency, sold: access === 'package' },
    domains: { league: domains, baseDomain: base },
    logo: get('logo_url'),
    warnings,
  };
}

/** A V1 pass's status in V2's purchase terms. */
export function purchaseStatus(v1: string | null): string {
  switch (v1) {
    case 'active': return 'active';
    case 'pending': return 'pending';
    case 'past_due': return 'past_due';
    case 'refunded': return 'refunded';
    case 'failed': return 'failed';
    default: return 'expired'; // ended
  }
}

/** V1's table names in V2's terms, for the change history. */
export const TABLE_NAMES: Record<string, string> = {
  roster: 'roster_entries',
  goal_onice: 'goal_on_ice',
  user_follows: 'team_follows',
  push_subs: 'push_subscriptions',
  changes: 'audit_log',
};

/** V1's change kinds (add | change | delete) in V2's (insert | update | delete). */
export const auditOp = (op: string | null) => (op === 'add' ? 'insert' : op === 'delete' ? 'delete' : 'update');
