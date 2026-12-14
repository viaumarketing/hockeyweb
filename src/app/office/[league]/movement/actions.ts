'use server';
// Player movement in the league office: trades, waivers and player lists. The league's admins do
// everything; team managers propose and answer trades, claim players off waivers and keep their own
// team's part of the lists the league lets teams edit.
import { and, eq, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { leagues, listEntries, playerLists, tradeItems, trades, tradeTeams, waiverClaims, waivers } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { isIsoDay, todayIn } from '@/lib/dates';
import { withFlash, type FormState } from '@/lib/forms';
import { leagueTeams } from '@/lib/hockey/queries';
import { limitsBeforeMove } from '@/lib/office/roster-limits';
import { adminOffice, adminsOnly, audited, idOf, teamsOffice } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';
import {
  addListEntry, callUpEntry, importEntries, linkEntry, moveEntry, releaseListEntry, saveEntryNotes as saveNotes,
} from '@/lib/people/list-edit';
import { freeListSlug, getEntry, getList, listSize } from '@/lib/people/lists';
import { LIST_KINDS, OPEN_WAIVER, tradeProblem, type TradeItemShape } from '@/lib/people/movement-text';
import {
  answerTradeFor, currentSeasonId, describeItem, executeTrade, getTrade, proposeTrade, readExecuted, revertTrade, seesTrade, servingTeams,
  TradeError, undoProblem, withdrawTradeAs, type ItemInput,
} from '@/lib/people/trades';
import { canadianHolidays, whenText, type WaiverSettings } from '@/lib/people/waiver-rule';
import { claimOffWaivers, clearWaiver, getWaiver, settleWaivers, withdrawWaiverClaim } from '@/lib/people/waivers';
import { slugify } from '@/lib/text';

const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? '').trim().slice(0, max);

/** Settle waivers whose claims have closed (the pages show them as they are now). */
async function settle(leagueId: number) {
  if ((await settleWaivers(leagueId)).length) invalidateLeague(leagueId);
}

async function names(leagueId: number) {
  const tm = await leagueTeams(leagueId);
  return {
    tm,
    abbr: (id: number) => { const t = tm.get(id); return t ? t.abbr || t.name : '?'; },
    full: (id: number) => { const t = tm.get(id); return t ? `${t.city} ${t.name}`.trim() : 'a team since deleted'; },
  };
}

// ---------------------------------------------------------------------------------------------
// Trades
// ---------------------------------------------------------------------------------------------

/** The trade a form builds: the teams, then each item a team gives ("give:<team>:<kind>:<id>" = the team it goes to). */
function readTrade(fd: FormData, leagueTeamIds: Set<number>): { teamIds: number[]; items: ItemInput[] } {
  const teamIds = [...new Set(String(fd.get('teams') ?? '').split(',').map(idOf).filter((x): x is number => !!x && leagueTeamIds.has(x)))];
  const items: ItemInput[] = [];
  for (const [k, v] of fd.entries()) {
    const m = /^give:(\d+):(player|pick|list):(\d+)$/.exec(k);
    if (!m) continue;
    const from = Number(m[1]), id = Number(m[3]), kind = m[2] as 'player' | 'pick' | 'list';
    // two teams: a ticked box (the item goes to the other team); more: the team it goes to
    const to = v === 'on' && teamIds.length === 2 ? teamIds.find(t => t !== from) ?? null : idOf(v);
    if (!to) continue;
    items.push({ kind, fromTeamId: from, toTeamId: to, playerId: kind === 'player' ? id : undefined, pickId: kind === 'pick' ? id : undefined, entryId: kind === 'list' ? id : undefined });
  }
  for (const from of teamIds) {
    const d = text(fd, `other:${from}`, 300);
    const to = idOf(fd.get(`otherTo:${from}`)) ?? (teamIds.length === 2 ? teamIds.find(t => t !== from) : null);
    if (d && to) items.push({ kind: 'other', fromTeamId: from, toTeamId: to, description: d });
  }
  return { teamIds, items };
}

