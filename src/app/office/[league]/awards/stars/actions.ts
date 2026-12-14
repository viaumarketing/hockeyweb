'use server';
// Players of the week and month in the league office: approve a period's picks (the site shows
// them), take them back off, swap in another player or leave a pick out, have the stats pick again,
// and turn the weekly or monthly picks off. League admins only.
import { and, eq, isNull } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { leagues, players, seasons, starPicks } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { isIsoDay } from '@/lib/dates';
import { withFlash } from '@/lib/forms';
import { adminOffice, audited, idOf } from '@/lib/people/context';
import { isPeriod, isSlot, PERIOD_TITLE, periodName, periodOf, SLOT_LABEL, slotTitle, type StarPeriod, type StarSlot } from '@/lib/people/star-rules';
import { periodBoard, periodPicks, suggestStars } from '@/lib/people/stars';
import { starsApproved } from '@/lib/social/hooks';

const pageOf = (base: string, period: StarPeriod, start?: string, seasonId?: number) => {
  const q = new URLSearchParams({ period });
  if (seasonId) q.set('season', String(seasonId));
  if (start) q.set('start', start);
  return `${base}/awards/stars?${q}`;
};

async function setup(slug: string, period: string, start: string) {
  const o = await adminOffice(slug);
  if (!isPeriod(period) || !isIsoDay(start)) redirect(withFlash(`${o.base}/awards/stars`, { err: 'That week or month isn’t one the league has.' }));
  const range = periodOf(period, start);
  return { o, period, range, name: periodName(period, range.start, range.end), title: PERIOD_TITLE[period] };
}

async function ownSeason(leagueId: number, seasonId: number) {
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.id, seasonId), eq(seasons.leagueId, leagueId))).limit(1);
  return s ?? null;
}

export async function approveStars(slug: string, period: string, start: string): Promise<void> {
  const { o, range, name, title, period: p } = await setup(slug, period, start);
  const rows = await periodPicks(o.league.id, p, range.start);
  const back = pageOf(o.base, p, range.start, rows[0]?.seasonId);
  if (!rows.some(r => r.playerId)) redirect(withFlash(back, { err: `There are no picks for ${name} to approve.` }));
  if (rows.every(r => r.approvedAt)) redirect(withFlash(back, { ok: `${title}, ${name}: on the site already.` }));
  await audited(o, 'players of the week', tx => tx.update(starPicks).set({ approvedAt: new Date(), approvedBy: o.viewer.id, updatedAt: new Date() })
    .where(and(eq(starPicks.leagueId, o.league.id), eq(starPicks.period, p), eq(starPicks.startsOn, range.start), isNull(starPicks.approvedAt))));
  invalidateLeague(o.league.id);
  // the league's social media accounts post them with their picture (src/lib/social)
  await starsApproved(o.league.id, p, range.start);
  redirect(withFlash(back, { ok: `${title}, ${name}: approved and on the site.` }));
}

