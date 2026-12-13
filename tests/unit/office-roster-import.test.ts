import { describe, expect, it } from 'vitest';
import { readRosterSheet } from '@/lib/office/roster-read';
import { planRosterImport, type ImportContext } from '@/lib/office/rosters';

const player = (id: number, firstName: string, lastName: string, birthdate: string | null = null) => ({
  id, firstName, lastName, birthdate, position: 'C', shoots: 'L', hometown: null, height: null, weight: null,
});

describe('readRosterSheet', () => {
  it('maps headings to fields and lists the ones it ignores', () => {
    const r = readRosterSheet('#,First name,Last name,Pos,Favourite food\n17,Alex,Martin,C,Pizza');
    expect('error' in r).toBe(false);
    if ('error' in r) return;
    expect(r.ignored).toEqual(['Favourite food']);
    expect(r.rows[0]).toMatchObject({ line: 2, raw: { number: '17', firstName: 'Alex', lastName: 'Martin', position: 'C' } });
  });
  it('explains a sheet without names', () => {
    const r = readRosterSheet('Number,Position\n1,G');
    expect('error' in r && r.error).toMatch(/names/);
  });
});

describe('planRosterImport', () => {
  const ctx: ImportContext = {
    players: [player(1, 'Alex', 'Martin', '2008-03-14'), player(2, 'Sam', 'Lee'), player(3, 'Kim', 'Ng', '2008-06-01'), player(4, 'Jo', 'Roy', '2007-01-01')],
    onTeamEver: new Set([1, 2]),
    roster: new Map([[1, { rosterId: 11, number: '17', status: 'active', letter: null }]]),
    elsewhere: new Map([[3, 'Rapids']]),
  };
  const plan = (text: string) => {
    const sheet = readRosterSheet(text);
    if ('error' in sheet) throw new Error(sheet.error);
    return planRosterImport(sheet.rows, ctx);
  };

  it('says what happens to each row', () => {
    const rows = plan([
      '#,First name,Last name,Status,Birthdate',
      '17,Alex,Martin,,', // already there, nothing changes
      '9,Alex,Martin,,2008-03-14', // listed twice
      '22,Sam,Lee,,', // played for the team before: added back
      '5,Kim,Ng,,2008-06-01', // the same person (birthdate), on another roster: skipped
      '5,Kim,Ng,AP,2008-06-01', // listed twice
      '30,New,Kid,,', // new player
      '8,Jo,Roy,,2009-05-05', // another Jo Roy: a new player, with a note
    ].join('\n'));
    expect(rows.map(r => r.kind)).toEqual(['same', 'skip', 'add', 'skip', 'skip', 'new', 'new']);
    expect(rows[1].notes[0]).toMatch(/twice/);
    expect(rows[3].notes[0]).toMatch(/Rapids/);
    expect(rows[6].notes.join(' ')).toMatch(/Another Jo Roy/);
  });

  it('updates a number or status on the roster', () => {
    const [r] = plan('#,First name,Last name,Status\n18,Alex,Martin,injured');
    expect(r.kind).toBe('update');
    expect(r.changes).toEqual(['#17 → #18', 'Active → Injured']);
  });

  it('adds a player from another team as an affiliate, and only a sure match', () => {
    const [r] = plan('First name,Last name,Status,Birthdate\nKim,Ng,AP,2008-06-01');
    expect(r.kind).toBe('add');
    // without a birthdate the name alone could be someone else: a new player, with a note
    const [maybe] = plan('First name,Last name,Status\nKim,Ng,AP');
    expect(maybe.kind).toBe('new');
    expect(maybe.notes.join(' ')).toMatch(/Another Kim Ng/);
  });
});