const shape = (i: ItemInput): TradeItemShape => ({ kind: i.kind, fromTeamId: i.fromTeamId, toTeamId: i.toTeamId, ref: i.playerId ?? i.pickId ?? i.entryId ?? i.description ?? '' });

export async function createTrade(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await teamsOffice(slug);
  const n = await names(o.league.id);
  const { teamIds, items } = readTrade(fd, new Set(n.tm.keys()));
  const problem = tradeProblem(teamIds, items.map(shape), id => n.full(id));
  if (problem) return refuse(fd, problem);
  // only the league approves; a team manager's trade goes to the other teams first
  const approve = o.isAdmin && fd.get('mode') === 'approve';
  if (!approve) {
    const by = o.isAdmin ? null : idOf(fd.get('byTeam'));
    const r = await proposeTrade(o, { teamIds, items, notes: multiline(text(fd, 'notes', 2000)) }, by, n.abbr);
    if ('error' in r) return refuse(fd, r.error);
    redirect(withFlash(`${o.base}/movement/trades/${r.id}`, { ok: r.ok }));
  }
  const date = text(fd, 'effectiveDate', 10) || todayIn(o.league.timezone);
  if (approve && !isIsoDay(date)) return refuse(fd, 'Pick the day the trade takes effect.', 'effectiveDate');
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId && items.some(i => i.kind === 'player')) return refuse(fd, 'Players move between this season’s rosters: start a season first.');
  const serving = approve ? await servingTeams(o.league.id) : new Map();
  // the roster limits: a warning after, never a refusal
  const limits = await limitsBeforeMove(o.league, seasonId, items.filter(i => i.kind === 'player').map(i => i.toTeamId));
  let id: number;
  try {
    id = await audited(o, 'movement/trades', async tx => {
      const described = [];
      for (const i of items) described.push({ ...i, description: await describeItem(tx, o.league.id, seasonId, i, n.abbr) });
      const [t] = await tx.insert(trades).values({
        leagueId: o.league.id, status: approve ? 'approved' : 'pending', seasonId, createdBy: o.viewer.id, notes: multiline(text(fd, 'notes', 2000)),
      }).returning({ id: trades.id });
      await tx.insert(tradeTeams).values(teamIds.map(teamId => ({
        tradeId: t.id, teamId, status: approve ? 'accepted' : 'pending', decidedBy: approve ? o.viewer.id : null, decidedAt: approve ? new Date() : null,
      })));
      const rows = await tx.insert(tradeItems).values(described.map(i => ({
        tradeId: t.id, fromTeamId: i.fromTeamId, toTeamId: i.toTeamId, kind: i.kind, playerId: i.playerId ?? null, pickId: i.pickId ?? null, entryId: i.entryId ?? null, description: i.description,
      }))).returning();
      if (approve) {
        const done = await executeTrade(tx, o.league.id, seasonId ?? 0, rows, date, o.viewer.id, serving, n.abbr);
        await tx.update(trades).set({ decidedBy: o.viewer.id, decidedAt: new Date(), effectiveDate: date, executed: done as unknown as Record<string, unknown> }).where(eq(trades.id, t.id));
      }
      return t.id;
    });
  } catch (e) {
    if (e instanceof TradeError) return refuse(fd, e.message);
    throw e;
  }
  invalidateLeague(o.league.id);
  const overLimits = limits ? await limits.warning() : '';
  redirect(withFlash(`${o.base}/movement/trades/${id}`, { ok: approve ? `Trade approved: the players, picks and rights have moved.${overLimits}` : 'Trade saved: it waits for each team’s answer.' }));
}

async function ownTrade(slug: string, id: number, { admin = true } = {}) {
  const o = await teamsOffice(slug);
  if (admin) adminsOnly(o);
  const t = await getTrade(o.league.id, id);
  const back = `${o.base}/movement/trades/${id}`;
  if (!t || !seesTrade(o, t)) redirect(withFlash(`${o.base}/movement/trades`, { err: 'That trade is gone.' }));
  return { o, t, back };
}

