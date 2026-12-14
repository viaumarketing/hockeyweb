'use server';
// Automatic suspension rules (suspension_rules): add, change, turn off and delete. League admins only.
// The engine that applies them is src/lib/people/auto-suspensions.ts.
import { and, eq, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { penaltyClasses, penaltyTypes, suspensionRules } from '@/db/schema';
import { withFlash, type FormState } from '@/lib/forms';
import { adminOffice, audited, idOf, type Office } from '@/lib/people/context';
import { refuse } from '@/lib/people/forms';
import { MAX_RULE_COUNT, MAX_RULE_GAMES, MAX_RULE_STEP } from '@/lib/people/suspension-rules';

const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const on = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === '1';

/** A whole number from min to max, or null (blank or not one). */
function whole(fd: FormData, k: string, min: number, max: number): number | null {
  const s = String(fd.get(k) ?? '').trim();
  if (!/^\d{1,4}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

/** The rule the form describes, or the reason it can't be saved. */
async function readRule(o: Office, fd: FormData) {
  const name = text(fd, 'name', 80);
  if (!name) return refuse(fd, 'Give the rule a name, such as “Fighting majors”.', 'name');
  let penaltyClassId: number | null = null;
  const rawClass = String(fd.get('penaltyClassId') ?? '').trim();
  if (rawClass) {
    const id = idOf(rawClass);
    const [c] = id ? await db.select({ id: penaltyClasses.id }).from(penaltyClasses)
      .where(and(eq(penaltyClasses.id, id), eq(penaltyClasses.leagueId, o.league.id))).limit(1) : [];
    if (!c) return refuse(fd, 'That penalty length was deleted. Pick another.', 'penaltyClassId');
    penaltyClassId = c.id;
  }
  let infraction: string | null = null;
  const rawInfraction = text(fd, 'infraction', 120);
  if (rawInfraction) {
    const [t] = await db.select({ name: penaltyTypes.name }).from(penaltyTypes)
      .where(and(eq(penaltyTypes.leagueId, o.league.id), sql`lower(${penaltyTypes.name}) = ${rawInfraction.toLowerCase()}`)).limit(1);
    if (!t) return refuse(fd, 'That infraction isn’t one of the league’s. Pick one from the list.', 'infraction');
    infraction = t.name;
  }
  if (!penaltyClassId && !infraction) return refuse(fd, 'Pick a penalty length, an infraction, or both.', 'penaltyClassId');
  const count = whole(fd, 'count', 1, MAX_RULE_COUNT);
  if (count == null) return refuse(fd, `Enter which one in a season brings the suspension: 1 to ${MAX_RULE_COUNT}.`, 'count');
  const indefinite = on(fd, 'indefinite');
  let games = 1, stepUp = 0;
  if (!indefinite) {
    const g = whole(fd, 'games', 1, MAX_RULE_GAMES);
    if (g == null) return refuse(fd, `Enter 1 to ${MAX_RULE_GAMES} games, or tick “Until the office ends it”.`, 'games');
    games = g;
    const blank = !String(fd.get('stepUp') ?? '').trim();
    const st = blank ? 0 : whole(fd, 'stepUp', 0, MAX_RULE_STEP);
    if (st == null) return refuse(fd, `More games for each one after that: 0 to ${MAX_RULE_STEP}.`, 'stepUp');
    stepUp = st;
  }
  return {
    ok: true as const,
    row: { name, penaltyClassId, infraction, count, kind: indefinite ? 'indefinite' : 'games', games, stepUp, review: on(fd, 'review') },
  };
}

async function ownRule(o: Office, id: unknown) {
  const rid = idOf(id);
  const [r] = rid ? await db.select().from(suspensionRules).where(and(eq(suspensionRules.id, rid), eq(suspensionRules.leagueId, o.league.id))).limit(1) : [];
  return r ?? null;
}

/** Add a rule (id null) or change one. */
export async function saveRule(slug: string, id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const r = await readRule(o, fd);
  if (!('row' in r)) return r;
  if (id == null) {
    await audited(o, 'discipline/rules', async tx => {
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${suspensionRules.sortOrder}), 0)`.mapWith(Number) }).from(suspensionRules)
        .where(eq(suspensionRules.leagueId, o.league.id));
      await tx.insert(suspensionRules).values({ leagueId: o.league.id, ...r.row, active: true, sortOrder: (last?.n ?? 0) + 1 });
    });
    refresh();
    return { ok: true, message: `Added “${r.row.name}”: games from today on can bring a suspension, and the season’s earlier penalties count toward it.` };
  }
  const rule = await ownRule(o, id);
  if (!rule) return refuse(fd, 'This rule was deleted. Add it again below.');
  await audited(o, 'discipline/rules', tx => tx.update(suspensionRules)
    .set({ ...r.row, active: on(fd, 'active'), updatedAt: new Date() })
    .where(and(eq(suspensionRules.id, rule.id), eq(suspensionRules.leagueId, o.league.id))));
  refresh();
  return { ok: true, message: `Saved “${r.row.name}”. Suspensions it made already stay as they are.` };
}

/** Turn a rule off (it stays in the list) or on again. */
export async function setRuleActive(slug: string, id: number, active: boolean): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/discipline/rules`;
  const rule = await ownRule(o, id);
  if (!rule) redirect(withFlash(back, { err: 'That rule was deleted.' }));
  await audited(o, 'discipline/rules', tx => tx.update(suspensionRules).set({ active: !!active, updatedAt: new Date() })
    .where(and(eq(suspensionRules.id, rule.id), eq(suspensionRules.leagueId, o.league.id))));
  redirect(withFlash(back, {
    ok: active ? `“${rule.name}” is on again: it applies to games made final from now on.` : `“${rule.name}” is off: it makes no more suspensions until you turn it on again.`,
  }));
}

export async function deleteRule(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/discipline/rules`;
  const rule = await ownRule(o, id);
  if (!rule) redirect(withFlash(back, { err: 'That rule was deleted already.' }));
  await audited(o, 'discipline/rules', tx => tx.delete(suspensionRules)
    .where(and(eq(suspensionRules.id, rule.id), eq(suspensionRules.leagueId, o.league.id))));
  redirect(withFlash(back, { ok: `Deleted “${rule.name}”. Suspensions it made stay.` }));
}
