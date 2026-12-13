// Waivers: the league's rule (which players released from a protected list go on waivers, by where
// they are from and how old they are), the business days claims stay open (weekends and the
// league's holidays don't count) and the order claims are decided in. Pure functions, shared by
// the office pages, the jobs and the tests.
import { addDays, dayOfWeek, formatDay, formatTime, isIsoDay, localParts, zonedToUtc } from '@/lib/dates';

/** league.settings.waivers, as the office saves it (and the V1 importer writes it). */
export interface WaiverSettings {
  on?: boolean;
  places?: string[];
  ageMin?: number | null;
  ageMax?: number | null;
  /** 'season': the age they turn in the year the season starts (hockey's way); 'today': their age now */
  ageOn?: 'season' | 'today';
  days?: number;
  hour?: number;
  /** 'standings': the team lowest in the standings first; 'first': the first claim made first */
  order?: 'standings' | 'first';
  holidays?: { date: string; name: string | null }[];
}

export interface Region { code: string; name: string; country: string }
export type Place =
  | { kind: 'region'; region: Region; label: string }
  | { kind: 'country'; country: string; label: string }
  | { kind: 'town'; town: string; region: Region | null; label: string };

export interface WaiverRule {
  on: boolean;
  places: Place[];
  min: number | null;
  max: number | null;
  ageOn: 'season' | 'today';
  days: number;
  hour: number;
  order: 'standings' | 'first';
  holidays: Map<string, string>;
  /** the year the season starts, for hockey ages */
  year: number;
}

export const CLAIM_ORDERS = { standings: 'The team lowest in the standings first', first: 'The first claim made first' } as const;

// ---- Where a player is from: their hometown as the league typed it ("Kemptville ON", "Lévis, Québec") ----

const PROVINCES: Record<string, string> = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia',
  NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
};
const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

