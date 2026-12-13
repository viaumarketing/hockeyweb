'use server';
// Player movement in the league office: trades, waivers and player lists. League admins only.
import { and, eq, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { leagues, listEntries, playerLists, players, tradeItems, trades, tradeTeams, waiverClaims, waivers } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { isIsoDay, todayIn } from '@/lib/dates';
import { withFlash, type FormState } from '@/lib/forms';
import { leagueTeams } from '@/lib/hockey/queries';
import { adminOffice, audited, idOf } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';
import { freeListSlug, getEntry, getList, holder, listSize, openWaiverOf } from '@/lib/people/lists';
import { LIST_KINDS, OPEN_WAIVER, POSITIONS, tradeProblem, type TradeItemShape } from '@/lib/people/movement-text';
import {
  currentSeasonId, describeItem, executeTrade, getTrade, readExecuted, revertTrade, servingTeams, TradeError, undoProblem, type ItemInput,
} from '@/lib/people/trades';
import { canadianHolidays, checkWaiver, closesAt, whenText, type WaiverSettings } from '@/lib/people/waiver-rule';
import { clearWaiver, getWaiver, leagueRule, settleWaivers } from '@/lib/people/waivers';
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
  const o = await adminOffice(slug);
  const n = await names(o.league.id);
  const { teamIds, items } = readTrade(fd, new Set(n.tm.keys()));
  const problem = tradeProblem(teamIds, items.map(shape), id => n.full(id));
  if (problem) return refuse(fd, problem);
  const approve = fd.get('mode') === 'approve';
  const date = text(fd, 'effectiveDate', 10) || todayIn(o.league.timezone);
  if (approve && !isIsoDay(date)) return refuse(fd, 'Pick the day the trade takes effect.', 'effectiveDate');
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId && items.some(i => i.kind === 'player')) return refuse(fd, 'Players move between this season’s rosters: start a season first.');
  const serving = approve ? await servingTeams(o.league.id) : new Map();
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
  redirect(withFlash(`${o.base}/movement/trades/${id}`, { ok: approve ? 'Trade approved: the players, picks and rights have moved.' : 'Trade saved: it waits for each team’s answer.' }));
}

async function ownTrade(slug: string, id: number) {
  const o = await adminOffice(slug);
  const t = await getTrade(o.league.id, id);
  const back = `${o.base}/movement/trades/${id}`;
  if (!t) redirect(withFlash(`${o.base}/movement/trades`, { err: 'That trade is gone.' }));
  return { o, t, back };
}

/** The office records a team's answer (the team told the league). */
export async function answerTrade(slug: string, id: number, teamId: number, accept: boolean): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  if (t.status !== 'pending') redirect(withFlash(back, { err: 'This trade no longer waits for the teams.' }));
  const side = t.teams.find(x => x.teamId === teamId);
  if (!side || side.status !== 'pending') redirect(withFlash(back, { err: 'That team has answered already.' }));
  const n = await names(o.league.id);
  await audited(o, `movement/trades/${t.id}`, async tx => {
    await tx.update(tradeTeams).set({ status: accept ? 'accepted' : 'rejected', decidedBy: o.viewer.id, decidedAt: new Date() })
      .where(and(eq(tradeTeams.tradeId, t.id), eq(tradeTeams.teamId, teamId)));
    if (!accept) {
      await tx.update(trades).set({ status: 'rejected', decidedAt: new Date(), leagueNote: `Turned down by the ${n.full(teamId)}` }).where(eq(trades.id, t.id));
    } else if (t.teams.every(x => x.teamId === teamId || x.status === 'accepted')) {
      await tx.update(trades).set({ status: 'league' }).where(eq(trades.id, t.id));
    }
  });
  redirect(withFlash(back, { ok: accept ? `Recorded: the ${n.full(teamId)} accept.` : `Recorded: the ${n.full(teamId)} turned it down, so the trade is off.` }));
}

export async function approveTrade(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  if (t.status !== 'pending' && t.status !== 'league') redirect(withFlash(back, { err: 'This trade has been decided already.' }));
  const date = text(fd, 'effectiveDate', 10);
  if (!isIsoDay(date)) redirect(withFlash(back, { err: 'Pick the day the trade takes effect.' }));
  const seasonId = await currentSeasonId(o.league.id);
  if (!seasonId && t.items.some(i => i.kind === 'player')) redirect(withFlash(back, { err: 'Players move between this season’s rosters: start a season first.' }));
  const [n, serving] = await Promise.all([names(o.league.id), servingTeams(o.league.id)]);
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
  redirect(withFlash(back, { ok: 'Trade approved: the players, picks and rights have moved.' }));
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
  const { o, t, back } = await ownTrade(slug, id);
  if (t.status !== 'pending' && t.status !== 'league') redirect(withFlash(back, { err: 'This trade has been decided already.' }));
  await audited(o, `movement/trades/${t.id}`, tx => tx.update(trades).set({ status: 'cancelled', decidedBy: o.viewer.id, decidedAt: new Date() }).where(eq(trades.id, t.id)));
  redirect(withFlash(back, { ok: 'Trade withdrawn.' }));
}