/** A team's answer: from its manager, or recorded by the office (the team told the league). */
export async function answerTrade(slug: string, id: number, teamId: number, accept: boolean): Promise<void> {
  const { o, back } = await ownTrade(slug, id, { admin: false });
  const n = await names(o.league.id);
  const r = await answerTradeFor(o, id, teamId, accept, n.full);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

export async function approveTrade(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  if (t.status !== 'pending' && t.status !== 'league') redirect(withFlash(back, { err: 'This trade has been decided already.' }));
  const date = text(fd, 'effectiveDate', 10);
  if (!isIsoDay(date)) redirect(withFlash(back, { err: 'Pick the day the trade takes effect.' }));
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId && t.items.some(i => i.kind === 'player')) redirect(withFlash(back, { err: 'Players move between this season’s rosters: start a season first.' }));
  const [n, serving] = await Promise.all([names(o.league.id), servingTeams(o.league.id)]);
  // the roster limits: a warning after, never a refusal
  const limits = await limitsBeforeMove(o.league, seasonId, t.items.filter(i => i.kind === 'player').map(i => i.toTeamId));
  try {
    await audited(o, `movement/trades/${t.id}`, async tx => {
      const done = await executeTrade(tx, o.league.id, seasonId ?? 0, t.items, date, o.viewer.id, serving, n.abbr);
      await tx.update(tradeTeams).set({ status: 'accepted', decidedBy: o.viewer.id, decidedAt: new Date() })
        .where(and(eq(tradeTeams.tradeId, t.id), eq(tradeTeams.status, 'pending')));
      await tx.update(trades).set({
        status: 'approved', seasonId: seasonId ?? t.seasonId, decidedBy: o.viewer.id, decidedAt: new Date(), effectiveDate: date,
        executed: done as unknown as Record<string, unknown>, leagueNote: multiline(text(fd, 'leagueNote', 500)),
      }).where(eq(trades.id, t.id));
    });
  } catch (e) {
    if (e instanceof TradeError) redirect(withFlash(back, { err: `Nothing moved: ${e.message}` }));
    throw e;
  }
  invalidateLeague(o.league.id);
  const overLimits = limits ? await limits.warning() : '';
  redirect(withFlash(back, { ok: `Trade approved: the players, picks and rights have moved.${overLimits}` }));
}

export async function rejectTrade(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  if (t.status !== 'pending' && t.status !== 'league') redirect(withFlash(back, { err: 'This trade has been decided already.' }));
  await audited(o, `movement/trades/${t.id}`, tx => tx.update(trades)
    .set({ status: 'rejected', decidedBy: o.viewer.id, decidedAt: new Date(), leagueNote: multiline(text(fd, 'leagueNote', 500)) || 'Not approved by the league' })
    .where(eq(trades.id, t.id)));
  redirect(withFlash(back, { ok: 'The league turned the trade down.' }));
}

export async function withdrawTrade(slug: string, id: number): Promise<void> {
  const { o, back } = await ownTrade(slug, id, { admin: false });
  const r = await withdrawTradeAs(o, id);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

export async function undoTrade(slug: string, id: number): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  const done = readExecuted(t.executed);
  if (t.status !== 'approved' || !done) redirect(withFlash(back, { err: 'Only an approved trade can be undone.' }));
  const problem = await undoProblem(db, t, done);
  if (problem) redirect(withFlash(back, { err: problem }));
  // the roster limits: the players go back to the teams that gave them (a warning after, never a refusal)
  const limits = await limitsBeforeMove(o.league, t.seasonId, t.items.filter(i => i.kind === 'player').map(i => i.fromTeamId));
  await audited(o, `movement/trades/${t.id}`, async tx => {
    await revertTrade(tx, done);
    await tx.update(trades).set({ status: 'league', decidedBy: null, decidedAt: null, effectiveDate: null, executed: null }).where(eq(trades.id, t.id));
  });
  invalidateLeague(o.league.id);
  const overLimits = limits ? await limits.warning() : '';
  redirect(withFlash(back, { ok: `Undone: everyone is back where they were. The trade waits for the league again.${overLimits}` }));
}

// ---------------------------------------------------------------------------------------------
// Waivers
// ---------------------------------------------------------------------------------------------