/** Lower case, no accents or full stops: "Québec" → "quebec", "St. Catharines" → "st catharines". */
export const normPlace = (v: unknown): string => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\./g, '').replace(/[^a-z0-9,'\- ]+/g, ' ').replace(/\s+/g, ' ').trim();

const CODES = new Map<string, Region>();
const NAMES = new Map<string, Region>();
for (const [country, set] of [['Canada', PROVINCES], ['United States', STATES]] as const) {
  for (const [code, name] of Object.entries(set)) {
    const r = { code, name, country };
    CODES.set(code.toLowerCase(), r);
    NAMES.set(normPlace(name), r);
  }
}
for (const [alias, code] of Object.entries({ que: 'QC', pq: 'QC', sask: 'SK', alta: 'AB', ont: 'ON', pei: 'PE', nfld: 'NL', newfoundland: 'NL', labrador: 'NL', nwt: 'NT', 'yukon territory': 'YT', 'washington dc': 'DC' })) {
  NAMES.set(alias, CODES.get(code.toLowerCase())!);
}
const COUNTRIES = new Map<string, string>([
  ['canada', 'Canada'], ['can', 'Canada'], ['usa', 'United States'], ['us', 'United States'], ['united states', 'United States'],
  ['united states of america', 'United States'], ['america', 'United States'],
  ...['Sweden', 'Finland', 'Czechia', 'Slovakia', 'Russia', 'Germany', 'Switzerland', 'Denmark', 'Norway', 'Latvia', 'Austria', 'France', 'Belarus',
    'Ukraine', 'Kazakhstan', 'Slovenia', 'Poland', 'Hungary', 'Italy', 'Netherlands', 'United Kingdom', 'Japan', 'China', 'Australia', 'Mexico']
    .map(c => [normPlace(c), c] as [string, string]),
  ['czech republic', 'Czechia'], ['uk', 'United Kingdom'], ['england', 'United Kingdom'], ['scotland', 'United Kingdom'], ['great britain', 'United Kingdom'],
]);
const regionOf = (p: string): Region | null => CODES.get(p) ?? NAMES.get(p) ?? null;

export interface Hometown { town: string; region: Region | null; country: string | null; parts: string[] }

/** "Kemptville ON" → town kemptville, region Ontario, country Canada. */
export function whereFrom(hometown: string | null | undefined): Hometown | null {
  const h = normPlace(hometown);
  if (!h.replace(/[,\s'-]/g, '')) return null;
  let parts = h.split(',').map(x => x.trim()).filter(Boolean);
  if (parts.length === 1) {
    // no comma: a province or state at the end ("Kemptville ON", "Kingston Ontario")
    const words = parts[0].split(' ');
    for (let k = Math.min(4, words.length - 1); k >= 1; k--) {
      const tail = words.slice(-k).join(' ');
      const named = NAMES.get(tail);
      if ((k === 1 && tail.length === 2 && CODES.has(tail)) || (named && normPlace(named.name) === tail)) {
        parts = [words.slice(0, -k).join(' '), tail];
        break;
      }
    }
  }
  const rest = parts.slice(1);
  const region = rest.map(regionOf).find(Boolean) ?? null;
  const country = region ? region.country : (rest.length ? rest : parts).map(p => COUNTRIES.get(p)).find(Boolean) ?? null;
  return { town: parts[0], region, country, parts };
}

/** The league's places, one an item ("ON", "Quebec", "Smiths Falls, ON", "Sweden"). */
export function parsePlaces(items: readonly string[] | string | null | undefined): Place[] {
  const lines = typeof items === 'string' ? items.split(/[\r\n;]+/) : [...(items ?? [])];
  const out: Place[] = [];
  for (const line of lines) {
    const raw = String(line ?? '').trim();
    if (!raw) continue;
    const pieces = raw.split(',').map(x => x.trim()).filter(Boolean);
    const known = (p: string) => !!regionOf(normPlace(p)) || COUNTRIES.has(normPlace(p));
    // "ON, QC, Manitoba": three places; "Smiths Falls, ON": one town in a province
    for (const p of pieces.length > 1 && !pieces.every(known) ? [raw] : pieces) {
      const n = normPlace(p), r = regionOf(n), c = COUNTRIES.get(n);
      if (r) out.push({ kind: 'region', region: r, label: r.name });
      else if (c) out.push({ kind: 'country', country: c, label: c });
      else {
        const bits = n.split(',').map(x => x.trim()).filter(Boolean);
        out.push({ kind: 'town', town: bits[0] ?? n, region: bits.slice(1).map(regionOf).find(Boolean) ?? null, label: p.replace(/\s+/g, ' ') });
      }
    }
  }
  return out;
}

/** A hometown that doesn't say enough to tell (no province for a rule by province, no country for one by country). */
function vague(w: Hometown, places: Place[]): boolean {
  if (w.region) return false;
  return places.some(p => (p.kind === 'region' && (!w.country || w.country === p.region.country)) || (p.kind === 'country' && !w.country));
}

function placeMatches(place: Place, w: Hometown): boolean {
  if (place.kind === 'region') return (!!w.region && w.region.code === place.region.code) || w.parts.includes(normPlace(place.region.name));
  if (place.kind === 'country') return w.country === place.country;
  if (w.town !== place.town && !(w.parts.length === 1 && w.parts[0] === place.town)) return false;
  return !place.region || !w.region || w.region.code === place.region.code;
}

// ---- The rule ----

const intIn = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

/** The year a season starts: its first day, or (with none) this year from July on. */
export function seasonYear(seasonStart: string | null | undefined, today: string): number {
  if (seasonStart && /^\d{4}-/.test(seasonStart)) return Number(seasonStart.slice(0, 4));
  return Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 7 ? 1 : 0);
}

export function waiverRule(s: WaiverSettings | null | undefined, ctx: { seasonStart?: string | null; today: string }): WaiverRule {
  const x = s ?? {};
  const holidays = new Map<string, string>();
  for (const h of x.holidays ?? []) if (h && isIsoDay(h.date)) holidays.set(h.date, (h.name || 'Holiday').slice(0, 60));
  return {
    on: x.on === true,
    places: parsePlaces(x.places ?? []),
    min: intIn(x.ageMin, 10, 30),
    max: intIn(x.ageMax, 10, 30),
    ageOn: x.ageOn === 'today' ? 'today' : 'season',
    days: intIn(x.days, 1, 15) ?? 2,
    hour: intIn(x.hour, 0, 23) ?? 17,
    order: x.order === 'first' ? 'first' : 'standings',
    holidays,
    year: seasonYear(ctx.seasonStart, ctx.today),
  };
}

/** Full years from a birth date to a day. */
export function yearsOld(birthdate: string, today: string): number {
  let a = Number(today.slice(0, 4)) - Number(birthdate.slice(0, 4));
  if (today.slice(5) < birthdate.slice(5)) a--;
  return a;
}

/** How old the rule takes a player to be: hockey's way (the age they turn in the season's year) or their age today. */
export function ageFor(birthdate: string | null | undefined, r: WaiverRule, today: string): number | null {
  if (!birthdate || !isIsoDay(birthdate)) return null;
  return r.ageOn === 'today' ? yearsOld(birthdate, today) : r.year - Number(birthdate.slice(0, 4));
}

const either = (a: string[]) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}` : a[0] ?? '');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The rule in a sentence. */
export function describeRule(r: WaiverRule): string {
  if (!r.on) return 'Waivers are off: a player released from a protected list is released at once.';
  const aged = r.min != null && r.max != null ? (r.min === r.max ? `aged ${r.min}` : `aged ${r.min} to ${r.max}`)
    : r.min != null ? `aged ${r.min} or older` : r.max != null ? `aged ${r.max} or younger` : '';
  const who = [r.places.length ? `from ${either(r.places.map(p => p.label))}` : '', aged ? `${aged}${r.ageOn === 'season' ? ` (the age they turn in ${r.year})` : ''}` : '']
    .filter(Boolean).join(' and ');
  return `A player released from a protected list${who ? ` who is ${who}` : ''} goes on waivers for ${plural(r.days, 'business day')}. `
    + `Claims close at ${formatTime(`${String(r.hour).padStart(2, '0')}:00`)} on the last one.`;
}

export interface WaiverCheck { applies: boolean; text: string }

/**
 * Whether a player released from a protected list goes on waivers. What the league doesn't know
 * counts against letting the player go: no hometown or birth date on file, or a hometown that
 * doesn't say its province or state, and the player goes on waivers (the league can still release
 * them at once).
 */
export function checkWaiver(info: { birthdate?: string | null; hometown?: string | null }, r: WaiverRule, today: string): WaiverCheck {
  if (!r.on) return { applies: false, text: 'Waivers are off' };
  const why: string[] = [], unknown: string[] = [];
  if (r.places.length) {
    const w = whereFrom(info.hometown);
    if (!w) unknown.push('hometown');
    else {
      const p = r.places.find(x => placeMatches(x, w));
      if (p) why.push(`from ${p.label}`);
      else if (vague(w, r.places)) unknown.push('hometown’s province or state');
      else return { applies: false, text: `From ${String(info.hometown).trim()}: not one of the places the rule covers` };
    }
  }
  if (r.min != null || r.max != null) {
    const a = ageFor(info.birthdate, r, today);
    if (a == null) unknown.push('birth date');
    else if ((r.min != null && a < r.min) || (r.max != null && a > r.max)) {
      return { applies: false, text: `Age ${a}: the rule covers ${r.min != null && r.max != null ? `ages ${r.min} to ${r.max}` : r.min != null ? `age ${r.min} and older` : `age ${r.max} and younger`}` };
    } else why.push(`age ${a}`);
  }
  const text = [why.join(', '), unknown.length ? `${unknown.join(' and ')} not on file` : ''].filter(Boolean).join('; ');
  return { applies: true, text: text ? text[0].toUpperCase() + text.slice(1) : 'Every release from a protected list' };
}

// ---- Business days ----

export const isBusinessDay = (day: string, holidays: Map<string, string>) => {
  const d = dayOfWeek(day);
  return d > 0 && d < 6 && !holidays.has(day);
};

/**
 * When claims close for a player put on waivers at `placed`: at the league's hour on the last of the
 * business days after the day they were put on (2 business days from a Friday: Monday and Tuesday).
 */
export function closesAt(placed: Date | number, r: WaiverRule, tz: string): { date: string; at: Date } {
  let date = localParts(placed, tz).date;
  for (let k = 0, i = 0; k < r.days && i < 400; i++) {
    date = addDays(date, 1);
    if (isBusinessDay(date, r.holidays)) k++;
  }
  return { date, at: zonedToUtc(date, `${String(r.hour).padStart(2, '0')}:00`, tz) };
}

/** "Wed, Dec 9 at 5:00 PM" */
export function whenText(at: Date | number, tz: string): string {
  const p = localParts(at, tz);
  return `${formatDay(p.date)} at ${formatTime(p.time)}`;
}

// ---- Claim order ----

export interface ClaimLike { id: number; teamId: number; status: string; createdAt: Date }

/**
 * The claims still waiting, in the order the league decides them: by the standings (the lowest team
 * first; a team not in the standings last) or the first claim made first.
 */
export function orderClaims<C extends ClaimLike>(claims: C[], order: 'standings' | 'first', rank: Map<number, number>): Array<C & { place: number; rank: number | null }> {
  const pending = claims.filter(c => c.status === 'pending').map(c => ({ ...c, rank: rank.get(c.teamId) ?? null }));
  const first = (a: C, b: C) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;
  pending.sort(order === 'first' ? first : (a, b) => (b.rank ?? -1) - (a.rank ?? -1) || first(a, b));
  return pending.map((c, i) => ({ ...c, place: i + 1 }));
}

/** Canada's holidays in a year, as most league offices keep them (weekend holidays move to the Monday). */
export function canadianHolidays(y: number): { date: string; name: string }[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const easter = () => {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    return `${y}-${pad(Math.floor((h + l - 7 * m + 114) / 31))}-${pad(((h + l - 7 * m + 114) % 31) + 1)}`;
  };
  const nthMonday = (month: number, n: number) => {
    let d = `${y}-${pad(month)}-01`;
    while (dayOfWeek(d) !== 1) d = addDays(d, 1);
    return addDays(d, 7 * (n - 1));
  };
  const observed = (d: string) => (dayOfWeek(d) === 6 ? addDays(d, 2) : dayOfWeek(d) === 0 ? addDays(d, 1) : d);
  let victoria = `${y}-05-24`;
  while (dayOfWeek(victoria) !== 1) victoria = addDays(victoria, -1);
  const xmasDow = dayOfWeek(`${y}-12-25`);
  const xmas = xmasDow === 6 ? `${y}-12-27` : xmasDow === 0 ? `${y}-12-26` : `${y}-12-25`;
  const boxing = xmasDow === 6 ? `${y}-12-28` : xmasDow === 0 ? `${y}-12-27` : xmasDow === 5 ? `${y}-12-28` : `${y}-12-26`;
  return [
    { date: observed(`${y}-01-01`), name: 'New Year’s Day' }, { date: nthMonday(2, 3), name: 'Family Day' }, { date: addDays(easter(), -2), name: 'Good Friday' },
    { date: victoria, name: 'Victoria Day' }, { date: observed(`${y}-07-01`), name: 'Canada Day' }, { date: nthMonday(8, 1), name: 'Civic Holiday' },
    { date: nthMonday(9, 1), name: 'Labour Day' }, { date: nthMonday(10, 2), name: 'Thanksgiving' }, { date: xmas, name: 'Christmas Day' }, { date: boxing, name: 'Boxing Day' },
  ];
}
