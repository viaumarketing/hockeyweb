'use server';
// Player stats: which stats the league shows (leagues.settings.playerStats keeps only the changes
// from the defaults). A stat turned off disappears from the site, the API and embeds, and the
// scoring console stops asking for it.
import { eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { leagues } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import type { FormState } from '@/lib/forms';
import { resolvePlayerStats, statDef, STATS, storedPlayerStats, type PlayerStatSettings, type StatKind } from '@/lib/hockey/stat-catalog';
import { adminOffice, audited } from '@/lib/people/context';

/** A form field's name for a stat's checkbox. */
const fieldOf = (kind: StatKind, key: string) => `${kind === 'skater' ? 'sk' : 'gk'}_${key}`;

const names = (kind: StatKind, keys: string[]) => keys.map(k => statDef(kind, k)?.title.toLowerCase() ?? k);

function said(list: string[]): string {
  if (list.length > 4) return `${list.length} stats`;
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

async function save(slug: string, pick: (kind: StatKind) => string[]): Promise<FormState> {
  const o = await adminOffice(slug);
  const want: PlayerStatSettings = { skater: pick('skater'), goalie: pick('goalie') };
  const stored = storedPlayerStats(want);
  const diff = await audited(o, 'player stats', async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}) };
    const before = resolvePlayerStats(settings.playerStats);
    if (Object.keys(stored).length) settings.playerStats = stored;
    else delete settings.playerStats;
    const after = resolvePlayerStats(settings.playerStats);
    const on = [...names('skater', after.skater.filter(k => !before.skater.includes(k))), ...names('goalie', after.goalie.filter(k => !before.goalie.includes(k)))];
    const off = [...names('skater', before.skater.filter(k => !after.skater.includes(k))), ...names('goalie', before.goalie.filter(k => !after.goalie.includes(k)))];
    if (on.length || off.length || JSON.stringify(row?.settings?.playerStats ?? null) !== JSON.stringify(settings.playerStats ?? null)) {
      await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
    }
    return { on, off };
  });
  if (!diff.on.length && !diff.off.length) return { ok: true, message: 'Nothing changed: the player stats are as they were.' };
  invalidateLeague(o.league.id);
  refresh();
  const parts = [diff.on.length ? `turned on ${said(diff.on)}` : '', diff.off.length ? `turned off ${said(diff.off)}` : ''].filter(Boolean);
  const msg = parts.join(' and ');
  return { ok: true, message: `Saved: ${msg}.` };
}

/** The stats checked on the form (core stats are always on). */
export async function savePlayerStats(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return save(slug, kind => STATS[kind].filter(d => d.core || fd.get(fieldOf(kind, d.key)) === 'on').map(d => d.key));
}

/** Every stat back to its default. */
export async function resetPlayerStats(slug: string, _prev: FormState, _fd: FormData): Promise<FormState> {
  return save(slug, kind => STATS[kind].filter(d => d.core || d.on).map(d => d.key));
}

/**
 * Shot locations (settings.shotMap): the scoring console logs where each shot came from on a rink,
 * and the site draws shot charts from them. Turned off, nothing recorded is lost.
 */
export async function saveShotMap(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const on = fd.get('shotMap') === 'on';
  const changed = await audited(o, 'shot locations', async tx => {
    const [row] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, o.league.id)).for('update');
    const settings: LeagueSettings = { ...(row?.settings ?? {}) };
    if ((settings.shotMap === true) === on) return false;
    if (on) settings.shotMap = true;
    else delete settings.shotMap;
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, o.league.id));
    return true;
  });
  if (!changed) return { ok: true, message: `Nothing changed: shot locations are ${on ? 'on' : 'off'}.` };
  invalidateLeague(o.league.id);
  refresh();
  return {
    ok: true,
    message: on
      ? 'Shot locations are on. Scorekeepers see a Shot map in the console (reload a console that is open).'
      : 'Shot locations are off. The spots already recorded are kept.',
  };
}
