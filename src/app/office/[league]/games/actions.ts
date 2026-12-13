'use server';
// Games: add, change, postpone, cancel, restore and delete. League admins only; results are the
// scoring console's.
import { and, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { divisions, news } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { actorFor, officeAdmin } from '@/lib/office/context';
import { failed } from '@/lib/office/form';
import {
  checkGameRefs, clearUnplayed, createGame, deleteGame, enterFinalScore, gameClashes, leagueGame, setGameStatus, setOfficial, updateGame,
  type GameInput, type StatusAction,
} from '@/lib/office/games';
import { leagueSeason } from '@/lib/office/rosters';
import { recapInfo, writeRecap, type RecapOutcome } from '@/lib/scoring/recap';
import { parseClock, TimeError } from '@/lib/office/parse';
import { cleanUrl } from '@/lib/text';
import { leagueCameras } from '@/lib/video/state';

const id = (message: string) => z.coerce.number({ message }).int(message).min(1, message).max(2 ** 31 - 1, message);

const gameSchema = z.object({
  seasonId: id('Pick a season'),
  gameType: z.enum(['regular', 'playoff', 'exhibition'], { message: 'Pick a game type' }),
  gameNumber: f.optional(20),
  date: f.day(),
  time: z.string().optional().transform((v, ctx) => {
    try {
      return parseClock(v);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: err instanceof TimeError ? err.message : 'Pick a time' });
      return z.NEVER;
    }
  }),
  homeTeamId: id('Pick the home team'),
  awayTeamId: id('Pick the visitors'),
  venueId: f.optInt(1, 2 ** 31 - 1),
  venueName: f.optional(120),
  notes: f.optional(2000),
  streamUrl: z.string().trim().max(500).optional().transform((v, ctx) => {
    if (!v) return null;
    const url = cleanUrl(v);
    if (!url) {
      ctx.addIssue({ code: 'custom', message: 'Enter a web address that starts with https://' });
      return z.NEVER;
    }
    return url;
  }),
  cameraId: f.optInt(1, 2 ** 31 - 1),
  freeVideo: f.bool(),
  force: f.bool(),
});

type Parsed = { ok: true; input: GameInput; force: boolean } | { ok: false; state: FormState };

async function readGame(leagueId: number, fd: FormData): Promise<Parsed> {
  const r = parseForm(gameSchema, fd);
  if (!r.ok) return r;
  const { force, cameraId, freeVideo, ...d } = r.data;
  const input: GameInput = { ...d, venueName: d.venueId ? null : d.venueName };
  // the camera fields show only for a league with cameras: without them, the game keeps its own
  if (fd.has('cameraId')) {
    if (cameraId && !(await leagueCameras(leagueId)).some(c => c.id === cameraId)) return { ok: false, state: failed(fd, 'Pick one of the league’s cameras.', { cameraId: 'Pick a camera' }) };
    Object.assign(input, { cameraId: cameraId ?? null, freeVideo });
  }
  const errs = await checkGameRefs(leagueId, input);
  if (Object.keys(errs).length) return { ok: false, state: failed(fd, Object.values(errs)[0], errs) };
  return { ok: true, input, force };
}

export async function addGame(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = await readGame(o.league.id, fd);
  if (!r.ok) return r.state;
  if (!r.force) {
    const clashes = await gameClashes(o.league.id, r.input);
    if (clashes.length) return failed(fd, 'This game clashes with another one.', {}, { confirm: clashes });
  }
  const gameId = await createGame(o, r.input);
  if (fd.get('next') === 'another') {
    const p = new URLSearchParams({ season: String(r.input.seasonId), date: r.input.date, type: r.input.gameType });
    if (r.input.time) p.set('time', r.input.time);
    redirect(withFlash(`${o.base}/games/new?${p}`, { ok: 'Game added. Add the next one.' }));
  }
  redirect(withFlash(`${o.base}/games/${gameId}`, { ok: 'Game added.' }));
}

export async function saveGame(slug: string, gameId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) return failed(fd, 'This game was deleted.');
  const r = await readGame(o.league.id, fd);
  if (!r.ok) return r.state;
  const moved = g.date !== r.input.date || g.homeTeamId !== r.input.homeTeamId || g.awayTeamId !== r.input.awayTeamId
    || (g.time ?? '').slice(0, 5) !== (r.input.time ?? '') || (r.input.venueId !== null && r.input.venueId !== g.venueId);
  if (!r.force && moved && g.status !== 'cancelled') {
    const clashes = await gameClashes(o.league.id, { ...r.input, venueId: r.input.venueId ?? g.venueId }, g.id);
    if (clashes.length) return failed(fd, 'This game clashes with another one.', {}, { confirm: clashes });
  }
  const res = await updateGame(o, g, r.input);
  if (res.error) return failed(fd, res.error, res.field ? { [res.field]: res.error } : {});
  redirect(withFlash(`${o.base}/games/${g.id}`, { ok: 'Game saved.' }));
}

