'use server';
// A team's roster for a season: adding players, saving the table, moving players, importing a
// spreadsheet. League admins: any team, any season. Team managers: their teams, the current season.
// The league's roster limits (settings.roster) are checked before each change that puts a player
// on a roster or makes one count again: over a limit, the change is refused (enforce block) or
// saved with a warning in the message (warn).
import { and, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { rosterEntries, teams } from '@/db/schema';
import type { RosterPlayerLike, RosterProblem } from '@/lib/hockey/roster-rules';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { ROSTER_STATUSES } from '@/lib/hockey/format';
import { office, requireTeam, toId, type Office } from '@/lib/office/context';
import { failed } from '@/lib/office/form';
import { counts, limitPlayer, limitRefusal, limitWarning, problemsAfter, withPlayer } from '@/lib/office/roster-limits';
import { readRosterSheet } from '@/lib/office/roster-read';
import {
  addExisting, addNew, applyRosterImport, importContext, leagueSeason, movePlayer, planRosterImport, rosterLocked, saveRoster,
  type ImportContext, type ImportPreviewData, type ImportRow, type NewPlayer, type RosterRowInput,
} from '@/lib/office/rosters';

const number = () => z.string().trim().regex(/^(\d{1,2})?$/, 'A number from 0 to 99').optional().transform(v => v || null);
const status = () => z.enum(ROSTER_STATUSES).default('active');
const letter = () => z.enum(['', 'C', 'A']).optional().transform(v => v || null);

/** The team and season of a roster page, checked for this person. */
async function rosterScope(slug: string, teamId: number, seasonId: number) {
  const o = await office(slug);
  requireTeam(o, teamId);
  const [[team], season] = await Promise.all([
    db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1),
    leagueSeason(o.league.id, seasonId),
  ]);
  return { o, team: team ?? null, season };
}

const back = (o: Office, teamId: number, seasonId: number, hash = '') => `${o.base}/teams/${teamId}/roster?season=${seasonId}${hash}`;

export async function addPlayerToRoster(slug: string, teamId: number, seasonId: number, fd: FormData): Promise<void> {
  const { o, team, season } = await rosterScope(slug, teamId, seasonId);
  if (!team || !season) redirect(withFlash(`${o.base}/teams`, { err: 'That roster is gone.' }));
  const locked = rosterLocked(o, season);
  if (locked) redirect(withFlash(back(o, teamId, seasonId), { err: locked }));
  const playerId = toId(fd.get('playerId'));
  const n = number().safeParse(fd.get('number') ?? '');
  const st = status().safeParse(fd.get('status') || 'active');
  if (!playerId || !n.success || !st.success) redirect(withFlash(back(o, teamId, seasonId, '#add'), { err: 'Check the number (0 to 99) and the status.' }));
  // the roster limits: an affiliate (AP) or inactive player doesn't count
  let over: RosterProblem[] = [];
  const p = counts(st.data) ? await limitPlayer(o.league.id, playerId) : null;
  if (p) over = await problemsAfter(o.league, season, team.id, withPlayer({ ...p, status: st.data }));
  if (over.length && o.league.rules.roster.enforce === 'block') {
    redirect(withFlash(back(o, teamId, seasonId, '#add'), { err: limitRefusal('Adding this player', over, o.isAdmin) }));
  }
  const r = await addExisting(o, season, team.id, playerId, { number: n.data, status: st.data, letter: null, rookie: fd.get('rookie') === 'on' });
  redirect(withFlash(back(o, teamId, seasonId, r.error ? '#add' : ''), r.error ? { err: r.error } : { ok: `${r.ok}${limitWarning(over)}` }));
}

const newPlayerSchema = z.object({
  firstName: f.required('The first name', 60),
  lastName: f.required('The last name', 60),
  position: z.enum(['C', 'LW', 'RW', 'F', 'D', 'G']),
  shoots: z.enum(['', 'L', 'R']).optional().transform(v => v || null),
  birthdate: f.optDay(),
  hometown: f.optional(80),
  number: number(),
  status: status(),
  letter: letter(),
  rookie: f.bool(),
  isImport: f.bool(),
  force: f.bool(),
});

export async function addNewPlayer(slug: string, teamId: number, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, team, season } = await rosterScope(slug, teamId, seasonId);
  if (!team || !season) return failed(fd, 'That roster is gone.');
  const locked = rosterLocked(o, season);
  if (locked) return failed(fd, locked);
  const r = parseForm(newPlayerSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  // the roster limits, for the player about to be created
  const over = counts(d.status)
    ? await problemsAfter(o.league, season, team.id, withPlayer({ playerId: -1, position: d.position, birthdate: d.birthdate, isImport: d.isImport, status: d.status }))
    : [];
  if (over.length && o.league.rules.roster.enforce === 'block') return failed(fd, limitRefusal('Adding this player', over, o.isAdmin));
  // addNew stores every field of the player it is given (rosters.ts spreads it into the insert)
  const player: NewPlayer & { isImport: boolean } = {
    firstName: d.firstName, lastName: d.lastName, position: d.position, shoots: d.shoots, birthdate: d.birthdate, hometown: d.hometown, isImport: d.isImport,
  };
  const res = await addNew(o, season, team.id, player, { number: d.number, status: d.status, letter: d.letter, rookie: d.rookie }, d.force);
  if (res.sameName) return failed(fd, 'A player with this name is already in the league.', {}, { confirm: [res.sameName] });
  if (res.error) return failed(fd, res.error);
  redirect(withFlash(back(o, teamId, seasonId), { ok: `${res.ok}${limitWarning(over)}` }));
}

