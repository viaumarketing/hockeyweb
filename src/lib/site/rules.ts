// The league's rules in plain words, for the about page and the public API's docs.
import type { ResolvedSettings } from '@/lib/hockey/settings';

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const word = (n: number) => NUMBER_WORDS[n] ?? String(n);
const pts = (n: number) => (n === 1 ? '1 point' : `${n} points`);

/** How a game is played: periods, then overtime and a shootout (or a tie), and playoff overtime. */
export function gameFormat(p: ResolvedSettings['periods']): string[] {
  const out = [`Games are ${word(p.count)} ${p.minutes}-minute ${p.count === 1 ? 'period' : 'periods'}.`];
  if (p.otMinutes > 0) out.push(`A game tied after regulation goes to ${p.otMinutes} minutes of sudden-death overtime${p.shootout ? ', then a shootout' : ' and can end in a tie'}.`);
  else out.push(p.shootout ? 'A game tied after regulation is decided by a shootout.' : 'A game tied after regulation ends in a tie.');
  if (p.playoffOtMinutes > 0) out.push(`In the playoffs, overtime is ${p.playoffOtMinutes}-minute periods until someone scores.`);
  return out;
}

/** What each result is worth in the standings. */
export function pointSystem(points: ResolvedSettings['points'], p: ResolvedSettings['periods']): { label: string; value: string }[] {
  const rows = [{ label: 'Win', value: pts(points.win) }];
  if (p.otMinutes > 0) rows.push({ label: 'Overtime loss', value: pts(points.otl) });
  if (p.shootout) rows.push({ label: 'Shootout loss', value: pts(points.sol) });
  if (!p.shootout) rows.push({ label: 'Tie', value: pts(points.tie) });
  rows.push({ label: 'Regulation loss', value: pts(0) });
  return rows;
}