export async function undoTrade(slug: string, id: number): Promise<void> {
  const { o, t, back } = await ownTrade(slug, id);
  const done = readExecuted(t.executed);
  if (t.status !== 'approved' || !done) redirect(withFlash(back, { err: 'Only an approved trade can be undone.' }));
  const problem = await undoProblem(db, t, done);
  if (problem) redirect(withFlash(back, { err: problem }));
  await audited(o, `movement/trades/${t.id}`, async tx => {
    await revertTrade(tx, done);
    await tx.update(trades).set({ status: 'league', decidedBy: null, decidedAt: null, effectiveDate: null, executed: null }).where(eq(trades.id, t.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: 'Undone: everyone is back where they were. The trade waits for the league again.' }));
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

async function ownWaiver(slug: string, id: number) {
  const o = await adminOffice(slug);
  await settle(o.league.id);
  const w = await getWaiver(o.league.id, id);
  const back = `${o.base}/movement/waivers/${id}`;
  if (!w) redirect(withFlash(`${o.base}/movement/waivers`, { err: 'Those waivers are gone.' }));
  return { o, w, back };
}

/** The office records a team's claim (the team told the league). */
export async function claimWaiver(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id);
  const teamId = idOf(fd.get('teamId'));
  const n = await names(o.league.id);
  if (!teamId || !n.tm.has(teamId)) redirect(withFlash(back, { err: 'Pick the team making the claim.' }));
  if (w.status !== 'on' || w.clearsAt.getTime() <= Date.now()) redirect(withFlash(back, { err: `Claims for ${w.name} are closed.` }));
  if (w.teamId === teamId) redirect(withFlash(back, { err: `The ${n.full(teamId)} released ${w.name}, so they can’t claim the player.` }));
  const list = w.listId ? await getList(o.league.id, w.listId) : null;
  if (list?.maxSize && (await listSize(db, list.id, teamId)) >= list.maxSize) {
    redirect(withFlash(back, { err: `The ${n.full(teamId)} ${list.name} is full (${list.maxSize} players): they need to release someone first.` }));
  }
  const old = w.claims.find(c => c.teamId === teamId);
  if (old?.status === 'pending') redirect(withFlash(back, { err: `The ${n.full(teamId)} have claimed ${w.name} already.` }));
  if (old?.status === 'rejected') redirect(withFlash(back, { err: `The league turned down the ${n.full(teamId)}’ claim.` }));
  const row = { status: 'pending', note: multiline(text(fd, 'note', 500)), createdAt: new Date(), createdBy: o.viewer.id, decidedAt: null, decidedBy: null, leagueNote: null };
  await audited(o, `movement/waivers/${w.id}`, tx => (old
    ? tx.update(waiverClaims).set(row).where(eq(waiverClaims.id, old.id))
    : tx.insert(waiverClaims).values({ waiverId: w.id, teamId, ...row })));
  redirect(withFlash(back, { ok: `Claim recorded for the ${n.full(teamId)}.` }));
}

export async function withdrawClaim(slug: string, id: number, claimId: number): Promise<void> {
  const { o, w, back } = await ownWaiver(slug, id);
  const c = w.claims.find(x => x.id === claimId);
  if (!c || c.status !== 'pending') redirect(withFlash(back, { err: 'That claim has been decided already.' }));
  await audited(o, `movement/waivers/${w.id}`, tx => tx.update(waiverClaims).set({ status: 'withdrawn', decidedAt: new Date(), decidedBy: o.viewer.id }).where(eq(waiverClaims.id, c.id)));
  await settle(o.league.id);
  redirect(withFlash(back, { ok: 'Claim withdrawn.' }));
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

export async function addEntry(slug: string, listId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const list = await getList(o.league.id, listId);
  if (!list) return refuse(fd, 'That list is gone.');
  const n = await names(o.league.id);
  const teamId = idOf(fd.get('teamId'));
  if (!teamId || !n.tm.has(teamId)) return refuse(fd, 'Pick the team.', 'teamId');
  const pid = idOf(fd.get('playerId'));
  const row = {
    leagueId: o.league.id, listId: list.id, teamId, playerId: null as number | null, firstName: null as string | null, lastName: null as string | null,
    position: null as string | null, birthdate: null as string | null, hometown: null as string | null,
    currentTeam: text(fd, 'currentTeam', 80) || null, notes: multiline(text(fd, 'notes', 500)), addedBy: o.viewer.id,
  };
  if (pid) {
    const [p] = await db.select({ id: players.id }).from(players).where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1);
    if (!p) return refuse(fd, 'That player isn’t in this league.', 'playerId');
    row.playerId = p.id;
  } else {
    row.firstName = text(fd, 'firstName', 60);
    row.lastName = text(fd, 'lastName', 60);
    if (!row.firstName) return refuse(fd, 'Type the first name, or pick a player of the league.', 'firstName');
    if (!row.lastName) return refuse(fd, 'Type the last name.', 'lastName');
    const pos = text(fd, 'position', 3).toUpperCase();
    row.position = POSITIONS.includes(pos) ? pos : null;
    const b = text(fd, 'birthdate', 10);
    if (b && !isIsoDay(b)) return refuse(fd, 'Pick a birth date, or leave it empty.', 'birthdate');
    row.birthdate = b || null;
    row.hometown = text(fd, 'hometown', 80) || null;
  }
  const mine = await db.select({ playerId: listEntries.playerId, first: listEntries.firstName, last: listEntries.lastName, birthdate: listEntries.birthdate })
    .from(listEntries).where(and(eq(listEntries.listId, list.id), eq(listEntries.teamId, teamId)));
  const low = (v: unknown) => String(v ?? '').toLowerCase();
  if (row.playerId ? mine.some(e => e.playerId === row.playerId)
    : mine.some(e => !e.playerId && low(e.first) === low(row.firstName) && low(e.last) === low(row.lastName) && (!e.birthdate || !row.birthdate || e.birthdate === row.birthdate))) {
    return refuse(fd, 'That player is on this team’s list already.');
  }
  if (list.maxSize && (await listSize(db, list.id, teamId)) >= list.maxSize) return refuse(fd, `The ${n.full(teamId)} part of this list is full (${list.maxSize} players).`);
  const other = await holder(db, list, teamId, { playerId: row.playerId, first: row.firstName, last: row.lastName, birthdate: row.birthdate });
  if (other) {
    if (await openWaiverOf(db, other.id)) return refuse(fd, 'That player is on waivers: record a claim on the Waivers page instead.');
    return refuse(fd, `Already on the ${n.full(other.teamId)} ${list.name}.`);
  }
  await audited(o, `movement/lists/${list.id}`, tx => tx.insert(listEntries).values(row));
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: `Added to the ${n.full(teamId)} ${list.name}.` };
}

