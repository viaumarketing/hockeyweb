'use server';
// Rules & standings: the league's points system, periods, standings order and other game rules
// (kept in leagues.settings), and its penalty lengths and infractions.
import { and, count, eq, ne, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import type { LeagueSettings } from '@/db/schema/types';
import { gameEvents, leagues, penaltyClasses, penaltyLinks, penaltyTypes } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { env } from '@/lib/env';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { DEFAULT_CLASSES, DEFAULT_TYPES, linkWords } from '@/lib/hockey/penalties';
import { hasRosterLimits, resolveRosterLimits } from '@/lib/hockey/roster-rules';
import { resolveSettings, type ResolvedSettings } from '@/lib/hockey/settings';
import { tiebreakerKeys } from '@/lib/hockey/standings';
import { adminOffice, audited, idOf } from '@/lib/people/context';
import { refuse } from '@/lib/people/forms';
import { applyRules, cleanTiebreakers, type RulesPatch } from '@/lib/people/rules';

/** A whole number typed in a form, with messages that name the field. */
const whole = (label: string, min: number, max: number) =>
  z.string().trim().min(1, `${label} is required`).transform(Number).pipe(
    z.number({ message: `${label} must be a number` }).int(`${label} must be a whole number`)
      .min(min, `${label}: at least ${min}`).max(max, `${label}: at most ${max}`),
  );

/** A whole number, or blank for none. */
const optWhole = (label: string, min: number, max: number) =>
  z.union([z.literal(''), whole(label, min, max)]).optional().transform(v => (v === '' || v === undefined ? null : v));

const rulesSchema = z.object({
  win: whole('Points for a win', 0, 10),
  otl: whole('Points for an overtime loss', 0, 10),
  sol: whole('Points for a shootout loss', 0, 10),
  tie: whole('Points for a tie', 0, 10),
  periodCount: whole('Periods', 1, 4),
  periodMinutes: whole('Period length', 1, 30),
  otMinutes: whole('Overtime length', 0, 30),
  playoffOtMinutes: whole('Playoff overtime length', 1, 30),
  shootout: f.bool(),
  tiebreakers: z.union([z.string(), z.array(z.string())]).optional()
    .transform(v => cleanTiebreakers(v == null ? [] : Array.isArray(v) ? v : [v])),
  clinch: f.bool(),
  reviewMinutes: whole('Review threshold', 1, 60),
  apGameLimit: z.union([z.literal(''), whole('AP game limit', 1, 200)]).optional().transform(v => (v === '' || v === undefined ? null : v)),
  recapMode: z.enum(['draft', 'publish', 'off'], { message: 'Choose what happens to recaps' }),
  recapWriter: z.enum(['template', 'claude'], { message: 'Choose who writes recaps' }),
  defaultGameTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a time'),
  // roster limits (settings.roster): blank, no limit
  maxPlayers: optWhole('Players on a roster', 1, 200),
  maxGoalies: optWhole('Goalies on a roster', 1, 50),
  maxOverage: optWhole('Overage players', 0, 200),
  overageAge: optWhole('Overage age', 5, 99),
  maxImports: optWhole('Import players', 0, 200),
  maxDressedSkaters: optWhole('Skaters dressed', 1, 60),
  maxDressedGoalies: optWhole('Goalies dressed', 1, 10),
  rosterEnforce: z.enum(['warn', 'block'], { message: 'Choose what happens when a team goes over' }).optional().default('warn'),
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a save changes, in words, for the message after it. */
function changes(before: ResolvedSettings, after: ResolvedSettings): string[] {
  const out: string[] = [];
  if (!same(before.points, after.points)) out.push('points');
  if (!same(before.periods, after.periods)) out.push('periods');
  if (!same(tiebreakerKeys(before), tiebreakerKeys(after))) out.push('standings order');
  if (before.clinch.show !== after.clinch.show) out.push('clinch marks');
  if (before.reviewMinutes !== after.reviewMinutes) out.push('review threshold');
  if (before.apGameLimit !== after.apGameLimit) out.push('AP game limit');
  if (!same(before.recaps, after.recaps)) out.push('recaps');
  if (before.defaultGameTime !== after.defaultGameTime) out.push('default game time');
  if (!same(before.roster, after.roster)) out.push('roster limits');
  return out;
}

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

export async function saveRules(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const p = parseForm(rulesSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  if (!d.tiebreakers.length) return refuse(fd, 'Keep at least one item to rank the standings by.', 'tiebreakers');
  if (d.recapWriter === 'claude' && !env.anthropicApiKey) {
    return refuse(fd, 'Claude can’t write recaps on this platform yet: it has no Anthropic API key. Keep the template for now.', 'recapWriter');
  }
  if (d.maxOverage !== null && d.overageAge === null) {
    return refuse(fd, 'Enter the overage age too: the overage limit counts the players that age or older.', 'overageAge');
  }
  // only the limits set are stored; none set and the usual warning: nothing stored
  const roster: NonNullable<LeagueSettings['roster']> = {};
  for (const k of ['maxPlayers', 'maxGoalies', 'maxOverage', 'overageAge', 'maxImports', 'maxDressedSkaters', 'maxDressedGoalies'] as const) {
    if (d[k] !== null) roster[k] = d[k];
  }
  if (d.rosterEnforce === 'block') roster.enforce = 'block';
  const patch: RulesPatch = {
    points: { win: d.win, otl: d.otl, sol: d.sol, tie: d.tie },
    periods: { count: d.periodCount, minutes: d.periodMinutes, otMinutes: d.otMinutes, playoffOtMinutes: d.playoffOtMinutes, shootout: d.shootout },
    tiebreakers: d.tiebreakers,
    clinch: { show: d.clinch },
    apGameLimit: d.apGameLimit,
    reviewMinutes: d.reviewMinutes,
    recaps: { mode: d.recapMode, writer: d.recapWriter },
    defaultGameTime: d.defaultGameTime,
  };

  const changed = await audited(o, 'rules', async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const next = applyRules(row?.settings, patch);
    if (Object.keys(roster).length) next.roster = roster;
    else delete next.roster;
    const what = changes(resolveSettings(row?.settings), resolveSettings(next));
    if (what.length || !same(row?.settings ?? {}, next)) await tx.update(leagues).set({ settings: next }).where(eq(leagues.id, o.league.id));
    return what;
  });
  if (!changed.length) return { ok: true, message: 'Nothing changed: the rules are as they were.' };
  invalidateLeague(o.league.id);
  refresh();
  const s = list(changed);
  const after = changed.includes('points') || changed.includes('standings order') ? ' The standings use them now.'
    : !changed.includes('roster limits') ? ''
      : hasRosterLimits(resolveRosterLimits(roster)) ? ' Roster pages and the dashboard check them now.' : ' Teams have no roster limits now.';
  return { ok: true, message: `Saved the ${s}.${after}` };
}

// ---------------------------------------------------------------------------------------------
// Penalty lengths (classes) and infractions (types)
// ---------------------------------------------------------------------------------------------

const classSchema = z.object({
  name: f.required('A name', 40),
  minutes: whole('Minutes', 0, 60),
  powerPlay: f.bool(),
  review: f.bool(),
  active: f.bool(),
});

export async function saveClass(slug: string, id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const p = parseForm(classSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  const leagueId = o.league.id;
  const clash = await db.select({ id: penaltyClasses.id }).from(penaltyClasses)
    .where(and(eq(penaltyClasses.leagueId, leagueId), sql`lower(${penaltyClasses.name}) = lower(${d.name})`, id ? ne(penaltyClasses.id, id) : undefined)).limit(1);
  if (clash.length) return refuse(fd, `There is already a length called “${d.name}”.`, 'name');
  const values = { name: d.name, minutes: d.minutes, powerPlay: d.powerPlay, review: d.review, active: id ? d.active : true };
  const ok = await audited(o, 'penalty lengths', async tx => {
    if (!id) {
      await tx.insert(penaltyClasses).values({ leagueId, ...values });
      return true;
    }
    const r = await tx.update(penaltyClasses).set(values).where(and(eq(penaltyClasses.id, id), eq(penaltyClasses.leagueId, leagueId))).returning({ id: penaltyClasses.id });
    return r.length > 0;
  });
  if (!ok) return refuse(fd, 'That length is no longer in this league.');
  invalidateLeague(leagueId);
  refresh();
  return { ok: true, message: id ? `Saved “${d.name}”.` : `Added “${d.name}” (${d.minutes} min).` };
}

export async function deleteClass(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/rules/penalties`;
  const leagueId = o.league.id;
  const cid = idOf(id);
  const [cls] = cid ? await db.select().from(penaltyClasses).where(and(eq(penaltyClasses.id, cid), eq(penaltyClasses.leagueId, leagueId))).limit(1) : [];
  if (!cls) redirect(withFlash(back, { err: 'That length is no longer in this league.' }));
  const [{ n }] = await db.select({ n: count() }).from(gameEvents).where(and(eq(gameEvents.leagueId, leagueId), eq(gameEvents.penaltyClassId, cls.id)));
  if (n > 0) redirect(withFlash(back, { err: `“${cls.name}” is on ${n} recorded penalt${n === 1 ? 'y' : 'ies'}, so it stays. Untick “In use” to hide it from scorekeepers.` }));
  await audited(o, 'penalty lengths', tx => tx.delete(penaltyClasses).where(and(eq(penaltyClasses.id, cls.id), eq(penaltyClasses.leagueId, leagueId))));
  invalidateLeague(leagueId);
  redirect(withFlash(back, { ok: `Deleted “${cls.name}”.` }));
}

const typeSchema = z.object({
  name: f.required('A name', 80),
  classId: f.optInt(1),
  review: f.bool(),
  active: f.bool(),
});

export async function saveType(slug: string, id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const p = parseForm(typeSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  const leagueId = o.league.id;
  if (d.classId) {
    const [c] = await db.select({ id: penaltyClasses.id }).from(penaltyClasses)
      .where(and(eq(penaltyClasses.id, d.classId), eq(penaltyClasses.leagueId, leagueId))).limit(1);
    if (!c) return refuse(fd, 'Pick one of this league’s penalty lengths.', 'classId');
  }
  const clash = await db.select({ id: penaltyTypes.id }).from(penaltyTypes)
    .where(and(eq(penaltyTypes.leagueId, leagueId), sql`lower(${penaltyTypes.name}) = lower(${d.name})`, id ? ne(penaltyTypes.id, id) : undefined)).limit(1);
  if (clash.length) return refuse(fd, `“${d.name}” is already on the list.`, 'name');
  const values = { name: d.name, classId: d.classId, review: d.review, active: id ? d.active : true };
  const ok = await audited(o, 'infractions', async tx => {
    if (!id) {
      await tx.insert(penaltyTypes).values({ leagueId, ...values });
      return true;
    }
    const r = await tx.update(penaltyTypes).set(values).where(and(eq(penaltyTypes.id, id), eq(penaltyTypes.leagueId, leagueId))).returning({ id: penaltyTypes.id });
    return r.length > 0;
  });
  if (!ok) return refuse(fd, 'That infraction is no longer in this league.');
  invalidateLeague(leagueId);
  refresh();
  return { ok: true, message: id ? `Saved “${d.name}”.` : `Added “${d.name}”.` };
}

export async function deleteType(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/rules/penalties`;
  const leagueId = o.league.id;
  const tid = idOf(id);
  const [t] = tid ? await db.select().from(penaltyTypes).where(and(eq(penaltyTypes.id, tid), eq(penaltyTypes.leagueId, leagueId))).limit(1) : [];
  if (!t) redirect(withFlash(back, { err: 'That infraction is no longer in this league.' }));
  const [{ n }] = await db.select({ n: count() }).from(gameEvents)
    .where(and(eq(gameEvents.leagueId, leagueId), eq(gameEvents.type, 'penalty'), sql`lower(${gameEvents.infraction}) = lower(${t.name})`));
  if (n > 0) redirect(withFlash(back, { err: `“${t.name}” was called ${n} time${n === 1 ? '' : 's'}, so it stays. Untick “In use” to hide it from scorekeepers.` }));
  await audited(o, 'infractions', tx => tx.delete(penaltyTypes).where(and(eq(penaltyTypes.id, t.id), eq(penaltyTypes.leagueId, leagueId))));
  invalidateLeague(leagueId);
  redirect(withFlash(back, { ok: `Deleted “${t.name}”.` }));
}

// ---- Penalties that come together ----

const linkSchema = z.object({
  typeId: f.optInt(1),
  classId: f.optInt(1),
  addClassId: f.optInt(1),
  addTypeId: f.optInt(1),
});

/** Connect two penalties: when the first is called, the console adds the second (a fighting major's game misconduct). */
export async function saveLink(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const p = parseForm(linkSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  const leagueId = o.league.id;
  if (!d.addClassId) return refuse(fd, 'Pick the length of the penalty that comes with it.', 'addClassId');
  if (!d.typeId && !d.classId) return refuse(fd, 'Pick the infraction, the length or both.', 'typeId');
  const [classes, types, existing] = await Promise.all([
    db.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId)),
    db.select().from(penaltyTypes).where(eq(penaltyTypes.leagueId, leagueId)),
    db.select().from(penaltyLinks).where(eq(penaltyLinks.leagueId, leagueId)),
  ]);
  const cls = (id: number) => classes.find(c => c.id === id);
  const typ = (id: number) => types.find(t => t.id === id);
  if ((d.classId && !cls(d.classId)) || !cls(d.addClassId)) return refuse(fd, 'Pick one of this league’s penalty lengths.', 'addClassId');
  if ((d.typeId && !typ(d.typeId)) || (d.addTypeId && !typ(d.addTypeId))) return refuse(fd, 'Pick one of this league’s infractions.', 'typeId');
  if (d.classId === d.addClassId && (!d.addTypeId || d.addTypeId === d.typeId)) {
    return refuse(fd, 'A penalty can’t come with itself. Pick another length for the one it comes with.', 'addClassId');
  }
  const link = { typeId: d.typeId, classId: d.classId, addClassId: d.addClassId, addTypeId: d.addTypeId };
  if (existing.some(l => l.typeId === link.typeId && l.classId === link.classId && l.addClassId === link.addClassId && l.addTypeId === link.addTypeId)) {
    return refuse(fd, 'Those penalties are already connected.');
  }
  if (existing.length >= 50) return refuse(fd, 'A league connects at most 50 penalties.');
  await audited(o, 'connected penalties', tx => tx.insert(penaltyLinks).values({ leagueId, ...link }));
  invalidateLeague(leagueId);
  refresh();
  const w = linkWords(link, cls, typ);
  return { ok: true, message: `Connected: ${w.when} also gives ${w.gives}.` };
}

export async function deleteLink(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/rules/penalties#links`;
  const lid = idOf(id);
  const gone = lid
    ? await audited(o, 'connected penalties', tx => tx.delete(penaltyLinks).where(and(eq(penaltyLinks.id, lid), eq(penaltyLinks.leagueId, o.league.id))).returning({ id: penaltyLinks.id }))
    : [];
  if (!gone.length) redirect(withFlash(back, { err: 'Those penalties are no longer connected.' }));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: 'The penalties are no longer connected. Penalties already on game sheets stay.' }));
}

