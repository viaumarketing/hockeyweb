'use server';
// Fan voting in the league office (admins and editors): the player-of-the-game settings, and ballots
// (an all-star team, or anything else): create, change, open, close or delete one, and choose the
// players a listed ballot offers. Every save is recorded in the change history.
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db, type Tx } from '@/db';
import { ballotCandidates, ballots, ballotVotes, leagues, players, seasons } from '@/db/schema';
import type { BallotGroup, LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { isIsoDay, zonedToUtc } from '@/lib/dates';
import { withFlash, type FormState } from '@/lib/forms';
import { failed, field, fieldIds } from '@/lib/office/form';
import { audited, contentOffice, idOf, type Office } from '@/lib/people/context';
import { multiline } from '@/lib/people/forms';
import {
  ballotSeasonId, cleanGroups, cleanSlug, getBallot, isResultsMode, leagueDivisions, MAX_GROUPS, POSITION_KEYS, STATUS_LABEL,
  type BallotRow, type BallotStatus, type GroupInput,
} from '@/lib/site/ballots';
import { DEFAULT_HOURS, MAX_HOURS } from '@/lib/site/fan-vote';

const VIA = 'fan voting';

/** Player of the game: on or off, and how long the vote stays open after a game. */
export async function saveFanVoteSettings(slug: string, fd: FormData): Promise<void> {
  const o = await contentOffice(slug);
  const back = `${o.base}/voting`;
  const on = fd.get('game') === 'on';
  const raw = field(fd, 'hours', 4);
  const hours = raw === '' ? DEFAULT_HOURS : Number(raw);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) redirect(withFlash(back, { err: `Keep the vote open for 1 to ${MAX_HOURS} hours after a game.` }));
  await audited(o, VIA, async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}), fanVote: { game: on, hours } };
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: on ? `Fans vote for the player of each game, until ${hours} ${hours === 1 ? 'hour' : 'hours'} after it.` : 'Fans no longer vote for the player of the game.' }));
}

// ---------------------------------------------------------------------------------------------
// Ballots
// ---------------------------------------------------------------------------------------------

interface BallotValues {
  title: string;
  slug: string;
  intro: string | null;
  seasonId: number | null;
  groups: BallotGroup[];
  listed: boolean;
  daily: boolean;
  results: string;
  opensAt: Date | null;
  closesAt: Date | null;
  status: BallotStatus;
}

/** The group rows of the form, in their order: g_<key>_label, g_<key>_picks... (keys listed in "groups"). */
function groupRows(fd: FormData): { keys: string[]; rows: GroupInput[] } {
  const keys = field(fd, 'groups', 400).split(',').filter(k => /^[a-z0-9]{1,12}$/i.test(k)).slice(0, MAX_GROUPS + 1);
  return {
    keys,
    rows: keys.map(k => ({
      id: field(fd, `g_${k}_id`, 40), label: field(fd, `g_${k}_label`, 80), picks: field(fd, `g_${k}_picks`, 4),
      positions: POSITION_KEYS.filter(p => fd.get(`g_${k}_pos_${p}`) === 'on'), divisionId: idOf(fd.get(`g_${k}_div`)),
    })),
  };
}

/** A date and time in the form, in the league's time zone; null when the date is empty. */
function when(fd: FormData, name: string, tz: string, fallbackTime: string): Date | null | 'bad' {
  const day = field(fd, `${name}Date`, 10);
  const time = field(fd, `${name}Time`, 5);
  if (!day && !time) return null;
  if (!isIsoDay(day) || (time && !/^\d{2}:\d{2}$/.test(time))) return 'bad';
  return zonedToUtc(day, time || fallbackTime, tz);
}

