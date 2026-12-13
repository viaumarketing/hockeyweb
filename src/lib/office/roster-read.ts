// Reading a roster spreadsheet: the usual column names, one row into player and roster fields,
// with a plain-language problem for every cell that can't be used. Pure: the import plan
// (rosters.ts) matches the rows to players already in the league.
import { parseCsv } from './csv';
import { readDay } from './parse';

export type RosterField =
  | 'number' | 'firstName' | 'lastName' | 'name' | 'position' | 'shoots' | 'birthdate' | 'hometown' | 'height' | 'weight' | 'status' | 'letter'
  | 'rookie';

// header (lower case, letters and digits only) → field
const HEADERS: Record<string, RosterField> = {
  '': 'number', number: 'number', no: 'number', num: 'number', jersey: 'number', jerseyno: 'number', jerseynumber: 'number', sweater: 'number',
  firstname: 'firstName', first: 'firstName', givenname: 'firstName',
  lastname: 'lastName', last: 'lastName', surname: 'lastName', familyname: 'lastName',
  name: 'name', player: 'name', playername: 'name', fullname: 'name',
  position: 'position', pos: 'position',
  shoots: 'shoots', shot: 'shoots', catches: 'shoots', hand: 'shoots', handedness: 'shoots', shootscatches: 'shoots',
  birthdate: 'birthdate', dob: 'birthdate', dateofbirth: 'birthdate', born: 'birthdate', birthday: 'birthdate',
  hometown: 'hometown', city: 'hometown', from: 'hometown',
  height: 'height', ht: 'height', weight: 'weight', wt: 'weight', weightlbs: 'weight',
  status: 'status',
  letter: 'letter', captain: 'letter', ca: 'letter',
  rookie: 'rookie', rk: 'rookie',
};
// a rookie cell: yes or no (blank: unchanged)
const YES = new Set(['YES', 'Y', 'X', '1', 'TRUE', 'R', 'ROOKIE']);
const NO = new Set(['NO', 'N', '0', 'FALSE', '-']);

const POSITIONS: Record<string, string> = {
  C: 'C', CENTER: 'C', CENTRE: 'C', LW: 'LW', LEFTWING: 'LW', RW: 'RW', RIGHTWING: 'RW', F: 'F', FWD: 'F', FORWARD: 'F', W: 'F', WING: 'F',
  D: 'D', DEF: 'D', DEFENCE: 'D', DEFENSE: 'D', DEFENCEMAN: 'D', DEFENSEMAN: 'D', LD: 'D', RD: 'D', G: 'G', GOALIE: 'G', GOALTENDER: 'G', GK: 'G',
};
const STATUSES: Record<string, string> = {
  ACTIVE: 'active', AP: 'ap', AFFILIATE: 'ap', INJURED: 'injured', IR: 'injured', SUSPENDED: 'suspended', INACTIVE: 'inactive', RELEASED: 'released',
};

export interface RowFields {
  firstName?: string;
  lastName?: string;
  number?: string;
  position?: string;
  shoots?: string;
  birthdate?: string;
  hometown?: string;
  height?: string;
  weight?: number;
  status?: string;
  letter?: 'C' | 'A';
  /** Rookie this season; undefined leaves it as it is. */
  rookie?: boolean;
}

/** The field a column heading means, or null. "#" and an empty heading are the number. */
export function fieldForHeader(h: string): RosterField | null {
  const k = h.trim().toLowerCase();
  return HEADERS[k === '#' ? '' : k.replace(/[^a-z0-9]/g, '')] ?? null;
}