const MAX_HOLIDAYS = 80;

export async function saveWaiverRule(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const int = (k: string, lo: number, hi: number) => {
    const v = text(fd, k, 4);
    if (!v) return null;
    const x = Number(v);
    return Number.isInteger(x) && x >= lo && x <= hi ? x : NaN;
  };
  const ageMin = int('ageMin', 10, 30), ageMax = int('ageMax', 10, 30), days = int('days', 1, 15), hour = int('hour', 0, 23);
  if (Number.isNaN(ageMin)) return refuse(fd, 'Ages go from 10 to 30.', 'ageMin');
  if (Number.isNaN(ageMax)) return refuse(fd, 'Ages go from 10 to 30.', 'ageMax');
  if (ageMin != null && ageMax != null && ageMin > ageMax) return refuse(fd, 'The youngest age is above the oldest.', 'ageMin');
  if (days == null || Number.isNaN(days)) return refuse(fd, 'Claims stay open 1 to 15 business days.', 'days');
  if (hour == null || Number.isNaN(hour)) return refuse(fd, 'Pick the hour claims close.', 'hour');
  const places = String(fd.get('places') ?? '').split(/[\r\n;]+/).map(l => l.trim().slice(0, 80)).filter(Boolean).slice(0, 60);
  const holidays: { date: string; name: string | null }[] = [];
  for (const line of String(fd.get('holidays') ?? '').split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    const m = /^(\d{4}-\d{2}-\d{2})\s*[,:–-]?\s*(.*)$/.exec(raw);
    if (!m || !isIsoDay(m[1])) return refuse(fd, `“${raw.slice(0, 40)}” isn’t a date (write 2026-12-25 Christmas Day).`, 'holidays');
    if (!holidays.some(h => h.date === m[1])) holidays.push({ date: m[1], name: m[2].trim().slice(0, 60) || null });
  }
  if (fd.get('addHolidays')) {
    const y = Number(todayIn(o.league.timezone).slice(0, 4));
    for (const year of [y, y + 1]) for (const h of canadianHolidays(year)) if (!holidays.some(x => x.date === h.date)) holidays.push(h);
  }
  holidays.sort((a, b) => a.date.localeCompare(b.date));
  const rule: WaiverSettings = {
    on: fd.get('on') === 'on', places, ageMin, ageMax, ageOn: fd.get('ageOn') === 'today' ? 'today' : 'season', days, hour,
    order: fd.get('order') === 'first' ? 'first' : 'standings', holidays: holidays.slice(-MAX_HOLIDAYS),
  };
  await audited(o, 'movement/waivers', tx => tx.update(leagues)
    .set({ settings: sql`${leagues.settings} || jsonb_build_object('waivers', ${JSON.stringify(rule)}::jsonb)` }).where(eq(leagues.id, o.league.id)));
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: fd.get('addHolidays') ? 'Saved, with Canada’s holidays for this year and next.' : 'Saved. New waivers follow this rule; players on waivers now keep their closing time.' };
}

async function ownWaiver(slug: string, id: number, { admin = true } = {}) {
  const o = await teamsOffice(slug);
  if (admin) adminsOnly(o);
  await settle(o.league.id);
  const w = await getWaiver(o.league.id, id);
  const back = `${o.base}/movement/waivers/${id}`;
  if (!w) redirect(withFlash(`${o.base}/movement/waivers`, { err: 'Those waivers are gone.' }));
  return { o, w, back };
}

/** A team's claim: from its manager, or recorded by the office (the team told the league). */
export async function claimWaiver(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id, { admin: false });
  const teamId = idOf(fd.get('teamId'));
  const n = await names(o.league.id);
  if (!teamId || !n.tm.has(teamId)) redirect(withFlash(back, { err: 'Pick the team making the claim.' }));
  const r = await claimOffWaivers(o, w.id, teamId, multiline(text(fd, 'note', 500)), n.full);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

export async function withdrawClaim(slug: string, id: number, claimId: number): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id, { admin: false });
  const r = await withdrawWaiverClaim(o, w.id, claimId);
  if ('ok' in r) await settle(o.league.id);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