/** Read and check a ballot form; the existing ballot when it's a change. */
async function readBallot(o: Office, fd: FormData, was: BallotRow | null): Promise<{ v: BallotValues } | { state: FormState }> {
  const tz = o.league.timezone;
  const title = field(fd, 'title', 120).replace(/\s+/g, ' ');
  if (!title) return { state: failed(fd, 'Give the ballot a title.', { title: 'Give the ballot a title.' }) };
  if (title.length > 80) return { state: failed(fd, 'Keep the title to 80 characters.', { title: 'At most 80 characters.' }) };
  // an address that follows a long title is cut to 60 characters
  const slug = cleanSlug(field(fd, 'slug', 80).slice(0, 60).replace(/-+$/, ''));
  if (!slug) return { state: failed(fd, 'Choose an address of lowercase letters, digits and single dashes, like all-stars-2026.', { slug: 'Use lowercase letters, digits and single dashes.' }) };
  const [clash] = await db.select({ id: ballots.id }).from(ballots).where(and(eq(ballots.leagueId, o.league.id), eq(ballots.slug, slug))).limit(1);
  if (clash && clash.id !== was?.id) return { state: failed(fd, 'Another ballot has that address: choose another.', { slug: 'Another ballot has this address.' }) };
  const intro = multiline(field(fd, 'intro', 4000));
  const sid = idOf(fd.get('seasonId'));
  const [season] = sid ? await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.id, sid), eq(seasons.leagueId, o.league.id))).limit(1) : [];
  if (sid && !season) return { state: failed(fd, 'That season isn’t one of the league’s.', { seasonId: 'Pick a season.' }) };
  const { keys, rows } = groupRows(fd);
  const divisions = new Set((await leagueDivisions(o.league.id)).map(d => d.id));
  const voted = was ? (await db.select({ n: sql<number>`count(*)::int` }).from(ballotVotes).where(eq(ballotVotes.ballotId, was.id)))[0]?.n ?? 0 : 0;
  const g = cleanGroups(rows, { divisions, locked: voted ? was?.groups : null });
  if ('error' in g) {
    const k = g.row != null ? keys[g.row] : null;
    return { state: failed(fd, g.error, k && g.field ? { [`g_${k}_${g.field}`]: g.error } : {}) };
  }
  const results = field(fd, 'results', 10);
  const status = field(fd, 'status', 10) as BallotStatus;
  const opensAt = when(fd, 'opens', tz, '00:00');
  const closesAt = when(fd, 'closes', tz, '23:59');
  if (opensAt === 'bad') return { state: failed(fd, 'Check the opening date and time.', { opensDate: 'Pick a date and a time.' }) };
  if (closesAt === 'bad') return { state: failed(fd, 'Check the closing date and time.', { closesDate: 'Pick a date and a time.' }) };
  if (opensAt && closesAt && closesAt.getTime() <= opensAt.getTime()) return { state: failed(fd, 'The ballot closes before it opens: choose a later closing time.', { closesDate: 'After the opening time.' }) };
  return {
    v: {
      title, slug, intro, seasonId: season?.id ?? null, groups: g.groups, listed: fd.get('listed') === 'listed', daily: fd.get('daily') === 'daily',
      results: isResultsMode(results) ? results : 'after', opensAt, closesAt, status: Object.hasOwn(STATUS_LABEL, status) ? status : 'draft',
    },
  };
}

/** Why a ballot can't open yet, or null: a closing time still ahead, players in every group of a listed ballot, a season. */
async function openProblem(o: Office, b: Pick<BallotRow, 'id' | 'listed' | 'groups' | 'closesAt' | 'seasonId'>, tx?: Tx): Promise<string | null> {
  if (b.closesAt && b.closesAt.getTime() <= Date.now()) return 'Its closing time has passed: choose a later one to open it.';
  if (!(await ballotSeasonId(o.league.id, b))) return 'The league has no current season: pick the season the players come from.';
  if (b.listed) {
    const rows = await (tx ?? db).select({ groupId: ballotCandidates.groupId }).from(ballotCandidates).where(eq(ballotCandidates.ballotId, b.id));
    const empty = b.groups.find(g => !rows.some(r => r.groupId === g.id));
    if (empty) return `Add the players fans can pick in ${empty.label} first.`;
  }
  return null;
}

export async function createBallot(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const r = await readBallot(o, fd, null);
  if ('state' in r) return r.state;
  const v = r.v;
  // a listed ballot has no players yet: it starts as a draft
  const opening = v.status === 'open';
  if (opening && v.listed) v.status = 'draft';
  if (opening && !v.listed) {
    const problem = await openProblem(o, { id: 0, listed: false, groups: v.groups, closesAt: v.closesAt, seasonId: v.seasonId });
    if (problem) return failed(fd, problem, { status: problem });
  }
  const id = await audited(o, VIA, async tx => {
    const [b] = await tx.insert(ballots).values({ leagueId: o.league.id, ...v, createdBy: o.viewer.id }).returning({ id: ballots.id });
    return b.id;
  });
  invalidateLeague(o.league.id);
  const words = opening && v.listed ? `${v.title} is saved as a draft: add the players fans can pick in each group, then open it.`
    : v.listed ? `${v.title} is saved: add the players fans can pick in each group.`
      : v.status === 'open' ? `${v.title} is open: fans can vote.` : `${v.title} is saved as a draft.`;
  redirect(withFlash(`${o.base}/voting/${id}`, { ok: words }));
}

export async function saveBallot(slug: string, ballotId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const id = idOf(ballotId);
  const was = id ? await getBallot(o.league.id, id) : null;
  if (!was) return failed(fd, 'That ballot is gone: it was deleted.');
  const r = await readBallot(o, fd, was);
  if ('state' in r) return r.state;
  const v = r.v;
  if (v.status === 'open') {
    const problem = await openProblem(o, { id: was.id, listed: v.listed, groups: v.groups, closesAt: v.closesAt, seasonId: v.seasonId });
    if (problem) return failed(fd, problem, { status: problem });
  }
  await audited(o, VIA, async tx => {
    await tx.update(ballots).set({ ...v, updatedAt: new Date() }).where(and(eq(ballots.id, was.id), eq(ballots.leagueId, o.league.id)));
    // players listed for a group that's gone
    const ids = v.groups.map(g => g.id);
    await tx.delete(ballotCandidates).where(and(eq(ballotCandidates.ballotId, was.id), ids.length ? notInArray(ballotCandidates.groupId, ids) : sql`true`));
  });
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: v.slug !== was.slug ? `Saved. The ballot’s address is now /vote/${v.slug}.` : 'Saved.' };
}

