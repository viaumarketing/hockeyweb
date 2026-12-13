// Penalty rules, per league: the lengths a penalty can get (minor, major...) and the infractions
// (tripping, hooking...) the scorekeeper picks from. The league edits both in the office.
import { asc, eq } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { penaltyClasses, penaltyLinks, penaltyTypes } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';

export type PenaltyClass = typeof penaltyClasses.$inferSelect;
export type PenaltyType = typeof penaltyTypes.$inferSelect & { cls: PenaltyClass | null };

export interface PenaltyRules {
  classes: PenaltyClass[];
  types: PenaltyType[];
  classById: Map<number, PenaltyClass>;
  typeByName: Map<string, PenaltyType>;
}

/** The parts of a recorded penalty the rules look at. */
export interface PenaltyLike {
  penaltyClassId?: number | null;
  pim?: number | null;
  infraction?: string | null;
}

// name, minutes, power play, review
export const DEFAULT_CLASSES: [string, number, boolean, boolean][] = [
  ['Minor', 2, true, false],
  ['Double minor', 4, true, false],
  ['Major', 5, true, false],
  ['Misconduct', 10, false, false],
  ['Game misconduct', 20, false, true],
  ['Match penalty', 20, false, true],
];

// name, usual length, review
export const DEFAULT_TYPES: [string, string, boolean][] = [
  ['Abuse of Officials', 'Game misconduct', true], ['Boarding', 'Minor', false], ['Charging', 'Minor', false],
  ['Checking from Behind', 'Minor', false], ['Cross-Checking', 'Minor', false], ['Delay of Game', 'Minor', false],
  ['Diving / Embellishment', 'Minor', false], ['Elbowing', 'Minor', false], ['Fighting', 'Major', false],
  ['Game Misconduct', 'Game misconduct', false], ['Head Contact', 'Minor', false], ['High-Sticking', 'Minor', false],
  ['Holding', 'Minor', false], ['Holding the Stick', 'Minor', false], ['Hooking', 'Minor', false],
  ['Instigator', 'Minor', false], ['Interference', 'Minor', false], ['Kneeing', 'Minor', false],
  ['Misconduct', 'Misconduct', false], ['Roughing', 'Minor', false], ['Slashing', 'Minor', false],
  ['Spearing', 'Major', false], ['Too Many Men', 'Minor', false], ['Tripping', 'Minor', false],
  ['Unsportsmanlike Conduct', 'Minor', false],
];

/** Give a new league the usual penalty lengths and infractions. */
export async function createDefaultPenalties(ex: Executor, leagueId: number): Promise<void> {
  const cls = await ex.insert(penaltyClasses)
    .values(DEFAULT_CLASSES.map(([name, minutes, powerPlay, review]) => ({ leagueId, name, minutes, powerPlay, review })))
    .returning({ id: penaltyClasses.id, name: penaltyClasses.name });
  const byName = new Map(cls.map(c => [c.name, c.id]));
  await ex.insert(penaltyTypes)
    .values(DEFAULT_TYPES.map(([name, c, review]) => ({ leagueId, name, classId: byName.get(c) ?? null, review })));
}

export function buildRules(classes: PenaltyClass[], rawTypes: (typeof penaltyTypes.$inferSelect)[]): PenaltyRules {
  const sortedClasses = [...classes].sort((a, b) => a.minutes - b.minutes || a.id - b.id);
  const classById = new Map(sortedClasses.map(c => [c.id, c]));
  const types = [...rawTypes]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map(t => ({ ...t, cls: (t.classId && classById.get(t.classId)) || null }));
  return { classes: sortedClasses, types, classById, typeByName: new Map(types.map(t => [t.name.toLowerCase(), t])) };
}

export function penaltyRules(leagueId: number): Promise<PenaltyRules> {
  return cached(`penalties:${leagueId}`, [scopes.league(leagueId)], async () => {
    const [classes, types] = await Promise.all([
      db.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId)).orderBy(asc(penaltyClasses.minutes), asc(penaltyClasses.id)),
      db.select().from(penaltyTypes).where(eq(penaltyTypes.leagueId, leagueId)),
    ]);
    return buildRules(classes, types);
  });
}

export type PenaltyLinkRow = typeof penaltyLinks.$inferSelect;
type LinkIds = Pick<PenaltyLinkRow, 'typeId' | 'classId' | 'addClassId' | 'addTypeId'>;