export async function decideClaim(slug: string, id: number, claimId: number, approve: boolean, fd: FormData): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id);
  const c = w.claims.find(x => x.id === claimId);
  if (!c || c.status !== 'pending') redirect(withFlash(back, { err: 'That claim has been decided already.' }));
  if (!OPEN_WAIVER.includes(w.status)) redirect(withFlash(back, { err: `${w.name} is no longer on waivers.` }));
  const n = await names(o.league.id);
  const note = multiline(text(fd, 'leagueNote', 500));
  const now = new Date();
  if (!approve) {
    await audited(o, `movement/waivers/${w.id}`, async tx => {
      await tx.update(waiverClaims).set({ status: 'rejected', decidedAt: now, decidedBy: o.viewer.id, leagueNote: note }).where(eq(waiverClaims.id, c.id));
      const others = w.claims.filter(x => x.id !== c.id && x.status === 'pending');
      if (!others.length && w.clearsAt <= now) await clearWaiver(tx, w, now, o.viewer.id);
    });
    invalidateLeague(o.league.id);
    redirect(withFlash(back, { ok: `The ${n.full(c.teamId)}’ claim is turned down.` }));
  }
  if (w.clearsAt > now) redirect(withFlash(back, { err: `Claims close ${whenText(w.clearsAt, o.league.timezone)}: the league decides them then, so every team has its chance.` }));
  const list = w.listId ? await getList(o.league.id, w.listId) : null;
  if (list?.maxSize && (await listSize(db, list.id, c.teamId)) >= list.maxSize) {
    redirect(withFlash(back, { err: `The ${n.full(c.teamId)} ${list.name} is full (${list.maxSize} players): they release someone first, or the claim is turned down.` }));
  }
  if (!w.entryId || !(await getEntry(o.league.id, w.entryId))) redirect(withFlash(back, { err: `${w.name} is no longer on the list.` }));
  await audited(o, `movement/waivers/${w.id}`, async tx => {
    await tx.update(listEntries).set({ teamId: c.teamId, notes: `Claimed off waivers from the ${n.full(w.teamId)}`, addedBy: c.createdBy, addedAt: now }).where(eq(listEntries.id, w.entryId!));
    await tx.update(waiverClaims).set({ status: 'approved', decidedAt: now, decidedBy: o.viewer.id, leagueNote: note }).where(eq(waiverClaims.id, c.id));
    await tx.update(waiverClaims).set({ status: 'closed', decidedAt: now }).where(and(eq(waiverClaims.waiverId, w.id), eq(waiverClaims.status, 'pending')));
    await tx.update(waivers).set({ status: 'claimed', claimId: c.id, endedAt: now, endedBy: o.viewer.id }).where(eq(waivers.id, w.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${w.name} goes to the ${n.full(c.teamId)}.` }));
}

/** Close claims now (the league agreed to shorten the waivers). */
export async function endWaiverNow(slug: string, id: number): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id);
  if (w.status !== 'on') redirect(withFlash(back, { err: 'Claims are closed already.' }));
  await audited(o, `movement/waivers/${w.id}`, tx => tx.update(waivers)
    .set({ clearsAt: new Date(), note: sql`coalesce(${waivers.note}, 'Claims closed early by the league')` }).where(and(eq(waivers.id, w.id), eq(waivers.status, 'on'))));
  await settle(o.league.id);
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: w.pendingClaims ? 'Claims are closed: decide them below.' : `Claims are closed: with none, ${w.name} is released.` }));
}

/** Take a player off waivers: back on the team's list (a mistake put right). */
export async function cancelWaiver(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id);
  if (!OPEN_WAIVER.includes(w.status)) redirect(withFlash(back, { err: `${w.name} is no longer on waivers.` }));
  const now = new Date();
  await audited(o, `movement/waivers/${w.id}`, async tx => {
    await tx.update(waiverClaims).set({ status: 'closed', decidedAt: now }).where(and(eq(waiverClaims.waiverId, w.id), eq(waiverClaims.status, 'pending')));
    await tx.update(waivers).set({ status: 'cancelled', endedAt: now, endedBy: o.viewer.id, note: multiline(text(fd, 'note', 500)) }).where(eq(waivers.id, w.id));
  });
  redirect(withFlash(back, { ok: `${w.name} is back on the list: the waivers are cancelled.` }));
}

// ---------------------------------------------------------------------------------------------
// Player lists
// ---------------------------------------------------------------------------------------------

function listFields(fd: FormData) {
  const max = Number(text(fd, 'maxSize', 4));
  const kind = text(fd, 'kind', 20);
  return {
    name: text(fd, 'name', 80),
    description: multiline(text(fd, 'description', 600)),
    kind: Object.hasOwn(LIST_KINDS, kind) ? kind : 'custom',
    maxSize: Number.isInteger(max) && max > 0 && max <= 500 ? max : null,
    exclusive: fd.get('exclusive') === 'on',
    public: fd.get('public') === 'on',
    teamEditable: fd.get('teamEditable') === 'on',
    locked: fd.get('locked') === 'on',
  };
}

export async function createList(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const f = listFields(fd);
  if (!f.name) return refuse(fd, 'Give the list a name.', 'name');
  const s = await freeListSlug(o.league.id, slugify(f.name, 60) || 'list');
  const id = await audited(o, 'movement/lists', async tx => {
    const [{ m }] = await tx.select({ m: sql<number>`coalesce(max(${playerLists.sortOrder}), 0)`.mapWith(Number) }).from(playerLists).where(eq(playerLists.leagueId, o.league.id));
    const [l] = await tx.insert(playerLists).values({ leagueId: o.league.id, slug: s, sortOrder: m + 10, ...f }).returning({ id: playerLists.id });
    return l.id;
  });
  redirect(withFlash(`${o.base}/movement/lists/${id}`, { ok: `${f.name} is ready: add each team’s players.` }));
}

export async function saveList(slug: string, id: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const l = await getList(o.league.id, id);
  if (!l) return refuse(fd, 'That list is gone.');
  const f = listFields(fd);
  if (!f.name) return refuse(fd, 'Give the list a name.', 'name');
  await audited(o, `movement/lists/${l.id}`, tx => tx.update(playerLists).set(f).where(and(eq(playerLists.id, l.id), eq(playerLists.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: 'Saved.' };
}

export async function deleteList(slug: string, id: number): Promise<void> {
  const o = await adminOffice(slug);
  const l = await getList(o.league.id, id);
  if (!l) redirect(withFlash(`${o.base}/movement/lists`, { err: 'That list is gone already.' }));
  await audited(o, `movement/lists/${l.id}`, tx => tx.delete(playerLists).where(and(eq(playerLists.id, l.id), eq(playerLists.leagueId, o.league.id))));
  await settle(o.league.id);
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/movement/lists`, { ok: `${l.name} is deleted.` }));
}

/** Where a list form goes back to: the team's part of the list. */
const listUrl = (o: { base: string; isAdmin: boolean }, listId: number, teamId: number | null) => `${o.base}/movement/lists/${listId}${teamId && o.isAdmin ? `?team=${teamId}` : ''}`;

/** The team a list form is for: any team for the league, a team manager's own (their first, if several). */
function listTeam(o: { isAdmin: boolean; teamIds: number[] }, fd: FormData, teams: Map<number, unknown>): number | null {
  const asked = idOf(fd.get('teamId'));
  if (o.isAdmin) return asked && teams.has(asked) ? asked : null;
  return asked && o.teamIds.includes(asked) ? asked : o.teamIds[0] ?? null;
}

export async function addEntry(slug: string, listId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await teamsOffice(slug);
  const list = await getList(o.league.id, listId);
  if (!list) return refuse(fd, 'That list is gone.');
  const n = await names(o.league.id);
  const teamId = listTeam(o, fd, n.tm);
  if (!teamId) return refuse(fd, 'Pick the team.', 'teamId');
  const r = await addListEntry(o, list, teamId, {
    playerId: idOf(fd.get('playerId')), firstName: text(fd, 'firstName', 60), lastName: text(fd, 'lastName', 60), position: text(fd, 'position', 3),
    birthdate: text(fd, 'birthdate', 10), hometown: text(fd, 'hometown', 80), currentTeam: text(fd, 'currentTeam', 80), notes: multiline(text(fd, 'notes', 500)),
  }, { force: fd.get('force') === 'on' });
  if ('error' in r) return refuse(fd, r.error, r.field);
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: r.ok };
}

