'use server';
// Games: add, change, postpone, cancel, restore and delete. League admins only; results are the
// scoring console's.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { officeAdmin } from '@/lib/office/context';
import { failed } from '@/lib/office/form';
import {
  checkGameRefs, createGame, deleteGame, gameClashes, leagueGame, setGameStatus, updateGame, type GameInput, type StatusAction,
} from '@/lib/office/games';
import { parseClock, TimeError } from '@/lib/office/parse';
import { cleanUrl } from '@/lib/text';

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
  force: f.bool(),
});

type Parsed = { ok: true; input: GameInput; force: boolean } | { ok: false; state: FormState };

async function readGame(leagueId: number, fd: FormData): Promise<Parsed> {
  const r = parseForm(gameSchema, fd);
  if (!r.ok) return r;
  const { force, ...d } = r.data;
  const input: GameInput = { ...d, venueName: d.venueId ? null : d.venueName };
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