/**
 * Two connected penalties in words: when "Fighting called as a major", it also gives "Game
 * misconduct (10 min)". The lookups name a length or an infraction by id.
 */
export function linkWords(
  l: LinkIds,
  cls: (id: number) => { name: string; minutes: number } | null | undefined,
  typ: (id: number) => { name: string } | null | undefined,
): { when: string; gives: string } {
  const t = l.typeId ? typ(l.typeId)?.name ?? 'An infraction since deleted' : null;
  const c = l.classId ? cls(l.classId) : null;
  const len = c ? c.name.toLowerCase() : null;
  const when = t && len ? `${t} called as a ${len}` : t ? `${t}, at any length` : len ? `Any ${len}` : 'Any penalty';
  const ac = cls(l.addClassId);
  const at = l.addTypeId ? typ(l.addTypeId)?.name : null;
  return { when, gives: `${ac ? `${ac.name} (${ac.minutes} min)` : 'A length since deleted'}${at ? ` for ${at}` : ''}` };
}

/** Rules for code that has none loaded (and the tests): the defaults. */
export function defaultRules(): PenaltyRules {
  let id = 0;
  const classes = DEFAULT_CLASSES.map(([name, minutes, powerPlay, review]) => ({ id: ++id, leagueId: 0, name, minutes, powerPlay, review, active: true }));
  const byName = new Map(classes.map(c => [c.name, c.id]));
  const types = DEFAULT_TYPES.map(([name, c, review]) => ({ id: ++id, leagueId: 0, name, classId: byName.get(c) ?? null, review, active: true }));
  return buildRules(classes, types);
}

export function typeByName(rules: PenaltyRules, name: string | null | undefined): PenaltyType | null {
  return rules.typeByName.get(String(name || '').trim().toLowerCase()) || null;
}

/** The length a recorded penalty got. Penalties without one are matched on their minutes. */
export function classFor(rules: PenaltyRules, e: PenaltyLike | null | undefined): PenaltyClass | null {
  if (!e) return null;
  if (e.penaltyClassId && rules.classById.has(e.penaltyClassId)) return rules.classById.get(e.penaltyClassId)!;
  const pim = Number(e.pim);
  return rules.classes.find(c => c.minutes === pim && c.active) || rules.classes.find(c => c.minutes === pim) || null;
}

/** Does this penalty give the other team a power play? */
export function givesPowerPlay(rules: PenaltyRules, e: PenaltyLike): boolean {
  const c = classFor(rules, e);
  return c ? c.powerPlay : [2, 4, 5].includes(Number(e.pim));
}

/** Should the league look at this penalty for a suspension? */
export function needsReview(rules: PenaltyRules, e: PenaltyLike): boolean {
  const c = classFor(rules, e);
  const t = typeByName(rules, e.infraction);
  return !!(c?.review || t?.review);
}

/**
 * Shown next to the infraction when it isn't the length the infraction usually gets
 * ("Roughing · Major"), so the usual "Tripping" stays uncluttered.
 */
export function lengthNote(rules: PenaltyRules, e: PenaltyLike): string {
  const c = classFor(rules, e);
  if (!c) return '';
  const t = typeByName(rules, e.infraction);
  if (t && t.classId === c.id) return '';
  if (!t && rules.classes.length && c.minutes === Math.min(...rules.classes.map(x => x.minutes))) return '';
  if (String(e.infraction || '').toLowerCase() === c.name.toLowerCase()) return '';
  return c.name;
}

/** A penalty from the console or a form, made consistent: its minutes follow its length. */
export function resolvePenalty(rules: PenaltyRules, d: { infraction?: string | null; penaltyClassId?: number | null; pim?: number | null }) {
  let infraction = String(d.infraction || '').trim().slice(0, 80) || 'Penalty';
  const t = typeByName(rules, infraction);
  if (t) infraction = t.name;
  let c = d.penaltyClassId ? rules.classById.get(Number(d.penaltyClassId)) || null : null;
  if (!c && d.pim == null && t?.cls) c = t.cls;
  if (c) return { pim: c.minutes, penaltyClassId: c.id, infraction };
  const pim = Math.max(0, Math.min(25, Number(d.pim) || 2));
  const m = classFor(rules, { pim });
  return { pim, penaltyClassId: m ? m.id : null, infraction };
}