/** Players from a spreadsheet onto a team's part of the list. */
export async function importListEntries(slug: string, listId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await teamsOffice(slug);
  const list = await getList(o.league.id, listId);
  if (!list) return refuse(fd, 'That list is gone.');
  const n = await names(o.league.id);
  const teamId = listTeam(o, fd, n.tm);
  if (!teamId) return refuse(fd, 'Pick the team for the imported players.', 'teamId');
  const file = fd.get('file');
  const csv = file instanceof File && file.size ? (file.size > 1_000_000 ? '' : await file.text()) : String(fd.get('csv') ?? '');
  if (!csv.trim()) return refuse(fd, 'Choose a spreadsheet saved as CSV (1 MB at most), or paste its rows.', 'file');
  const r = await importEntries(o, list, teamId, csv);
  if ('error' in r) return refuse(fd, r.error);
  if (r.added) invalidateLeague(o.league.id);
  refresh();
  const skipped = r.problems.length ? ` Skipped ${r.problems.length}: ${r.problems.slice(0, 4).join('; ')}${r.problems.length > 4 ? '…' : ''}` : '';
  return r.added ? { ok: true, message: `Added ${r.added} player${r.added === 1 ? '' : 's'}.${skipped}` } : refuse(fd, `Nobody was added.${skipped}`);
}

