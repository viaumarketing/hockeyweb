// Registration forms from the database: the office's list (each form's sign-ups counted and the
// money it collected), the forms on the league's site with their spots left, one form by its
// address, the spots a form has taken, and whether the league's menu shows "Register".
import 'server-only';
import { and, desc, eq, gt, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { payments, registrationForms, registrations, seasons, teams } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { getCurrentSeason, type SeasonRow } from '@/lib/leagues';
import { formState, HOLD_MS, spotsLeft } from './rules';

export type FormRow = typeof registrationForms.$inferSelect;
export type SignupRow = typeof registrations.$inferSelect;

export async function formById(leagueId: number, id: number | null | undefined, ex: Executor = db): Promise<FormRow | null> {
  if (!id || !Number.isInteger(id) || id <= 0) return null;
  const [row] = await ex.select().from(registrationForms).where(and(eq(registrationForms.id, id), eq(registrationForms.leagueId, leagueId))).limit(1);
  return row ?? null;
}

export async function formBySlug(leagueId: number, slug: string): Promise<FormRow | null> {
  const s = String(slug || '').toLowerCase();
  if (!/^[a-z0-9-]{1,60}$/.test(s)) return null;
  const [row] = await db.select().from(registrationForms).where(and(eq(registrationForms.leagueId, leagueId), eq(registrationForms.slug, s))).limit(1);
  return row ?? null;
}

/** Another form of the league with this address. */
export async function slugInUse(leagueId: number, slug: string, exceptId: number | null): Promise<boolean> {
  const rows = await db.select({ id: registrationForms.id }).from(registrationForms).where(and(
    eq(registrationForms.leagueId, leagueId), eq(registrationForms.slug, slug), exceptId ? ne(registrationForms.id, exceptId) : undefined,
  )).limit(1);
  return rows.length > 0;
}

/** Sign-ups that count against a form's capacity now: sent or approved, or paying right now (see holdsSpot). */
export async function takenSpots(formId: number, opts: { now?: Date | number; exceptId?: number | null } = {}, ex: Executor = db): Promise<number> {
  const since = new Date(new Date(opts.now ?? Date.now()).getTime() - HOLD_MS);
  const [row] = await ex.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(registrations).where(and(
    eq(registrations.formId, formId),
    opts.exceptId ? ne(registrations.id, opts.exceptId) : undefined,
    or(inArray(registrations.status, ['submitted', 'approved']), and(eq(registrations.status, 'pending_payment'), gt(registrations.updatedAt, since))),
  ));
  return row?.n ?? 0;
}

export interface OfficeForm {
  form: FormRow;
  team: { id: number; city: string; name: string } | null;
  season: { id: number; name: string } | null;
  counts: Record<string, number>;
  /** money in, less refunds, in the form's currency (cents) */
  collected: number;
  refunded: number;
}

/** Every form of the league, newest first, with its sign-ups counted by status and its money. */
export async function officeForms(leagueId: number): Promise<OfficeForm[]> {
  const forms = await db.select().from(registrationForms).where(eq(registrationForms.leagueId, leagueId)).orderBy(desc(registrationForms.createdAt), desc(registrationForms.id));
  if (!forms.length) return [];
  const ids = forms.map(f => f.id);
  const [counts, money, teamRows, seasonRows] = await Promise.all([
    db.select({ formId: registrations.formId, status: registrations.status, n: sql<number>`count(*)`.mapWith(Number) })
      .from(registrations).where(inArray(registrations.formId, ids)).groupBy(registrations.formId, registrations.status),
    formMoney(ids),
    db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams).where(eq(teams.leagueId, leagueId)),
    db.select({ id: seasons.id, name: seasons.name }).from(seasons).where(eq(seasons.leagueId, leagueId)),
  ]);
  return forms.map(form => {
    const c: Record<string, number> = {};
    for (const r of counts) if (r.formId === form.id) c[r.status] = r.n;
    const m = money.get(form.id) ?? { charged: 0, refunded: 0 };
    return {
      form,
      team: teamRows.find(t => t.id === form.teamId) ?? null,
      season: seasonRows.find(s => s.id === form.seasonId) ?? null,
      counts: c,
      collected: m.charged - m.refunded,
      refunded: m.refunded,
    };
  });
}

