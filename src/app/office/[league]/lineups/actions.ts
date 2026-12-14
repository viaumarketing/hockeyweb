'use server';
// Lineups in the league office: the league's admins turn team lineups on (and say how long before
// the start they lock); a team manager sends their team's lineup for a game, and can send it again
// until it locks. The league's admins can send for any team.
import { eq } from 'drizzle-orm';
import { forbidden, redirect } from 'next/navigation';
import { refresh } from 'next/cache';
import { z } from 'zod';
import { leagues } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { type FormState, withFlash } from '@/lib/forms';
import { adminsOnly, audited, runsTeam, teamsOffice } from '@/lib/people/context';
import { LineupError, saveLineup } from '@/lib/people/lineups';
import { DEFAULT_LOCK_MINUTES, lineupSettings, MAX_LOCK_MINUTES, minutesText } from '@/lib/scoring/submissions';

/** Team lineups on or off, and the minutes before the start they lock. League admins only. */
export async function saveLineupSettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await teamsOffice(slug);
  adminsOnly(o);
  const raw = String(fd.get('lockMinutes') ?? '').trim();
  const minutes = raw === '' ? DEFAULT_LOCK_MINUTES : Number(raw);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_LOCK_MINUTES) {
    return {
      ok: false, error: `Lineups lock between 0 and ${MAX_LOCK_MINUTES} minutes before the start.`,
      fieldErrors: { lockMinutes: `Type a number of minutes from 0 to ${MAX_LOCK_MINUTES}.` }, values: { lockMinutes: raw },
    };
  }
  const teams = fd.get('teams') === 'on';
  const changed = await audited(o, 'lineups', async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}) };
    const before = lineupSettings(settings.lineups);
    if (before.teams === teams && before.lockMinutes === minutes) return false;
    settings.lineups = { teams, lockMinutes: minutes };
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
    return true;
  });
  if (!changed) return { ok: true, message: 'Nothing changed.' };
  invalidateLeague(o.league.id);
  refresh();
  return {
    ok: true,
    message: teams
      ? `Saved. Team managers send their lineups here, until ${minutes ? `${minutesText(minutes)} before the start` : 'the start'} of each game.`
      : 'Saved. Teams don’t send lineups: the scorekeeper sets them at the console.',
  };
}

const Draft = z.object({
  players: z.array(z.object({
    playerId: z.number().int().positive(),
    number: z.string().trim().max(4).nullable(),
    letter: z.enum(['C', 'A']).nullable(),
  })).max(60),
  starterId: z.number().int().positive().nullable(),
  note: z.string().max(2000).nullable(),
});

/** A team's lineup for a game, sent (or sent again) from the lineup page. */
export async function sendLineup(slug: string, gameId: number, teamId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await teamsOffice(slug);
  if (!runsTeam(o, teamId)) forbidden();
  let draft: z.infer<typeof Draft>;
  try {
    const parsed = Draft.safeParse(JSON.parse(String(fd.get('lineup') ?? '')));
    if (!parsed.success) return { ok: false, error: 'That lineup could not be read. Reload the page and try again.' };
    draft = parsed.data;
  } catch {
    return { ok: false, error: 'That lineup could not be read. Reload the page and try again.' };
  }
  let saved: Awaited<ReturnType<typeof saveLineup>>;
  try {
    saved = await saveLineup(o, gameId, teamId, draft);
  } catch (err) {
    if (err instanceof LineupError) return { ok: false, error: err.message };
    throw err;
  }
  const warn = saved.problems.length ? ` Over the league’s limits: ${saved.problems.map(p => p.message).join('; ')}.` : '';
  redirect(withFlash(`${o.base}/lineups`, {
    ok: `${saved.replaced ? 'Lineup sent again: it replaces the one sent before.' : 'Lineup sent.'} The scorekeeper sees it in the console.${warn}`,
  }));
}
