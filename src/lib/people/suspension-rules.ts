// Automatic suspensions (suspension_rules), the pure part: which rules a penalty matches, where it
// falls among the player's matching penalties of the season, what the count brings, the one rule
// that applies when several match, and each rule in a plain sentence. auto-suspensions.ts loads the
// rows, makes the suspensions and tells the office.

export type RuleKind = 'games' | 'indefinite';

export interface SuspensionRuleLike {
  id: number;
  name: string;
  /** the penalty length (penalty_classes) it counts; empty: any length */
  penaltyClassId: number | null;
  /** the infraction it counts, by name; empty: any infraction */
  infraction: string | null;
  /** the count'th matching penalty of a season brings the first suspension */
  count: number;
  kind: string;
  games: number;
  /** more games for each matching penalty past the count */
  stepUp: number;
  /** the suspension waits for the office (status pending) */
  review: boolean;
  sortOrder?: number;
}

/** A recorded penalty, with what orders it in the season: its game's date, time and id, then the period and time. */
export interface PenaltyFacts {
  id: number;
  playerId: number | null;
  penaltyClassId: number | null;
  infraction: string | null;
  gameId: number;
  date: string;
  time: string | null;
  period: number;
  elapsed: number;
}

export interface RuleOutcome {
  kind: RuleKind;
  /** games kind: how many; indefinite: null */
  games: number | null;
}

export interface AppliedRule<R extends SuspensionRuleLike = SuspensionRuleLike> extends RuleOutcome {
  rule: R;
  /** the penalty is the player's nth matching one this season */
  n: number;
}

export const MAX_RULE_COUNT = 50;
export const MAX_RULE_GAMES = 99;
export const MAX_RULE_STEP = 20;

export const isRuleKind = (k: unknown): k is RuleKind => k === 'games' || k === 'indefinite';

const norm = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** A rule counts something: a length, an infraction, or both. */
export const ruleCountsSomething = (r: Pick<SuspensionRuleLike, 'penaltyClassId' | 'infraction'>) => !!r.penaltyClassId || !!norm(r.infraction);

/** Does the penalty match the rule? Its length, its infraction (by name, any case), or both when the rule gives both. */
export function ruleMatches(rule: Pick<SuspensionRuleLike, 'penaltyClassId' | 'infraction'>, p: Pick<PenaltyFacts, 'penaltyClassId' | 'infraction'>): boolean {
  if (!ruleCountsSomething(rule)) return false;
  if (rule.penaltyClassId && p.penaltyClassId !== rule.penaltyClassId) return false;
  if (norm(rule.infraction) && norm(p.infraction) !== norm(rule.infraction)) return false;
  return true;
}

/** Season order: game day, puck drop, game, then period and time in the period. */
export function penaltyOrder(a: PenaltyFacts, b: PenaltyFacts): number {
  return a.date.localeCompare(b.date) || String(a.time ?? '').localeCompare(String(b.time ?? '')) || a.gameId - b.gameId
    || a.period - b.period || a.elapsed - b.elapsed || a.id - b.id;
}

/**
 * Where the penalty falls among the player's penalties of the season that match the rule (1: the
 * first), or 0 when it doesn't match. season: the player's penalties in the season's final games.
 */
export function nthMatching(rule: SuspensionRuleLike, penalty: PenaltyFacts, season: PenaltyFacts[]): number {
  if (!penalty.playerId || !ruleMatches(rule, penalty)) return 0;
  const mine = season.filter(p => p.playerId === penalty.playerId && ruleMatches(rule, p));
  if (!mine.some(p => p.id === penalty.id)) mine.push(penalty);
  mine.sort(penaltyOrder);
  return mine.findIndex(p => p.id === penalty.id) + 1;
}

