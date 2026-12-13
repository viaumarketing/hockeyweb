'use server';
// The draft in the league office: setting a draft up (league admins) and the draft room (league
// admins, and team managers making their own team's pick). The work is in src/lib/draft/office.ts.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { isIsoDay, zonedToUtc } from '@/lib/dates';
import { MAX_PICK_SECONDS, MAX_ROUNDS, MIN_PICK_SECONDS, readOrder } from '@/lib/draft/logic';
import * as D from '@/lib/draft/office';
import { readProspectRow, readProspectSheet } from '@/lib/draft/sheet';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeAdmin, officeTeams, toId, type Office } from '@/lib/office/context';
import { failed, field } from '@/lib/office/form';

const setupPath = (o: Office, id: number, tab?: string) => `${o.base}/drafts/${id}${tab ? `?tab=${tab}` : ''}`;
const roomPath = (o: Office, id: number) => `${o.base}/drafts/${id}/room`;

/** Back to the page with the outcome as a message. */
function back(path: string, r: D.Done): never {
  redirect(withFlash(path, r.error ? { err: r.error } : { ok: r.ok ?? 'Saved.' }));
}

const refused = (fd: FormData, r: D.Done): FormState => failed(fd, r.error!, r.field ? { [r.field]: r.error! } : {});

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const draftSchema = z.object({
  name: f.required('The name', 100),
  slug: f.text(60).optional().transform(v => v ?? ''),
  seasonId: f.optInt(1, 2 ** 31 - 1),
  day: f.optDay(),
  time: f.time(),
  rounds: z.coerce.number().int('Rounds: a whole number').min(1, 'At least 1 round').max(MAX_ROUNDS, `At most ${MAX_ROUNDS} rounds`),
  orderType: z.enum(['straight', 'snake'], { message: 'Choose the kind of order' }),
  pickSeconds: f.optInt(MIN_PICK_SECONDS, MAX_PICK_SECONDS),
  listId: f.optInt(1, 2 ** 31 - 1),
  public: f.bool(),
  description: f.optional(1000),
});

function draftInput(o: Office, v: z.infer<typeof draftSchema>): D.DraftInput {
  return {
    name: v.name, slug: v.slug, seasonId: v.seasonId, draftAt: v.day ? zonedToUtc(v.day, v.time, o.league.timezone) : null, rounds: v.rounds,
    orderType: v.orderType, pickSeconds: v.pickSeconds, listId: v.listId, public: v.public, description: v.description,
  };
}

export async function createDraftAction(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const p = parseForm(draftSchema, fd);
  if (!p.ok) return p.state;
  const r = await D.createDraft(o, draftInput(o, p.data));
  if (r.error || !r.id) return refused(fd, r);
  back(setupPath(o, r.id), r);
}

export async function updateDraftAction(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const p = parseForm(draftSchema, fd);
  if (!p.ok) return p.state;
  const r = await D.updateDraft(o, id, draftInput(o, p.data));
  if (r.error) return refused(fd, r);
  back(setupPath(o, id), r);
}

export async function deleteDraftAction(slug: string, id: number): Promise<void> {
  const o = await officeAdmin(slug);
  const r = await D.deleteDraft(o, id);
  back(r.error ? setupPath(o, id) : `${o.base}/drafts`, r);
}

// ---------------------------------------------------------------------------------------------
// Order and picks
// ---------------------------------------------------------------------------------------------

export async function orderAction(slug: string, id: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const how = field(fd, 'how', 20);
  let r: D.Done;
  if (how === 'standings' || how === 'lottery') r = await D.saveOrder(o, id, how);
  else {
    const teams = await leagueTeams(o.league.id);
    r = await D.saveOrder(o, id, 'manual', { teamIds: readOrder(field(fd, 'order', 4000), new Set(teams.keys())) });
  }
  back(setupPath(o, id, 'order'), r);
}

export async function picksAction(slug: string, id: number): Promise<void> {
  const o = await officeAdmin(slug);
  back(setupPath(o, id, 'order'), await D.createPicks(o, id));
}

export async function reassignAction(slug: string, id: number, pickId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  back(setupPath(o, id, 'order'), await D.reassignPick(o, id, pickId, toId(fd.get('teamId')) ?? 0));
}

// ---------------------------------------------------------------------------------------------
// Prospects
// ---------------------------------------------------------------------------------------------