/** Charges and refunds of the forms' sign-ups, by form. */
export async function formMoney(formIds: number[]): Promise<Map<number, { charged: number; refunded: number }>> {
  if (!formIds.length) return new Map();
  const rows = await db.select({
    formId: registrations.formId,
    charged: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.kind} = 'charge'), 0)`.mapWith(Number),
    refunded: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.kind} = 'refund'), 0)`.mapWith(Number),
  }).from(payments).innerJoin(registrations, eq(registrations.purchaseId, payments.purchaseId))
    .where(inArray(registrations.formId, formIds)).groupBy(registrations.formId);
  return new Map(rows.map(r => [r.formId, { charged: r.charged, refunded: r.refunded }]));
}

export interface PublicForm {
  form: FormRow;
  state: 'upcoming' | 'open';
  team: { id: number; city: string; name: string; slug: string } | null;
  /** null: no limit */
  spotsLeft: number | null;
}

/**
 * The forms on the league's site: open ones and ones opening later (not drafts, not closed), the
 * soonest to close first. On a team's site, that team's forms.
 */
export async function siteForms(leagueId: number, opts: { teamId?: number | null; now?: Date } = {}): Promise<PublicForm[]> {
  const now = opts.now ?? new Date();
  const rows = await db.select().from(registrationForms).where(and(
    eq(registrationForms.leagueId, leagueId), eq(registrationForms.status, 'open'),
    or(isNull(registrationForms.closesAt), gt(registrationForms.closesAt, now)),
    opts.teamId ? eq(registrationForms.teamId, opts.teamId) : undefined,
  ));
  if (!rows.length) return [];
  const teamRows = await db.select({ id: teams.id, city: teams.city, name: teams.name, slug: teams.slug }).from(teams).where(eq(teams.leagueId, leagueId));
  const out: PublicForm[] = [];
  for (const form of rows) {
    const state = formState(form, now);
    if (state !== 'open' && state !== 'upcoming') continue;
    const left = form.capacity != null ? spotsLeft(form.capacity, await takenSpots(form.id, { now })) : null;
    out.push({ form, state, team: teamRows.find(t => t.id === form.teamId) ?? null, spotsLeft: left });
  }
  const order = (f: PublicForm) => (f.state === 'open' ? 0 : 1);
  return out.sort((a, b) => order(a) - order(b)
    || (a.form.closesAt?.getTime() ?? Infinity) - (b.form.closesAt?.getTime() ?? Infinity)
    || a.form.title.localeCompare(b.form.title));
}

/** A form takes sign-ups now: the league's menu shows "Register". Kept a minute (forms open and close by the clock). */
export function hasOpenForm(leagueId: number): Promise<boolean> {
  return cached(`registration:open:${leagueId}`, [scopes.league(leagueId)], async () => {
    const now = new Date();
    const rows = await db.select({ id: registrationForms.id }).from(registrationForms).where(and(
      eq(registrationForms.leagueId, leagueId), eq(registrationForms.status, 'open'),
      or(isNull(registrationForms.opensAt), lte(registrationForms.opensAt, now)),
      or(isNull(registrationForms.closesAt), gt(registrationForms.closesAt, now)),
    )).limit(1);
    return rows.length > 0;
  }, 60_000);
}

/** The season a form's players are placed in: the form's own, else the league's current one. */
export async function formSeason(leagueId: number, form: Pick<FormRow, 'seasonId'>): Promise<SeasonRow | null> {
  if (!form.seasonId) return getCurrentSeason(leagueId);
  const [row] = await db.select().from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.id, form.seasonId))).limit(1);
  return row ?? null;
}