async function entryBack(o: { base: string; isAdmin: boolean; league: { id: number } }, entryId: number) {
  const e = await getEntry(o.league.id, entryId);
  return e ? listUrl(o, e.listId, e.teamId) : `${o.base}/movement/lists`;
}

/**
 * A team lets a player on a list go. From a protected list, a player the waiver rule covers goes on
 * waivers; anyone else is released at once. The league may release a player at once anyway (skip).
 */
export async function releaseEntry(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await teamsOffice(slug);
  const back = await entryBack(o, entryId);
  const r = await releaseListEntry(o, entryId, { skip: fd.get('skip') === 'on' });
  if ('error' in r) redirect(withFlash(back, { err: r.error }));
  invalidateLeague(o.league.id);
  redirect(withFlash(r.waiverId ? `${o.base}/movement/waivers/${r.waiverId}` : back, { ok: r.ok }));
}

export async function saveEntryNotes(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await teamsOffice(slug);
  const back = await entryBack(o, entryId);
  const r = await saveNotes(o, entryId, { notes: multiline(text(fd, 'notes', 500)), currentTeam: text(fd, 'currentTeam', 80) });
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

/** An outside player on a list gets a player profile in the league. */
export async function linkListEntry(slug: string, entryId: number): Promise<void> {
  const o = await teamsOffice(slug);
  const back = await entryBack(o, entryId);
  const r = await linkEntry(o, entryId);
  if ('ok' in r) invalidateLeague(o.league.id);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

/** Call a listed player up as an affiliate (AP) on the team's roster this season. */
export async function callUpListEntry(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await teamsOffice(slug);
  const back = await entryBack(o, entryId);
  const r = await callUpEntry(o, entryId, text(fd, 'number', 3) || null);
  if ('ok' in r) invalidateLeague(o.league.id);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}

/** The league moves an entry to another team's part of the list. */
export async function moveListEntry(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await teamsOffice(slug);
  adminsOnly(o);
  const back = await entryBack(o, entryId);
  const to = idOf(fd.get('toTeamId'));
  const r = to ? await moveEntry(o, entryId, to) : { error: 'Pick the team.' };
  if ('ok' in r) invalidateLeague(o.league.id);
  redirect(withFlash(back, 'error' in r ? { err: r.error } : { ok: r.ok }));
}