/** Save the roster table: numbers, statuses, letters, rookies, removals, and (league office) moves. */
export async function saveRosterTable(slug: string, teamId: number, seasonId: number, fd: FormData): Promise<void> {
  const { o, team, season } = await rosterScope(slug, teamId, seasonId);
  if (!team || !season) redirect(withFlash(`${o.base}/teams`, { err: 'That roster is gone.' }));
  const locked = rosterLocked(o, season);
  if (locked) redirect(withFlash(back(o, teamId, seasonId), { err: locked }));
  const rows: RosterRowInput[] = [];
  const moves: { rosterId: number; to: number }[] = [];
  const problems: string[] = [];
  for (const raw of fd.getAll('row')) {
    const rosterId = toId(raw);
    if (!rosterId) continue;
    const n = number().safeParse(fd.get(`number_${rosterId}`) ?? '');
    const st = status().safeParse(fd.get(`status_${rosterId}`) || 'active');
    const le = letter().safeParse(fd.get(`letter_${rosterId}`) ?? '');
    if (!n.success) problems.push(`“${fd.get(`number_${rosterId}`)}” isn’t a number from 0 to 99.`);
    if (!n.success || !st.success || !le.success) continue;
    rows.push({ rosterId, number: n.data, status: st.data, letter: le.data, remove: fd.get(`remove_${rosterId}`) === 'on', rookie: fd.get(`rookie_${rosterId}`) === 'on' });
    const to = toId(fd.get(`move_${rosterId}`));
    if (o.isAdmin && to && to !== team.id && fd.get(`remove_${rosterId}`) !== 'on') moves.push({ rosterId, to });
  }
  if (problems.length) redirect(withFlash(back(o, teamId, seasonId), { err: problems.join(' ') }));
  // the roster limits: players who count again on this roster, players moved onto another
  const over = await tableProblems(o, season, team.id, rows, moves);
  if (over.length && o.league.rules.roster.enforce === 'block') {
    redirect(withFlash(back(o, teamId, seasonId), { err: over.map(x => limitRefusal(x.what, x.problems, o.isAdmin)).join(' ') }));
  }
  const saved = await saveRoster(o, season, team.id, rows);
  const moved: string[] = [];
  for (const m of moves) {
    const r = await movePlayer(o, season, m.rosterId, m.to);
    if (r.error) redirect(withFlash(back(o, teamId, seasonId), { err: r.error }));
    if (r.ok) moved.push(r.ok);
  }
  const parts = [
    saved.changed ? `${saved.changed} player${saved.changed === 1 ? '' : 's'} updated` : '',
    saved.removed ? `${saved.removed} removed` : '',
  ].filter(Boolean);
  const msg = [parts.length ? `${parts.join(', ')}.` : '', ...moved].filter(Boolean).join(' ') || 'Nothing changed.';
  const warn = over.map(x => limitWarning(x.problems, x.team)).join('');
  redirect(withFlash(back(o, teamId, seasonId), { ok: `${msg}${warn}` }));
}

type Season = NonNullable<Awaited<ReturnType<typeof leagueSeason>>>;

/** What saving the roster table would break: on this roster, and on each roster a player moves to. */
async function tableProblems(o: Office, season: Season, teamId: number, rows: RosterRowInput[], moves: { rosterId: number; to: number }[]) {
  const out: { what: string; team: string | null; problems: RosterProblem[] }[] = [];
  const byRow = new Map(rows.map(r => [r.rosterId, r]));
  const movedIds = new Set(moves.map(m => m.rosterId));
  const here = await problemsAfter(o.league, season, teamId, roster => roster.flatMap(e => {
    const r = byRow.get(e.rosterId);
    if (!r) return [e];
    if (r.remove || movedIds.has(e.rosterId)) return [];
    return [{ ...e, status: r.status }];
  }));
  if (here.length) out.push({ what: 'These changes', team: null, problems: here });
  if (!moves.length) return out;
  const entries = await db.select({ id: rosterEntries.id, playerId: rosterEntries.playerId }).from(rosterEntries)
    .where(and(eq(rosterEntries.leagueId, o.league.id), eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, teamId)));
  const toTeams = [...new Set(moves.map(m => m.to))];
  const names = new Map((await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
    .where(and(eq(teams.leagueId, o.league.id)))).map(t => [t.id, `${t.city || ''} ${t.name}`.trim()]));
  for (const to of toTeams) {
    const joining: RosterPlayerLike[] = [];
    for (const m of moves.filter(x => x.to === to)) {
      const e = entries.find(x => x.id === m.rosterId);
      const p = e ? await limitPlayer(o.league.id, e.playerId) : null;
      if (p) joining.push({ ...p, status: 'active' });
    }
    if (!joining.length) continue;
    const there = await problemsAfter(o.league, season, to, roster => joining.reduce((list, p) => withPlayer(p)(list), roster as RosterPlayerLike[]));
    if (there.length) out.push({ what: `Moving ${joining.length === 1 ? 'this player' : 'these players'} to the ${names.get(to) ?? 'other team'}`, team: names.get(to) ?? null, problems: there });
  }
  return out;
}

