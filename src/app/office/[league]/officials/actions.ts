'use server';
// Officials, their crews, the days they can't work and their pay. League admins keep the list of
// officials, their fees and payments, and invite officials to sign in; admins and scorekeepers put
// crews on games and mark the days officials are away.
import { and, eq, inArray } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { games, officials } from '@/db/schema';
import { allow } from '@/lib/auth/rate-limit';
import { addDays, formatDay, formatTime, isIsoDay, todayIn } from '@/lib/dates';
import { f, formObject, parseForm, withFlash, type FormState } from '@/lib/forms';
import { mailConfigured } from '@/lib/mail';
import { MAX_AMOUNT, payRange, rangeQuery, readFees } from '@/lib/people/official-pay';
import { awayPeriod, checkAway } from '@/lib/people/official-availability';
import { parseMoney } from '@/lib/money';
import { officeAdmin, officeScorekeeper, toId, type Office } from '@/lib/office/context';
import { allClashes, OFFICIAL_ROLES, PLACES } from '@/lib/office/crews';
import { failed, fieldIds } from '@/lib/office/form';
import {
  addBlackout, assignmentsAround, crewsFor, crewWarnings, inviteOfficial, leagueOfficial, leagueRoles, markPaid, markUnpaid, money, officiatingOf,
  removeBlackout, removeOfficial, revokeOfficialInvites, saveCrewPay, saveCrews, saveOfficial, saveOfficiating, unlinkOfficial,
} from '@/lib/office/officials';

const officialSchema = z.object({
  firstName: f.required('The first name', 60),
  lastName: f.required('The last name', 60),
  role: z.enum(OFFICIAL_ROLES, { message: 'Pick a role' }),
  number: z.string().trim().max(6, 'At most 6 characters').optional().transform(v => v || null),
  email: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  phone: f.optional(30),
  level: f.optional(40),
  notes: f.optional(1000),
  active: f.bool(),
});

export async function createOfficial(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(officialSchema, fd);
  if (!r.ok) return r.state;
  const res = await saveOfficial(o, null, r.data);
  if (res.error) return failed(fd, res.error, res.field ? { [res.field]: res.error } : {});
  redirect(withFlash(`${o.base}/officials`, { ok: `${r.data.firstName} ${r.data.lastName} added.` }));
}

export async function updateOfficial(slug: string, officialId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) return failed(fd, 'This official was removed.');
  const r = parseForm(officialSchema, fd);
  if (!r.ok) return r.state;
  const res = await saveOfficial(o, off.id, r.data);
  if (res.error) return failed(fd, res.error, res.field ? { [res.field]: res.error } : {});
  // a new address: the invitation sent to the old one stops working
  if ((off.email || '') !== (r.data.email || '')) await revokeOfficialInvites(o.league.id, off.id);
  redirect(withFlash(`${o.base}/officials/${off.id}`, { ok: 'Saved.' }));
}

export async function deleteOfficial(slug: string, officialId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) redirect(withFlash(`${o.base}/officials`, { err: 'That official was already removed.' }));
  const res = await removeOfficial(o, off);
  if (res.error) redirect(withFlash(`${o.base}/officials/${off.id}`, { err: res.error }));
  redirect(withFlash(`${o.base}/officials`, { ok: `${off.firstName} ${off.lastName} removed.` }));
}

/**
 * Save the crews board: for each game on the page (g), its places crew_<game>_<role>_<slot>.
 * An official newly put on a game on a day they're away, or with another game that day, is named
 * first, to confirm (force). Afterwards, officials who now work two games too close together are
 * named in the message.
 */