/** Open, close or take back a ballot to a draft. */
export async function setBallotStatus(slug: string, ballotId: number, status: string): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(ballotId);
  const b = id ? await getBallot(o.league.id, id) : null;
  if (!b) redirect(withFlash(`${o.base}/voting`, { err: 'That ballot is gone: it was deleted.' }));
  const back = `${o.base}/voting/${b.id}`;
  if (!Object.hasOwn(STATUS_LABEL, status)) redirect(withFlash(back, { err: 'Choose open, closed or draft.' }));
  if (status === 'open') {
    const problem = await openProblem(o, b);
    if (problem) redirect(withFlash(back, { err: problem }));
  }
  if (b.status !== status) {
    await audited(o, VIA, tx => tx.update(ballots).set({ status, updatedAt: new Date() }).where(and(eq(ballots.id, b.id), eq(ballots.leagueId, o.league.id))));
    invalidateLeague(o.league.id);
  }
  const words = status === 'open'
    ? (b.opensAt && b.opensAt.getTime() > Date.now() ? `${b.title} is published: voting opens at its opening time.` : `${b.title} is open: fans can vote.`)
    : status === 'closed' ? `${b.title} is closed: fans can no longer vote.` : `${b.title} is a draft again: only the office sees it.`;
  redirect(withFlash(back, { ok: words }));
}

export async function deleteBallot(slug: string, ballotId: number): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(ballotId);
  const b = id ? await getBallot(o.league.id, id) : null;
  if (!b) redirect(withFlash(`${o.base}/voting`, { err: 'That ballot is gone already.' }));
  await audited(o, VIA, tx => tx.delete(ballots).where(and(eq(ballots.id, b.id), eq(ballots.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/voting`, { ok: `${b.title} is deleted, with its votes.` }));
}

/** Players a listed ballot offers in one of its groups. */
export async function addCandidates(slug: string, ballotId: number, groupId: string, fd: FormData): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(ballotId);
  const b = id ? await getBallot(o.league.id, id) : null;
  if (!b) redirect(withFlash(`${o.base}/voting`, { err: 'That ballot is gone: it was deleted.' }));
  const g = b.groups.find(x => x.id === String(groupId));
  const back = `${o.base}/voting/${b.id}${g ? `#group-${g.id}` : ''}`;
  if (!g) redirect(withFlash(back, { err: 'That group isn’t on the ballot anymore.' }));
  const want = fieldIds(fd, 'playerId').slice(0, 500);
  if (!want.length) redirect(withFlash(back, { err: `Tick the players to add to ${g.label}.` }));
  const own = await db.select({ id: players.id }).from(players).where(and(eq(players.leagueId, o.league.id), inArray(players.id, want)));
  if (!own.length) redirect(withFlash(back, { err: 'Those players aren’t in the league.' }));
  const added = await audited(o, VIA, async tx => {
    const [{ m }] = await tx.select({ m: sql<number>`coalesce(max(${ballotCandidates.sortOrder}), 0)::int` }).from(ballotCandidates).where(eq(ballotCandidates.ballotId, b.id));
    const order = new Map(want.map((pid, i) => [pid, i]));
    const rows = own.sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0))
      .map((p, i) => ({ ballotId: b.id, groupId: g.id, playerId: p.id, sortOrder: m + (i + 1) * 10 }));
    return (await tx.insert(ballotCandidates).values(rows).onConflictDoNothing().returning({ playerId: ballotCandidates.playerId })).length;
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: added ? `${added} ${added === 1 ? 'player' : 'players'} added to ${g.label}.` : `Those players are in ${g.label} already.` }));
}

export async function removeCandidate(slug: string, ballotId: number, groupId: string, playerId: number): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(ballotId);
  const pid = idOf(playerId);
  const b = id ? await getBallot(o.league.id, id) : null;
  if (!b) redirect(withFlash(`${o.base}/voting`, { err: 'That ballot is gone: it was deleted.' }));
  const g = b.groups.find(x => x.id === String(groupId));
  const back = `${o.base}/voting/${b.id}${g ? `#group-${g.id}` : ''}`;
  if (!g || !pid) redirect(withFlash(back, { err: 'That player isn’t on the ballot.' }));
  const [pl] = await db.select({ first: players.firstName, last: players.lastName }).from(players).where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1);
  await audited(o, VIA, tx => tx.delete(ballotCandidates).where(and(eq(ballotCandidates.ballotId, b.id), eq(ballotCandidates.groupId, g.id), eq(ballotCandidates.playerId, pid))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${pl ? `${pl.first} ${pl.last}` : 'The player'} is off ${g.label}. Votes already cast for them still count.` }));
}

