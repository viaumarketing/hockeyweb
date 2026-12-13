// Reading a prospect list from a spreadsheet: rank, name, position, shoots, birth date, hometown,
// current team, height, weight and notes, with a plain-language problem for each cell that can't be
// used (the row comes in without it). Pure: the office adds the rows (src/lib/draft/office.ts).
import { parseCsv } from '@/lib/office/csv';
import { fieldForHeader, readRosterRow, type RosterField } from '@/lib/office/roster-read';

export interface ProspectInput {
  firstName: string;
  lastName: string;
  position: string | null;
  shoots: string | null;
  birthdate: string | null;
  hometown: string | null;
  currentTeam: string | null;
  height: string | null;
  weight: number | null;
  rank: number | null;
  notes: string | null;
  /** a player of the league this prospect is */
  playerId?: number | null;
}

export interface ProspectSheetRow {
  line: number;
  prospect: ProspectInput | null;
  problems: string[];
}

type Extra = 'rank' | 'currentTeam' | 'notes';
// headings the roster reader doesn't know (lower case, letters and digits only); "#" is the rank here
const EXTRA: Record<string, Extra> = {
  '#': 'rank', rank: 'rank', ranking: 'rank', rk: 'rank', ranked: 'rank',
  currentteam: 'currentTeam', team: 'currentTeam', club: 'currentTeam', currentclub: 'currentTeam', playsfor: 'currentTeam', teamnow: 'currentTeam',
  notes: 'notes', note: 'notes', scouting: 'notes', comments: 'notes', comment: 'notes', scoutingnotes: 'notes',
};
const USED: RosterField[] = ['firstName', 'lastName', 'name', 'position', 'shoots', 'birthdate', 'hometown', 'height', 'weight'];

function fieldOf(h: string): Extra | RosterField | null {
  const k = h.trim().toLowerCase();
  const extra = EXTRA[k === '#' ? '#' : k.replace(/[^a-z0-9]/g, '')];
  if (extra) return extra;
  const f = fieldForHeader(h);
  return f && USED.includes(f) ? f : null;
}

const cut = (v: string | undefined, max: number) => (v ? v.trim().slice(0, max) || null : null);

/** One row of a prospect sheet (fields by name) → the prospect, or null without a full name, and problems. */
export function readProspectRow(raw: Partial<Record<Extra | RosterField, string>>): { prospect: ProspectInput | null; problems: string[] } {
  const roster: Partial<Record<RosterField, string>> = {};
  for (const k of USED) if (raw[k]) roster[k] = raw[k];
  const { f, problems } = readRosterRow(roster);
  let rank: number | null = null;
  if (raw.rank) {
    const n = Number(raw.rank.replace(/^#/, '').trim());
    if (Number.isInteger(n) && n > 0 && n < 100_000) rank = n;
    else problems.push(`rank "${raw.rank}" isn't a number`);
  }
  if (!f.firstName || !f.lastName) return { prospect: null, problems: [...problems, 'no first and last name'] };
  return {
    prospect: {
      firstName: f.firstName.slice(0, 60), lastName: f.lastName.slice(0, 60), position: f.position ?? null, shoots: f.shoots ?? null,
      birthdate: f.birthdate ?? null, hometown: f.hometown ?? null, currentTeam: cut(raw.currentTeam, 80), height: f.height ?? null,
      weight: f.weight ?? null, rank, notes: cut(raw.notes, 500),
    },
    problems,
  };
}

/** A prospect sheet's rows, or what's wrong with its headings. */
export function readProspectSheet(text: string): { rows: ProspectSheetRow[]; ignored: string[] } | { error: string } {
  const rows = parseCsv(text);
  if (!rows.length) return { error: 'The list is empty. Paste the rows, or choose a CSV file.' };
  const fields = rows[0].map(fieldOf);
  const ignored = rows[0].filter((h, i) => !fields[i] && h.trim());
  if (!fields.includes('lastName') && !fields.includes('name')) {
    return {
      error: `No column for the names was found. The first row needs headings such as "First name" and "Last name" (or "Name"). It has: ${rows[0].filter(h => h.trim()).join(', ') || 'nothing'}.`,
    };
  }
  return {
    ignored,
    rows: rows.slice(1).map((cells, i) => {
      const raw: Partial<Record<Extra | RosterField, string>> = {};
      fields.forEach((k, j) => {
        if (k && cells[j] != null && String(cells[j]).trim() !== '' && !raw[k]) raw[k] = String(cells[j]).trim();
      });
      return { line: i + 2, ...readProspectRow(raw) };
    }),
  };
}