export async function saveCrewBoard(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeScorekeeper(slug);
  const from = isIsoDay(fd.get('from')) ? String(fd.get('from')) : null;
  const days = [7, 14, 28].includes(Number(fd.get('days'))) ? Number(fd.get('days')) : 7;
  const back = `${o.base}/officials/assign${from ? `?from=${from}&days=${days}` : ''}`;
  let gameIds = fieldIds(fd, 'g').slice(0, 400);
  if (!gameIds.length) return failed(fd, 'There were no games on the page to save.');
  if (!o.isAdmin) {
    // a played game's crew is on its signed sheet: only the league office changes it
    const played = await db.select({ id: games.id }).from(games)
      .where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds), inArray(games.status, ['live', 'final'])));
    const lockedIds = new Set(played.map(g => g.id));
    gameIds = gameIds.filter(id => !lockedIds.has(id));
  }
  const picks = new Map<number, { officialId: number; role: string; slot: number }[]>();
  for (const gameId of gameIds) {
    const list: { officialId: number; role: string; slot: number }[] = [];
    for (const role of OFFICIAL_ROLES) {
      for (let slot = 1; slot <= PLACES[role]; slot++) {
        const officialId = toId(fd.get(`crew_${gameId}_${role}_${slot}`));
        if (officialId) list.push({ officialId, role, slot });
      }
    }
    picks.set(gameId, list);
  }
  if (fd.get('force') !== '1') {
    const warnings = await crewWarnings(o.league.id, picks);
    if (warnings.length) return failed(fd, 'Check these officials before saving the crews.', {}, { confirm: warnings });
  }
  const res = await saveCrews(o, picks);
  if (res.error) return failed(fd, res.error);
  let note = '';
  if (res.changed) {
    const rows = await db.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
      .from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds)));
    const dates = rows.map(r => r.date).sort();
    if (dates.length) {
      const around = await assignmentsAround(o.league.id, addDays(dates[0], -1), addDays(dates.at(-1)!, 1));
      const ids = [...new Set(around.map(a => a.gameId))];
      const more = ids.length
        ? await db.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId }).from(games).where(inArray(games.id, ids))
        : [];
      const byId = new Map(more.map(g => [g.id, { ...g, time: g.time ? g.time.slice(0, 5) : null }]));
      const clashes = allClashes(around.filter(a => picks.has(a.gameId)), byId);
      if (clashes.length) {
        const offs = new Map((await db.select({ id: officials.id, firstName: officials.firstName, lastName: officials.lastName }).from(officials)
          .where(eq(officials.leagueId, o.league.id))).map(x => [x.id, `${x.firstName} ${x.lastName}`]));
        note = ` Check: ${clashes.slice(0, 3).map(c => `${offs.get(c.officialId) ?? 'An official'} works ${formatTime(c.a.time)} and ${formatTime(c.b.time)} on ${formatDay(c.a.date, 'short')}`).join('; ')}${clashes.length > 3 ? '…' : ''}.`;
      }
    }
  }
  redirect(withFlash(back, res.changed ? { ok: `Crews saved for ${res.changed} game${res.changed === 1 ? '' : 's'}.${note}` } : { ok: 'No crews changed.' }));
}

// ---------------------------------------------------------------------------------------------
// Days officials can't work (admins and scorekeepers)
// ---------------------------------------------------------------------------------------------

async function addAwayFor(o: Office, officialId: number | null, fd: FormData, back: string): Promise<FormState> {
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) return failed(fd, 'Pick one of the league’s officials.', { officialId: 'Pick an official' });
  const c = checkAway({ startsOn: fd.get('startsOn'), endsOn: fd.get('endsOn'), note: fd.get('note') }, todayIn(o.league.timezone));
  if (!c.ok) return failed(fd, c.error, { [c.field]: c.error });
  const res = await addBlackout(o, off, c.value);
  const when = awayPeriod(c.value, todayIn(o.league.timezone));
  redirect(withFlash(back, { ok: res.same ? `${off.firstName} ${off.lastName} was marked away ${when} already.` : `${off.firstName} ${off.lastName} marked away ${when}.` }));
}

/** From the Availability tab: the official is picked in the form. */
export async function addAway(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeScorekeeper(slug);
  return addAwayFor(o, toId(fd.get('officialId')), fd, `${o.base}/officials/availability`);
}

/** From an official's page. */
export async function addOfficialAway(slug: string, officialId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeScorekeeper(slug);
  return addAwayFor(o, officialId, fd, `${o.base}/officials/${officialId}#away`);
}

export async function removeAway(slug: string, blackoutId: number, from: 'availability' | 'official'): Promise<void> {
  const o = await officeScorekeeper(slug);
  const row = await removeBlackout(o, toId(blackoutId) ?? 0);
  const back = from === 'official' && row ? `${o.base}/officials/${row.officialId}#away` : `${o.base}/officials/availability`;
  if (!row) redirect(withFlash(back, { err: 'Those days were already taken off.' }));
  redirect(withFlash(back, { ok: `${row.firstName} ${row.lastName} is no longer marked away ${awayPeriod(row, todayIn(o.league.timezone))}.` }));
}

// ---------------------------------------------------------------------------------------------
// Pay (league admins)
// ---------------------------------------------------------------------------------------------

/** The league's fees by role and game type, and its currency. */
export async function savePayFees(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const roles = await leagueRoles(o.league.id, officiatingOf(o.league));
  const r = readFees(formObject(fd), roles);
  if (!r.ok) return failed(fd, r.error, { [r.field]: r.error });
  await saveOfficiating(o, r.value);
  const q = String(fd.get('q') ?? '');
  redirect(withFlash(`${o.base}/officials/pay${/^[a-z0-9=&-]{0,80}$/.test(q) && q ? `?${q}` : ''}#fees`, { ok: 'Fees saved.' }));
}

const rangeOf = (o: Office, q: string) => {
  const p = new URLSearchParams(String(q || ''));
  return payRange({ range: p.get('range'), from: p.get('from'), to: p.get('to') }, todayIn(o.league.timezone));
};