export async function unapproveStars(slug: string, period: string, start: string): Promise<void> {
  const { o, range, name, title, period: p } = await setup(slug, period, start);
  const rows = await periodPicks(o.league.id, p, range.start);
  const back = pageOf(o.base, p, range.start, rows[0]?.seasonId);
  if (!rows.some(r => r.approvedAt)) redirect(withFlash(back, { ok: `${title}, ${name}: not on the site.` }));
  await audited(o, 'players of the week', tx => tx.update(starPicks).set({ approvedAt: null, approvedBy: null, updatedAt: new Date() })
    .where(and(eq(starPicks.leagueId, o.league.id), eq(starPicks.period, p), eq(starPicks.startsOn, range.start))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${title}, ${name}: taken off the site. Approve them again when they’re ready.` }));
}

/** Another player for one pick (playerId), or none: the office leaves the pick out. */
export async function chooseStar(slug: string, period: string, start: string, slot: string, seasonId: number, fd: FormData): Promise<void> {
  const { o, range, name, period: p } = await setup(slug, period, start);
  const back = pageOf(o.base, p, range.start, seasonId);
  if (!isSlot(slot) || !(await ownSeason(o.league.id, seasonId))) redirect(withFlash(back, { err: 'That pick isn’t one the league has.' }));
  const s = slot as StarSlot;
  const raw = String(fd.get('playerId') ?? '');
  const rows = await periodPicks(o.league.id, p, range.start);
  const was = rows.find(r => r.slot === s);
  const approvedAt = rows.find(r => r.approvedAt)?.approvedAt ?? null;
  let set: { playerId: number | null; teamId: number | null; line: typeof starPicks.$inferInsert.line };
  let said: string;
  if (raw === 'none') {
    if (was && !was.playerId) redirect(withFlash(back, { ok: `The ${slotTitle(s, p).toLowerCase()} is left out already.` }));
    set = { playerId: null, teamId: null, line: null };
    said = `No ${slotTitle(s, p).toLowerCase()} for ${name}.`;
  } else {
    const pid = idOf(raw);
    const [pl] = pid ? await db.select({ id: players.id, first: players.firstName, last: players.lastName }).from(players)
      .where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1) : [];
    if (!pl) redirect(withFlash(back, { err: `Pick the ${slotTitle(s, p).toLowerCase()}.` }));
    const { everyone } = await periodBoard(o.league, seasonId, range);
    const c = everyone.get(pl.id);
    const who = `${pl.first} ${pl.last}`;
    if (!c) redirect(withFlash(back, { err: `${who} didn’t play in a game ${p === 'week' ? 'that week' : 'that month'}.` }));
    if ((s === 'goalie') !== (c.position === 'G')) redirect(withFlash(back, { err: s === 'goalie' ? `${who} isn’t a goalie.` : `${who} is a goalie: pick a skater for the ${SLOT_LABEL[s].toLowerCase()} pick.` }));
    if (s === 'defence' && c.position !== 'D') redirect(withFlash(back, { err: `${who} isn’t a defenceman.` }));
    if (s === 'forward' && (c.position === 'D' || c.position === 'G')) redirect(withFlash(back, { err: `${who} isn’t a forward.` }));
    if (s === 'rookie' && !c.rookie) redirect(withFlash(back, { err: `${who} isn’t a rookie this season. Mark rookies on the team’s roster.` }));
    const other = rows.find(r => r.slot !== s && r.playerId === pl.id);
    if (other) redirect(withFlash(back, { err: `${who} is the ${slotTitle(other.slot as StarSlot, p).toLowerCase()} already.` }));
    if (was?.playerId === pl.id && !was.auto) redirect(withFlash(back, { ok: `${who} is the ${slotTitle(s, p).toLowerCase()} already.` }));
    set = { playerId: pl.id, teamId: c.teamId, line: c.line };
    said = `${who}: ${slotTitle(s, p).toLowerCase()}, ${name}.`;
  }
  await audited(o, 'players of the week', async tx => {
    if (was) await tx.update(starPicks).set({ ...set, auto: false, updatedAt: new Date() }).where(eq(starPicks.id, was.id));
    else await tx.insert(starPicks).values({
      leagueId: o.league.id, seasonId, period: p, startsOn: range.start, endsOn: range.end, slot: s, ...set, auto: false,
      approvedAt, approvedBy: approvedAt ? o.viewer.id : null,
    });
  });
  if (approvedAt) invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: said }));
}

/** The stats pick again: the office's own choices are dropped. Not once the period is approved. */
export async function pickFromStats(slug: string, period: string, start: string, seasonId: number): Promise<void> {
  const { o, range, name, title, period: p } = await setup(slug, period, start);
  const back = pageOf(o.base, p, range.start, seasonId);
  if (!(await ownSeason(o.league.id, seasonId))) redirect(withFlash(back, { err: 'That season is gone.' }));
  const rows = await periodPicks(o.league.id, p, range.start);
  if (rows.some(r => r.approvedAt)) redirect(withFlash(back, { err: `${title}, ${name}: approved already. Take them off the site first.` }));
  if (rows.some(x => !x.auto)) {
    await audited(o, 'players of the week', tx => tx.delete(starPicks)
      .where(and(eq(starPicks.leagueId, o.league.id), eq(starPicks.period, p), eq(starPicks.startsOn, range.start), eq(starPicks.auto, false), isNull(starPicks.approvedAt))));
  }
  const r = await suggestStars(o.league, seasonId, p, range.start, fn => audited(o, 'players of the week', fn));
  if (!r.games) redirect(withFlash(back, { err: `No games were played ${p === 'week' ? 'that week' : 'that month'}.` }));
  redirect(withFlash(back, { ok: `${title}, ${name}: picked from the stats. Check them, then approve them.` }));
}

/** Weekly and monthly picks on or off. */
export async function saveStarSettings(slug: string, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const want = { week: fd.get('week') === 'on', month: fd.get('month') === 'on' };
  const back = `${o.base}/awards/stars${fd.get('period') === 'month' ? '?period=month' : ''}`;
  await audited(o, 'players of the week', async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}) };
    if (want.week && want.month) delete settings.stars;
    else settings.stars = { week: want.week, month: want.month };
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
  });
  invalidateLeague(o.league.id);
  const words = want.week && want.month ? 'Players of the week and of the month are on.' : want.week ? 'Players of the week are on; players of the month are off.'
    : want.month ? 'Players of the month are on; players of the week are off.' : 'Players of the week and of the month are off: the stats no longer pick them, and the site hides them.';
  redirect(withFlash(back, { ok: words }));
}