/** One spreadsheet row → the fields it gives (only those with something in them) and problems. */
export function readRosterRow(raw: Partial<Record<RosterField, string>>): { f: RowFields; problems: string[] } {
  const f: RowFields = {};
  const problems: string[] = [];
  const name = raw.name?.trim();
  if (name && !(raw.firstName && raw.lastName)) {
    if (name.includes(',')) {
      const [l, ...r] = name.split(',');
      f.lastName = l.trim();
      f.firstName = r.join(',').trim();
    } else {
      const parts = name.split(/\s+/);
      f.firstName = parts[0];
      f.lastName = parts.slice(1).join(' ');
    }
  }
  if (raw.firstName) f.firstName = raw.firstName.trim();
  if (raw.lastName) f.lastName = raw.lastName.trim();
  if (raw.number) {
    const n = raw.number.replace(/^#/, '').trim();
    // "00" and "0" are different numbers
    if (/^\d{1,2}$/.test(n)) f.number = n;
    else problems.push(`number "${raw.number}" isn't a sweater number`);
  }
  if (raw.position) {
    const p = POSITIONS[raw.position.toUpperCase().replace(/[^A-Z]/g, '')];
    if (p) f.position = p;
    else problems.push(`position "${raw.position}" isn't one of C, LW, RW, F, D, G`);
  }
  if (raw.shoots) {
    const c = raw.shoots.trim().toUpperCase()[0];
    if (c === 'L' || c === 'R') f.shoots = c;
    else problems.push(`shoots "${raw.shoots}" isn't L or R`);
  }
  if (raw.birthdate) {
    const d = readDay(raw.birthdate);
    if (d) f.birthdate = d;
    else problems.push(`birthdate "${raw.birthdate}" wasn't understood (write it as 2008-03-14)`);
  }
  if (raw.hometown) f.hometown = raw.hometown.trim().slice(0, 80);
  if (raw.height) f.height = raw.height.trim().slice(0, 12);
  if (raw.weight) {
    const w = Number(String(raw.weight).replace(/\s*(lbs?|pounds)\.?$/i, ''));
    if (w > 0 && w < 500) f.weight = Math.round(w);
    else problems.push(`weight "${raw.weight}" isn't a number of pounds`);
  }
  if (raw.status) {
    const s = STATUSES[raw.status.toUpperCase().replace(/[^A-Z]/g, '')];
    if (s) f.status = s;
    else problems.push(`status "${raw.status}" isn't active, AP, injured, suspended, inactive or released`);
  }
  if (raw.letter) {
    const l = raw.letter.trim().toUpperCase();
    if (l === 'C' || l === 'A') f.letter = l;
    else if (l) problems.push(`letter "${raw.letter}" isn't C or A`);
  }
  if (raw.rookie && raw.rookie.trim()) {
    const v = raw.rookie.trim().toUpperCase();
    if (YES.has(v)) f.rookie = true;
    else if (NO.has(v)) f.rookie = false;
    else problems.push(`rookie "${raw.rookie}" isn't yes or no`);
  }
  return { f, problems };
}

export interface SheetRow {
  line: number;
  raw: Partial<Record<RosterField, string>>;
}

/** A roster sheet's rows, by field, or what's wrong with its headings. */
export function readRosterSheet(text: string): { rows: SheetRow[]; ignored: string[] } | { error: string } {
  const rows = parseCsv(text);
  if (!rows.length) return { error: 'The file is empty.' };
  const fields = rows[0].map(fieldForHeader);
  const ignored = rows[0].filter((h, i) => !fields[i] && h.trim());
  if (!fields.includes('lastName') && !fields.includes('name')) {
    return {
      error: `No column for the players' names was found. The first row needs headings such as "First name" and "Last name" (or "Name"). It has: ${rows[0].filter(h => h.trim()).join(', ') || 'nothing'}.`,
    };
  }
  return {
    ignored,
    rows: rows.slice(1).map((cells, i) => {
      const raw: Partial<Record<RosterField, string>> = {};
      fields.forEach((k, j) => {
        if (k && cells[j] != null && String(cells[j]).trim() !== '' && !raw[k]) raw[k] = String(cells[j]).trim();
      });
      return { line: i + 2, raw };
    }),
  };
}

/** Columns of the roster export, which the import reads back. */
export const ROSTER_EXPORT_HEADER = ['#', 'First name', 'Last name', 'Position', 'Shoots', 'Birthdate', 'Hometown', 'Height', 'Weight', 'Status', 'Letter', 'Rookie'];