/** Adds the standard lengths and infractions the league doesn't have; changes none it has. */
export async function restoreStandardPenalties(slug: string): Promise<void> {
  const o = await adminOffice(slug);
  const leagueId = o.league.id;
  const added = await audited(o, 'penalty rules', async tx => {
    const classes = await tx.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId));
    const byName = new Map(classes.map(c => [c.name.toLowerCase(), c.id]));
    const newClasses = DEFAULT_CLASSES.filter(([name]) => !byName.has(name.toLowerCase()));
    if (newClasses.length) {
      const rows = await tx.insert(penaltyClasses)
        .values(newClasses.map(([name, minutes, powerPlay, review]) => ({ leagueId, name, minutes, powerPlay, review })))
        .returning({ id: penaltyClasses.id, name: penaltyClasses.name });
      for (const r of rows) byName.set(r.name.toLowerCase(), r.id);
    }
    const types = await tx.select({ name: penaltyTypes.name }).from(penaltyTypes).where(eq(penaltyTypes.leagueId, leagueId));
    const have = new Set(types.map(t => t.name.toLowerCase()));
    const newTypes = DEFAULT_TYPES.filter(([name]) => !have.has(name.toLowerCase()));
    if (newTypes.length) {
      await tx.insert(penaltyTypes)
        .values(newTypes.map(([name, c, review]) => ({ leagueId, name, classId: byName.get(c.toLowerCase()) ?? null, review })))
        .onConflictDoNothing();
    }
    return { classes: newClasses.length, types: newTypes.length };
  });
  const back = `${o.base}/rules/penalties`;
  if (!added.classes && !added.types) redirect(withFlash(back, { ok: 'Every standard length and infraction is already on the lists.' }));
  invalidateLeague(leagueId);
  const parts = [
    added.classes ? `${added.classes} length${added.classes === 1 ? '' : 's'}` : '',
    added.types ? `${added.types} infraction${added.types === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  redirect(withFlash(back, { ok: `Added ${parts.join(' and ')}.` }));
}