/** The roster as an import plan leaves it, for the limits. */
function afterImport(plan: ImportRow[], ctx: ImportContext) {
  return (roster: RosterPlayerLike[]): RosterPlayerLike[] => {
    let list = roster;
    let fresh = 0;
    for (const r of plan) {
      const f = r.f;
      if (r.kind === 'new') {
        fresh--;
        list = withPlayer({ playerId: fresh, position: f.position || 'F', birthdate: f.birthdate ?? null, isImport: false, status: f.status || 'active' })(list);
      } else if ((r.kind === 'add' || r.kind === 'update') && r.playerId) {
        const cur = list.find(x => x.playerId === r.playerId);
        const known = ctx.players.find(x => x.id === r.playerId);
        list = withPlayer({
          playerId: r.playerId,
          position: f.position || cur?.position || known?.position || 'F',
          birthdate: f.birthdate ?? cur?.birthdate ?? known?.birthdate ?? null,
          isImport: cur?.isImport ?? false,
          status: r.kind === 'add' ? f.status || 'active' : f.status || cur?.status || 'active',
        })(list);
      }
    }
    return list;
  };
}

/** Import a roster spreadsheet: preview first (intent=preview), then import (intent=commit). */
export async function importRoster(slug: string, teamId: number, seasonId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, team, season } = await rosterScope(slug, teamId, seasonId);
  if (!team || !season) return failed(fd, 'That roster is gone.');
  const locked = rosterLocked(o, season);
  if (locked) return failed(fd, locked);
  const text = String(fd.get('csv') ?? '');
  if (!text.trim()) return failed(fd, 'Paste the roster (with its heading row) or choose a CSV file.', { csv: 'Nothing to import yet.' });
  if (text.length > 500_000) return failed(fd, 'That is too much at once: import 500 players at most.');
  const sheet = readRosterSheet(text);
  if ('error' in sheet) return failed(fd, sheet.error, { csv: 'Check the heading row.' });
  if (!sheet.rows.length) return failed(fd, 'The file has headings but no players.');
  const ctx = await importContext(o.league.id, season.id, team.id);
  const plan = planRosterImport(sheet.rows, ctx);
  const kinds: Record<string, number> = { new: 0, add: 0, update: 0, same: 0, skip: 0 };
  for (const r of plan) kinds[r.kind]++;
  // the roster limits, for the roster as the import leaves it
  const over = kinds.new || kinds.add || kinds.update ? await problemsAfter(o.league, season, team.id, afterImport(plan, ctx)) : [];
  const block = over.length > 0 && o.league.rules.roster.enforce === 'block';
  if (fd.get('intent') === 'commit') {
    if (!kinds.new && !kinds.add && !kinds.update) return failed(fd, 'Nothing to import: every row is already on the roster or skipped.');
    if (block) return failed(fd, limitRefusal('This import', over, o.isAdmin));
    const res = await applyRosterImport(o, season, team.id, plan);
    const parts = [
      res.created ? `${res.created} new player${res.created === 1 ? '' : 's'}` : '',
      res.added ? `${res.added} added from the league` : '',
      res.updated ? `${res.updated} updated` : '',
    ].filter(Boolean);
    redirect(withFlash(back(o, teamId, seasonId), { ok: `Roster imported: ${parts.join(', ')}.${limitWarning(over)}` }));
  }
  const data: ImportPreviewData & { limits?: string } = {
    preview: plan.map(r => ({
      line: r.line, kind: r.kind, name: r.name, number: r.f.number ?? null, position: r.f.position ?? null, status: r.f.status ?? null, changes: r.changes, notes: r.notes,
    })),
    ignored: sheet.ignored,
    counts: kinds,
    limits: !over.length ? undefined : block
      ? limitRefusal('This import', over, o.isAdmin)
      : `Importing these rows puts the team over a roster limit: ${over.map(x => x.message).join('; ')}.`,
  };
  return { ok: true, values: { csv: text }, data };
}