/** What the rule gives the nth matching penalty: nothing short of its count, then games plus stepUp for each one past it. */
export function ruleOutcome(rule: Pick<SuspensionRuleLike, 'count' | 'kind' | 'games' | 'stepUp'>, n: number): RuleOutcome | null {
  const count = Math.max(1, rule.count || 1);
  if (n < count) return null;
  if (rule.kind === 'indefinite') return { kind: 'indefinite', games: null };
  const games = Math.max(1, rule.games || 1) + (n - count) * Math.max(0, rule.stepUp || 0);
  return { kind: 'games', games: Math.min(MAX_RULE_GAMES, games) };
}

/** Of two outcomes, the heavier: until the office ends it beats any number of games. */
const weight = (o: RuleOutcome) => (o.kind === 'indefinite' ? Number.POSITIVE_INFINITY : o.games ?? 0);

/**
 * The rule that applies to a penalty: of the rules it matches whose count it reaches, the one
 * giving the most games (until the office ends it first; level: the rule listed first). Null: none.
 */
export function pickRule<R extends SuspensionRuleLike>(penalty: PenaltyFacts, rules: R[], season: PenaltyFacts[]): AppliedRule<R> | null {
  let best: AppliedRule<R> | null = null;
  const order = (r: R) => [r.sortOrder ?? 0, r.id];
  for (const rule of rules) {
    const n = nthMatching(rule, penalty, season);
    const out = n ? ruleOutcome(rule, n) : null;
    if (!out) continue;
    const better = !best || weight(out) > weight(best)
      || (weight(out) === weight(best) && (order(rule)[0] - order(best.rule)[0] || order(rule)[1] - order(best.rule)[1]) < 0);
    if (better) best = { rule, n, ...out };
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// In words
// ---------------------------------------------------------------------------------------------

/** 1st, 2nd, 3rd, 4th, 11th, 21st... */
export function ordinal(n: number): string {
  const t = n % 100;
  const s = t >= 11 && t <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${s}`;
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (n: number) => WORDS[n] ?? String(n);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// "an 8th", "an 11th", "an 18th", "an 80th"; "an instigator penalty"
const article = (word: string) => (/^(8\d*|11|18)\D/.test(word) || /^[aeiou]/i.test(word) ? 'An' : 'A');

/**
 * What a rule counts, in words: "fighting major", "game misconduct for abuse of officials",
 * "match penalty", "fighting penalty". className: the name of the rule's penalty length.
 */
export function ruleWhat(rule: Pick<SuspensionRuleLike, 'infraction' | 'penaltyClassId'>, className: string | null | undefined): string {
  const inf = norm(rule.infraction);
  const cls = rule.penaltyClassId ? norm(className) || 'penalty' : '';
  if (inf && cls) return inf.includes(' ') ? `${cls} for ${inf}` : `${inf} ${cls}`;
  if (cls) return cls;
  if (!inf) return 'penalty';
  return /\b(penalty|misconduct|major|minor)$/.test(inf) ? inf : `${inf} penalty`;
}

/** The length of a suspension a rule gives: "1 game", "until the office ends it". */
export function lengthWords(o: RuleOutcome): string {
  return o.kind === 'indefinite' ? 'until the office ends it' : plural(o.games ?? 0, 'game');
}

/**
 * A rule in a sentence: "A 3rd fighting major in a season: 1 game, one more for each after it",
 * "A match penalty: until the office ends it".
 */
export function ruleSentence(rule: Pick<SuspensionRuleLike, 'infraction' | 'penaltyClassId' | 'count' | 'kind' | 'games' | 'stepUp'>, className: string | null | undefined): string {
  const what = ruleWhat(rule, className);
  const count = Math.max(1, rule.count || 1);
  const subject = count === 1 ? `${article(what)} ${what}` : `${article(ordinal(count))} ${ordinal(count)} ${what} in a season`;
  if (rule.kind === 'indefinite') return `${subject}: until the office ends it`;
  const step = Math.max(0, rule.stepUp || 0);
  const length = plural(Math.max(1, rule.games || 1), 'game');
  if (count === 1) return step ? `${subject}: ${length}, ${inWords(step)} more for each one after it in a season` : `${subject}: ${length}`;
  return `${subject}: ${length}, ${step ? `${inWords(step)} more for each after it` : 'the same for each after it'}`;
}
