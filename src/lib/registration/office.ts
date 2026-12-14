// The league office's side of registration forms: saving a form (new or changed), opening and
// closing it, and deleting one nobody signed up for. Each save runs as the admin who made it, so
// the change history records it.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { registrationForms, registrations, seasons, teams } from '@/db/schema';
import type { RegistrationQuestion, RegistrationWaiver } from '@/db/schema/types';
import { leaguePlanState, notInPlan } from '@/lib/billing/standing';
import { invalidate, scopes } from '@/lib/cache';
import { audited, type Office } from '@/lib/people/context';
import { formById, slugInUse } from './forms';
import { FORM_STATUS_LABEL, type FormInput, type FormStatus } from './rules';

export interface SaveFormInput extends FormInput {
  questions: RegistrationQuestion[];
  waivers: RegistrationWaiver[];
}

export type Saved = { id: number } | { error: string; field?: string };

/** The league's menu shows "Register" while a form is open: it looks again. */
const forgetOpenForms = (leagueId: number) => invalidate(scopes.league(leagueId));

/** Save a form: a new one (id null) or changes to one of the league's. */
export async function saveForm(o: Office, id: number | null, input: SaveFormInput): Promise<Saved> {
  if (id && !(await formById(o.league.id, id))) return { error: 'That form was not found. It may have been deleted.' };
  if (input.seasonId) {
    const [s] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.id, input.seasonId), eq(seasons.leagueId, o.league.id))).limit(1);
    if (!s) return { error: 'Choose one of the league’s seasons.', field: 'seasonId' };
  }
  if (input.teamId) {
    const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, input.teamId), eq(teams.leagueId, o.league.id))).limit(1);
    if (!t) return { error: 'Choose one of the league’s teams.', field: 'teamId' };
  }
  if (await slugInUse(o.league.id, input.slug, id)) return { error: 'Another of the league’s forms has this address. Choose another.', field: 'slug' };
  if (input.fee > 0) {
    const plan = await leaguePlanState(o.league.id);
    if (!plan.has('store')) return { error: `${notInPlan('Taking registration fees online', plan.plan?.name)} Or leave the fee empty and collect it another way.`, field: 'fee' };
  }
  const values = {
    title: input.title, kind: input.kind, slug: input.slug, intro: input.intro, fee: input.fee, currency: input.currency,
    capacity: input.capacity, opensAt: input.opensAt, closesAt: input.closesAt, autoApprove: input.autoApprove, status: input.status,
    seasonId: input.seasonId, teamId: input.teamId, questions: input.questions, waivers: input.waivers,
  };
  const row = await audited(o, id ? `registration/${id}/edit` : 'registration/new', async tx => {
    if (id) {
      const [r] = await tx.update(registrationForms).set(values).where(and(eq(registrationForms.id, id), eq(registrationForms.leagueId, o.league.id))).returning({ id: registrationForms.id });
      return r;
    }
    const [r] = await tx.insert(registrationForms).values({ ...values, leagueId: o.league.id, createdBy: o.viewer.id }).returning({ id: registrationForms.id });
    return r;
  });
  if (!row) return { error: 'That form was not found. It may have been deleted.' };
  forgetOpenForms(o.league.id);
  return { id: row.id };
}

/** Open a form (on the website, taking registrations in its dates), close it, or take it back to a draft. */
export async function setFormStatus(o: Office, id: number, status: FormStatus): Promise<{ ok: string } | { error: string }> {
  const form = await formById(o.league.id, id);
  if (!form) return { error: 'That form was not found. It may have been deleted.' };
  if (form.status === status) return { ok: `The form is already ${FORM_STATUS_LABEL[status].toLowerCase()}.` };
  await audited(o, `registration/${id}`, tx => tx.update(registrationForms).set({ status }).where(eq(registrationForms.id, id)));
  forgetOpenForms(o.league.id);
  return {
    ok: status === 'open' ? 'The form is open: it takes registrations within its dates.'
      : status === 'closed' ? 'The form is closed: it takes no more registrations.' : 'The form is a draft again: only the league’s admins see it.',
  };
}

/** Delete a form nobody signed up for (one with registrations is closed instead, to keep them). */
export async function deleteForm(o: Office, id: number): Promise<{ ok: string } | { error: string }> {
  const form = await formById(o.league.id, id);
  if (!form) return { error: 'That form was not found. It may have been deleted already.' };
  const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(registrations).where(eq(registrations.formId, id));
  if (n > 0) return { error: `This form has ${n} ${n === 1 ? 'registration' : 'registrations'}, so it can’t be deleted. Close it instead: it stays here with its registrations.` };
  await audited(o, `registration/${id}/edit`, tx => tx.delete(registrationForms).where(eq(registrationForms.id, id)));
  forgetOpenForms(o.league.id);
  return { ok: `“${form.title}” deleted.` };
}