/**
 * A team lets a player on a list go. From a protected list, a player the waiver rule covers goes on
 * waivers; anyone else is released at once. The league may release a player at once anyway (skip).
 */
export async function releaseEntry(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const e = await getEntry(o.league.id, entryId);
  if (!e) redirect(withFlash(`${o.base}/movement/lists`, { err: 'That player is off the list already.' }));
  const back = `${o.base}/movement/lists/${e.listId}?team=${e.teamId}`;
  if (e.waiver) redirect(withFlash(back, { err: `${e.name} is on waivers: claims close ${whenText(e.waiver.clearsAt, o.league.timezone)}.` }));
  const list = await getList(o.league.id, e.listId);
  const rule = await leagueRule(o.league);
  const today = todayIn(o.league.timezone);
  const check = list?.kind === 'protected' ? checkWaiver({ birthdate: e.birthdate, hometown: e.hometown }, rule, today) : { applies: false, text: '' };
  if (check.applies && fd.get('skip') !== 'on') {
    const now = new Date();
    const season = await currentSeasonId(o.league.id);
    const id = await audited(o, `movement/lists/${e.listId}`, async tx => {
      const [w] = await tx.insert(waivers).values({
        leagueId: o.league.id, entryId: e.id, listId: e.listId, teamId: e.teamId, seasonId: season, playerId: e.external ? null : e.playerId,
        firstName: e.first, lastName: e.last, position: e.position, birthdate: e.birthdate, hometown: e.hometown, reason: check.text,
        placedAt: now, placedBy: o.viewer.id, clearsAt: closesAt(now, rule, o.league.timezone).at, status: 'on',
      }).returning({ id: waivers.id });
      return w.id;
    });
    invalidateLeague(o.league.id);
    redirect(withFlash(`${o.base}/movement/waivers/${id}`, { ok: `${e.name} is on waivers (${check.text.toLowerCase()}).` }));
  }
  await audited(o, `movement/lists/${e.listId}`, tx => tx.delete(listEntries).where(and(eq(listEntries.id, e.id), eq(listEntries.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${e.name} is released.` }));
}

export async function saveEntryNotes(slug: string, entryId: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const e = await getEntry(o.league.id, entryId);
  if (!e) redirect(withFlash(`${o.base}/movement/lists`, { err: 'That player is off the list.' }));
  await audited(o, `movement/lists/${e.listId}`, tx => tx.update(listEntries)
    .set({ notes: multiline(text(fd, 'notes', 500)), currentTeam: text(fd, 'currentTeam', 80) || null }).where(eq(listEntries.id, e.id)));
  redirect(withFlash(`${o.base}/movement/lists/${e.listId}?team=${e.teamId}`, { ok: `Saved ${e.name}’s notes.` }));
}
