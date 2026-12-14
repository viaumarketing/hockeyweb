// What the console checks before puck drop and before the game is made final: things the
// scorekeeper may have missed (no goalie dressed, a goal without a scorer...). Warnings only: the
// scorekeeper decides. Pure, so the console shows them at once and the tests run them freely.
import { dressedProblems } from './limits';
import type { ConsoleSubmission, ConsoleSuspension, RosterPlayer, Sheet, SheetLineupRules, SheetRules } from './types';

export interface Check {
  /** warn: worth a look before going on | ok: all good */
  tone: 'warn' | 'ok';
  text: string;
}

interface TeamLite {
  id: number;
  abbr: string;
}

/** Who dresses for a team: the lineup, or (no lineup yet) the active players puck drop dresses. */
export function dressedFor(sheet: Pick<Sheet, 'lineup'>, roster: RosterPlayer[], teamId: number): RosterPlayer[] {
  const lineup = sheet.lineup.filter(l => l.teamId === teamId);
  if (lineup.length) {
    return lineup.map(l => roster.find(r => r.playerId === l.playerId && r.teamId === teamId) ?? roster.find(r => r.playerId === l.playerId))
      .filter((r): r is RosterPlayer => !!r);
  }
  return roster.filter(r => r.teamId === teamId && r.status === 'active' && !r.suspended);
}

/**
 * Before puck drop, for each team: a goalie, enough skaters, the starting goalie, who is suspended,
 * the league's limits on the players dressed, and a lineup the team sent that isn't used yet.
 */
export function pregameChecks(
  sheet: Pick<Sheet, 'lineup' | 'game'>, roster: RosterPlayer[], teams: TeamLite[], starters: Record<number, number | null>,
  suspensions: ConsoleSuspension[], crew: { name: string }[],
  more: { lineup?: SheetLineupRules; submissions?: ConsoleSubmission[] } = {},
): Check[] {
  const out: Check[] = [];
  for (const t of teams) {
    const from = out.length;
    const dressed = dressedFor(sheet, roster, t.id);
    const goalies = dressed.filter(p => p.position === 'G');
    const skaters = dressed.length - goalies.length;
    if (!dressed.length) {
      out.push({ tone: 'warn', text: `${t.abbr}: nobody dressed yet.` });
      continue;
    }
    if (!goalies.length) out.push({ tone: 'warn', text: `${t.abbr}: no goalie dressed.` });
    if (skaters < 6) out.push({ tone: 'warn', text: `${t.abbr}: only ${skaters} ${skaters === 1 ? 'skater' : 'skaters'} dressed (fewer than 6).` });
    const starter = sheet.lineup.find(l => l.teamId === t.id && l.starter)?.playerId ?? starters[t.id] ?? null;
    if (goalies.length && !starter) out.push({ tone: 'warn', text: `${t.abbr}: no starting goalie picked.` });
    for (const s of suspensions.filter(x => x.teamId === t.id)) {
      const playing = s.playerId != null && sheet.lineup.some(l => l.playerId === s.playerId);
      out.push({ tone: 'warn', text: `${t.abbr}: ${s.who} is suspended (${s.note}: ${s.why})${playing ? ' but is in the lineup' : ''}.` });
    }
    for (const p of dressedProblems(more.lineup, dressed)) out.push({ tone: 'warn', text: `${t.abbr}: ${p.message}.` });
    const sent = more.submissions?.find(x => x.teamId === t.id && !x.appliedAt);
    if (sent) out.push({ tone: 'warn', text: `${t.abbr} sent its lineup (${sent.by}). Look at it in the lineup below.` });
    if (goalies.length && skaters >= 6 && starter && out.length === from) {
      out.push({ tone: 'ok', text: `${t.abbr}: ${skaters} skaters and ${goalies.length} ${goalies.length === 1 ? 'goalie' : 'goalies'} dressed.` });
    }
  }
  if (!crew.length && !sheet.game.officials) out.push({ tone: 'warn', text: 'No officials on the sheet yet.' });
  return out;
}

/** Before the game is made final: goals without a scorer, goalies, shots, periods played. */
export function finalChecks(sheet: Pick<Sheet, 'game' | 'events' | 'shots'>, rules: Pick<SheetRules, 'regulation'>, teams: TeamLite[]): Check[] {
  const out: Check[] = [];
  const g = sheet.game;
  const noScorer = sheet.events.filter(e => e.type === 'goal' && !e.playerId).length;
  if (noScorer) out.push({ tone: 'warn', text: `${noScorer} ${noScorer === 1 ? 'goal has' : 'goals have'} no scorer.` });
  for (const t of teams) {
    if (!sheet.events.some(e => e.type === 'goalie' && e.teamId === t.id && e.playerId)) out.push({ tone: 'warn', text: `${t.abbr}: no goalie recorded.` });
    if (!sheet.shots.some(s => s.teamId === t.id && s.shots > 0)) out.push({ tone: 'warn', text: `${t.abbr}: no shots recorded.` });
  }
  const played = Math.max(0, g.period || 0);
  if (played < rules.regulation) out.push({ tone: 'warn', text: `Only ${played} of ${rules.regulation} periods played.` });
  if (!out.length) out.push({ tone: 'ok', text: 'Scorers, goalies, shots and periods all look complete.' });
  return out;
}