/** Mark an official's unpaid games in the report's dates paid (officialId 0: everyone's). */
export async function markOfficialPaid(slug: string, officialId: number, q: string): Promise<void> {
  const o = await officeAdmin(slug);
  const range = rangeOf(o, q);
  const off = officialId ? await leagueOfficial(o.league.id, officialId) : null;
  const back = off ? `${o.base}/officials/pay/${off.id}?${rangeQuery(range)}` : `${o.base}/officials/pay?${rangeQuery(range)}`;
  if (officialId && !off) redirect(withFlash(`${o.base}/officials/pay?${rangeQuery(range)}`, { err: 'That official was removed.' }));
  const res = await markPaid(o, { officialId: off?.id ?? null, from: range.from, to: range.to });
  if (!res.games) redirect(withFlash(back, { ok: 'Nothing left to pay in these dates.' }));
  const total = money(res.total, officiatingOf(o.league));
  redirect(withFlash(back, {
    ok: off
      ? `${off.firstName} ${off.lastName}: ${res.games} game${res.games === 1 ? '' : 's'} marked paid, ${total}.`
      : `${res.games} game${res.games === 1 ? '' : 's'} marked paid for ${res.officials} official${res.officials === 1 ? '' : 's'}, ${total}.`,
  }));
}

/** Take back a payment marked by mistake. back: where the button was (a page of the officials section). */
export async function markGameUnpaid(slug: string, gameId: number, officialId: number, back: string): Promise<void> {
  const o = await officeAdmin(slug);
  const typed = String(back || '');
  const to = typed.startsWith(`${o.base}/officials/`) && !/[\r\n]/.test(typed) ? typed : `${o.base}/officials/pay`;
  const res = await markUnpaid(o, toId(gameId) ?? 0, toId(officialId) ?? 0);
  redirect(withFlash(to, res.error ? { err: res.error } : { ok: 'Marked unpaid.' }));
}

/** Fees and expenses on one game's crew: fee_<official>, expenses_<official> (empty fee: the league's). */
export async function saveGamePay(slug: string, gameId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const crew = await crewsFor([gameId]);
  const entries: { officialId: number; fee: number | null; expenses: number | null }[] = [];
  const errors: Record<string, string> = {};
  for (const m of crew) {
    if (!fd.has(`fee_${m.officialId}`)) continue;
    const read = (name: string) => {
      const typed = String(fd.get(name) ?? '').trim();
      if (!typed) return null;
      const cents = parseMoney(typed);
      if (cents == null || !/\d/.test(typed)) errors[name] = 'Enter an amount like 75 or 62.50, or leave it empty.';
      else if (cents > MAX_AMOUNT) errors[name] = 'At most 10,000 for one game.';
      return cents;
    };
    entries.push({ officialId: m.officialId, fee: read(`fee_${m.officialId}`), expenses: read(`expenses_${m.officialId}`) });
  }
  if (Object.keys(errors).length) return failed(fd, Object.values(errors)[0], errors);
  const res = await saveCrewPay(o, gameId, entries);
  if (res.error) return failed(fd, res.error);
  const typedBack = String(fd.get('back') ?? '');
  const back = typedBack.startsWith(`${o.base}/officials/`) && !/[\r\n]/.test(typedBack) ? typedBack : `${o.base}/officials/games/${gameId}`;
  redirect(withFlash(back, { ok: res.changed ? 'Pay saved.' : 'Nothing changed.' }));
}

// ---------------------------------------------------------------------------------------------
// An official's own account (league admins)
// ---------------------------------------------------------------------------------------------

const outboxNote = () => (mailConfigured() ? '' : ' Email isn’t set up on the platform yet, so the message waits in the platform’s outbox.');

export async function inviteToSignIn(slug: string, officialId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) redirect(withFlash(`${o.base}/officials`, { err: 'That official was removed.' }));
  const back = `${o.base}/officials/${off.id}#account`;
  if (off.userId) redirect(withFlash(back, { err: `${off.firstName} signs in with their own account already.` }));
  if (!off.email) redirect(withFlash(back, { err: `Add ${off.firstName}’s email address first: the invitation goes there.` }));
  const email = off.email.toLowerCase();
  const allowed = (await allow(`invite:league:${o.league.id}`, 40, 3600)) && (await allow(`invite:by:${o.viewer.id}`, 80, 86_400))
    && (await allow(`invite:to:${o.league.id}:${email}`, 6, 86_400));
  if (!allowed) redirect(withFlash(back, { err: 'That’s a lot of invitations at once. Wait a while and try again.' }));
  await inviteOfficial(o, { ...off, email });
  redirect(withFlash(back, { ok: `Invitation sent to ${email}. The link works for 14 days.${outboxNote()}` }));
}

export async function cancelSignInInvite(slug: string, officialId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) redirect(withFlash(`${o.base}/officials`, { err: 'That official was removed.' }));
  const n = await revokeOfficialInvites(o.league.id, off.id);
  redirect(withFlash(`${o.base}/officials/${off.id}#account`, n ? { ok: 'Invitation cancelled: its link no longer works.' } : { err: 'That invitation was already answered or cancelled.' }));
}

export async function unlinkAccount(slug: string, officialId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, officialId);
  if (!off) redirect(withFlash(`${o.base}/officials`, { err: 'That official was removed.' }));
  const back = `${o.base}/officials/${off.id}#account`;
  if (!off.userId) redirect(withFlash(back, { ok: `${off.firstName} has no account linked.` }));
  await unlinkOfficial(o, off);
  redirect(withFlash(back, { ok: `${off.firstName}’s account is no longer linked: they don’t see the league’s games and pay any more.` }));
}
