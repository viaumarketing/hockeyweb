// Spreadsheets in and out of the office: rosters, schedules and home dates. Reads what Excel,
// Numbers and Google Sheets save (quoted fields, CRLF, a byte-order mark), and writes cells a
// spreadsheet won't run as formulas.

/** Rows of cells. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = String(text || '').replace(/^﻿/, '');
  // a file saved with semicolons (Excel in many locales) when the header has more of them than commas
  const nl = s.search(/\r?\n/);
  const head = nl < 0 ? s : s.slice(0, nl);
  const sep = (head.match(/;/g)?.length || 0) > (head.match(/,/g)?.length || 0) ? ';' : head.includes('\t') && !head.includes(',') ? '\t' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

/** A header name as a key: "Home Team" → home_team. */
export const headerKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9#]+/g, '_').replace(/^_|_$/g, '');

/** Rows as objects keyed by their header (see headerKey). */
export function parseCsvObjects(text: string): Record<string, string>[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map(headerKey);
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function cell(v: unknown): string {
  if (v == null) return '';
  const s = String(v);
  // a cell starting with = + - @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return `${[header.map(cell).join(','), ...rows.map(r => r.map(cell).join(','))].join('\r\n')}\r\n`;
}