export interface PeriodSummary {
  /** the periods played (overtimes included) */
  periods: number[];
  rows: { teamId: number; goals: number[]; shots: number[]; totalGoals: number; totalShots: number; penalties: number; pim: number }[];
}

/** Goals and shots by period, and penalties, for each team (the end-of-game summary). */
export function periodSummary(sheet: Pick<Sheet, 'game' | 'events' | 'shots'>, rules: Pick<SheetRules, 'regulation'>, teamIds: number[]): PeriodSummary {
  const last = Math.max(rules.regulation, sheet.game.period || 0, ...sheet.events.map(e => e.period), ...sheet.shots.map(s => s.period));
  const periods = Array.from({ length: last }, (_, i) => i + 1);
  return {
    periods,
    rows: teamIds.map(tid => {
      const goals = periods.map(p => sheet.events.filter(e => e.type === 'goal' && e.teamId === tid && e.period === p).length);
      const shots = periods.map(p => sheet.shots.filter(s => s.teamId === tid && s.period === p).reduce((n, s) => n + s.shots, 0));
      const pens = sheet.events.filter(e => e.type === 'penalty' && e.teamId === tid);
      return {
        teamId: tid, goals, shots, totalGoals: goals.reduce((a, b) => a + b, 0), totalShots: shots.reduce((a, b) => a + b, 0),
        penalties: pens.length, pim: pens.reduce((n, e) => n + (e.pim ?? 0), 0),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Typing a jersey number, and pasting time on ice
// ---------------------------------------------------------------------------------------------

/**
 * A jersey number being typed on the keyboard: pick it at once when no other number starts with
 * what was typed ("7" with no 70s), otherwise wait for the next digit (then take the exact number).
 */
export function jerseyMatch(typed: string, numbers: string[]): { pick: string | null; wait: boolean } {
  if (!typed) return { pick: null, wait: false };
  const exact = numbers.includes(typed) ? typed : null;
  const longer = numbers.some(n => n !== typed && n.startsWith(typed));
  if (exact && !longer) return { pick: exact, wait: false };
  return { pick: null, wait: longer || !!exact };
}

/** "18:32", "1:02:05", "18" (minutes) or "18.5" → seconds (null: not a time). */
export function parseToi(v: string): number | null {
  const s = v.trim();
  if (!s) return null;
  const parts = s.split(':');
  if (parts.length === 1) {
    const m = Number(s);
    return Number.isFinite(m) && m >= 0 && m <= 240 ? Math.round(m * 60) : null;
  }
  if (parts.length > 3 || parts.some(p => !/^\d{1,3}$/.test(p))) return null;
  const n = parts.map(Number);
  const [h, m, sec] = n.length === 3 ? n : [0, n[0], n[1]];
  if (sec > 59 || (n.length === 3 && m > 59)) return null;
  const total = h * 3600 + m * 60 + sec;
  return total <= 14_400 ? total : null;
}

/**
 * Time on ice pasted from a spreadsheet or a timekeeping app: one player per line, the jersey
 * number then the time ("12 18:32", "#12, 18:32", "12<tab>18:32").
 */
export function parseToiPaste(text: string, players: { playerId: number; number: string | null }[]): { rows: { playerId: number; seconds: number }[]; skipped: string[] } {
  const rows: { playerId: number; seconds: number }[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^#?\s*(\d{1,3})\b[\s,;:\t-]*(?:[^\d\s][^\t,;]*?[\s,;\t]+)?(\d{1,3}(?::\d{1,2}){0,2}(?:\.\d+)?)\s*$/.exec(line);
    const p = m ? players.find(x => x.number === m[1]) : undefined;
    const seconds = m ? parseToi(m[2]) : null;
    if (!m || !p || seconds == null) {
      skipped.push(line);
      continue;
    }
    const at = rows.findIndex(r => r.playerId === p.playerId);
    if (at >= 0) rows[at] = { playerId: p.playerId, seconds };
    else rows.push({ playerId: p.playerId, seconds });
  }
  return { rows, skipped };
}