export async function addProspectAction(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const raw = {
    firstName: field(fd, 'firstName', 60), lastName: field(fd, 'lastName', 60), position: field(fd, 'position', 3), shoots: field(fd, 'shoots', 1),
    birthdate: field(fd, 'birthdate', 10), hometown: field(fd, 'hometown', 80), currentTeam: field(fd, 'currentTeam', 80), height: field(fd, 'height', 10),
    weight: field(fd, 'weight', 5), rank: field(fd, 'rank', 6), notes: field(fd, 'notes', 500),
  };
  const { prospect, problems } = readProspectRow(Object.fromEntries(Object.entries(raw).filter(([, v]) => v)));
  if (!prospect) return failed(fd, 'Type the first and last name.', raw.firstName ? { lastName: 'Type the last name.' } : { firstName: 'Type the first name.' });
  if (problems.length) return failed(fd, `Check this: ${problems.join('; ')}.`);
  const r = await D.addProspect(o, id, prospect);
  if (r.error) return refused(fd, r);
  back(setupPath(o, id, 'prospects'), r);
}

/** A player of the league into the pool: their profile gives the name and the rest. */
export async function addPlayerAction(slug: string, id: number, playerId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const r = await D.addProspect(o, id, {
    firstName: '', lastName: '', position: null, shoots: null, birthdate: null, hometown: null, currentTeam: null, height: null, weight: null,
    rank: null, notes: null, playerId,
  });
  back(setupPath(o, id, 'prospects'), r);
}

export async function importProspectsAction(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const sheet = readProspectSheet(String(fd.get('sheet') ?? '').slice(0, 2_000_000));
  if ('error' in sheet) return failed(fd, sheet.error, { sheet: sheet.error });
  const rows = sheet.rows.filter(r => r.prospect);
  if (!rows.length) return failed(fd, 'No row has a first and last name.', { sheet: 'No row has a first and last name.' });
  if (rows.length > 2000) return failed(fd, 'That is more than 2,000 prospects. Split the list in parts.');
  const r = await D.importProspects(o, id, rows.map(x => x.prospect!));
  if (r.error) return refused(fd, r);
  const without = sheet.rows.length - rows.length;
  back(setupPath(o, id, 'prospects'), without ? { ok: `${r.ok} ${without} row${without === 1 ? '' : 's'} without a full name ${without === 1 ? 'was' : 'were'} left out.` } : r);
}

export async function prospectAction(slug: string, id: number, prospectId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const r = field(fd, 'do', 10) === 'unlink' ? await D.unlinkProspect(o, id, prospectId) : await D.removeProspect(o, id, prospectId);
  back(setupPath(o, id, 'prospects'), r);
}

// ---------------------------------------------------------------------------------------------
// The draft room
// ---------------------------------------------------------------------------------------------

const CONTROLS = {
  start: D.startDraft, pause: D.pauseDraft, restart: D.restartClock, undo: D.undoPick, finish: D.finishDraft,
} as const;

/** Start, pause, resume, restart the clock, skip, undo, finish: the league office. */
export async function controlAction(slug: string, id: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const what = field(fd, 'do', 10);
  const r = what === 'skip' ? await D.skipPick(o, id, toId(fd.get('pickId')))
    : Object.hasOwn(CONTROLS, what) ? await CONTROLS[what as keyof typeof CONTROLS](o, id)
      : { error: 'Unknown button.' };
  back(roomPath(o, id), r);
}

function pickInput(fd: FormData): D.PickInput {
  const birthdate = field(fd, 'birthdate', 10);
  return {
    pickId: toId(fd.get('pickId')), prospectId: toId(fd.get('prospectId')), playerId: toId(fd.get('playerId')), name: field(fd, 'name', 120) || null,
    position: field(fd, 'position', 3) || null, birthdate: isIsoDay(birthdate) ? birthdate : null, hometown: field(fd, 'hometown', 80) || null,
    currentTeam: field(fd, 'currentTeam', 80) || null,
  };
}

/** The pick form: a prospect, a player of the league, or a name typed in. */
export async function pickAction(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeTeams(slug);
  const r = await D.makePick(o, id, pickInput(fd));
  if (r.error) return refused(fd, r);
  back(roomPath(o, id), r);
}

/** The "Draft" button of a prospect or a player. */
export async function quickPickAction(slug: string, id: number, fd: FormData): Promise<void> {
  const o = await officeTeams(slug);
  back(roomPath(o, id), await D.makePick(o, id, pickInput(fd)));
}