export async function changeGameStatus(slug: string, gameId: number, action: StatusAction): Promise<void> {
  const o = await officeAdmin(slug);
  if (!['postpone', 'cancel', 'restore'].includes(action)) redirect(withFlash(`${o.base}/games/${gameId}`, { err: 'Unknown change.' }));
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was deleted.' }));
  const r = await setGameStatus(o, g, action);
  redirect(withFlash(`${o.base}/games/${g.id}`, r.error ? { err: r.error } : { ok: r.ok }));
}

export async function removeGame(slug: string, gameId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was already deleted.' }));
  const r = await deleteGame(o, g);
  if (r.error) redirect(withFlash(`${o.base}/games/${g.id}`, { err: r.error }));
  redirect(withFlash(`${o.base}/games?season=${g.seasonId}`, { ok: 'Game deleted.' }));
}

// ---------------------------------------------------------------------------------------------
// Results, recaps and clearing unplayed games (league admins)
// ---------------------------------------------------------------------------------------------

/** A final score without a scoresheet: it counts in the standings, with no player stats. */
export async function enterScore(slug: string, gameId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was deleted.' }));
  const n = (k: string) => (String(fd.get(k) ?? '').trim() === '' ? NaN : Number(fd.get(k)));
  const ft = String(fd.get('finalType') ?? 'REG');
  const r = await enterFinalScore(o, g, { homeScore: n('homeScore'), awayScore: n('awayScore'), finalType: ft === 'OT' || ft === 'SO' ? ft : 'REG' });
  redirect(withFlash(`${o.base}/games/${g.id}`, r.error ? { err: r.error } : { ok: r.ok }));
}

/** The office confirms a final result without the referee's signature, or takes that back. */
export async function makeOfficial(slug: string, gameId: number, on: boolean): Promise<void> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was deleted.' }));
  const r = await setOfficial(o, g, on);
  redirect(withFlash(`${o.base}/games/${g.id}`, r.error ? { err: r.error } : { ok: r.ok }));
}

const RECAP_OUTCOME: Partial<Record<RecapOutcome, string>> = {
  written: 'The recap is written.', updated: 'The recap is written again from the game sheet.', same: 'The recap already tells the game as the sheet has it.',
  off: 'The league writes no recaps: turn them on in Rules & standings.', none: 'Only a final game gets a recap.',
};

/** Write the game's recap again from the sheet, over any edits (the office asks for it). */
export async function rewriteRecap(slug: string, gameId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was deleted.' }));
  if (g.status !== 'final') redirect(withFlash(`${o.base}/games/${g.id}`, { err: 'Only a final game gets a recap.' }));
  const outcome = await writeRecap(g.id, { create: true, force: true });
  const ok = outcome === 'written' || outcome === 'updated' || outcome === 'same';
  redirect(withFlash(`${o.base}/games/${g.id}`, ok ? { ok: RECAP_OUTCOME[outcome] } : { err: RECAP_OUTCOME[outcome] ?? 'The recap couldn’t be written. Try again in a minute.' }));
}

/** Publish the game's recap story (a draft until now). */
export async function publishRecap(slug: string, gameId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, gameId);
  if (!g) redirect(withFlash(`${o.base}/games`, { err: 'That game was deleted.' }));
  const info = await recapInfo(g.id);
  if (!info?.story) redirect(withFlash(`${o.base}/games/${g.id}`, { err: 'This game has no recap story yet.' }));
  if (info.story.status !== 'published') {
    await withActor(await actorFor(o, `games/${g.id}`), tx => tx.update(news).set({ status: 'published', publishedAt: info.story!.publishedAt ?? new Date() })
      .where(and(eq(news.id, info.story!.id), eq(news.leagueId, o.league.id))));
    invalidateLeague(o.league.id);
  }
  redirect(withFlash(`${o.base}/games/${g.id}`, { ok: 'The recap is published on the league’s site.' }));
}

/** Delete every unplayed game of a season, or of one division (a schedule to build again). */
export async function clearUnplayedGames(slug: string, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const seasonId = Number(fd.get('seasonId')) || 0;
  const divisionId = Number(fd.get('divisionId')) || null;
  const back = `${o.base}/games?season=${seasonId}`;
  const season = await leagueSeason(o.league.id, seasonId);
  if (!season) redirect(withFlash(`${o.base}/games`, { err: 'Pick a season.' }));
  if (divisionId) {
    const [d] = await db.select({ id: divisions.id }).from(divisions).where(and(eq(divisions.id, divisionId), eq(divisions.leagueId, o.league.id))).limit(1);
    if (!d) redirect(withFlash(back, { err: 'That division is gone.' }));
  }
  if (fd.get('confirm') !== 'on') redirect(withFlash(back, { err: 'Tick the box to confirm: the unplayed games are deleted.' }));
  const n = await clearUnplayed(o, season.id, divisionId);
  redirect(withFlash(back, n ? { ok: `${n} unplayed game${n === 1 ? '' : 's'} deleted.` } : { err: 'There was no unplayed game to delete.' }));
}
