// A league's rules with every default filled in. Stored settings (leagues.settings, JSON) only
// keep what a league changed.
import type { LeagueSettings, VideoAccess } from '@/db/schema/types';
import { NO_LIMITS, resolveRosterLimits, type RosterLimits } from './roster-rules';
import { DEFAULT_PLAYER_STATS, resolvePlayerStats, type PlayerStatSettings } from './stat-catalog';

export interface ResolvedSettings {
  points: { win: number; otl: number; sol: number; tie: number };
  periods: { count: number; minutes: number; otMinutes: number; playoffOtMinutes: number; shootout: boolean };
  tiebreakers: string[];
  clinch: { show: boolean };
  video: { access: VideoAccess; gamePass: { enabled: boolean; amount: number; currency: string } };
  apGameLimit: number | null;
  reviewMinutes: number;
  recaps: { mode: 'draft' | 'publish' | 'off'; writer: 'template' | 'claude' };
  defaultGameTime: string;
  /** the player stats the league shows, by kind, in table order */
  playerStats: PlayerStatSettings;
  /** roster limits (roster-rules.ts) */
  roster: RosterLimits;
}

export const DEFAULT_TIEBREAKERS = ['pts', 'gp', 'rw', 'row', 'w', 'diff', 'gf'];

export const DEFAULT_SETTINGS: ResolvedSettings = {
  points: { win: 2, otl: 1, sol: 1, tie: 1 },
  periods: { count: 3, minutes: 20, otMinutes: 5, playoffOtMinutes: 20, shootout: true },
  tiebreakers: DEFAULT_TIEBREAKERS,
  clinch: { show: true },
  video: { access: 'package', gamePass: { enabled: true, amount: 799, currency: 'cad' } },
  apGameLimit: null,
  reviewMinutes: 20,
  recaps: { mode: 'draft', writer: 'template' },
  defaultGameTime: '19:30',
  playerStats: DEFAULT_PLAYER_STATS,
  roster: NO_LIMITS,
};

const num = (v: unknown, d: number, min = 0, max = 1000) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : d;
};

export function resolveSettings(s: LeagueSettings | null | undefined): ResolvedSettings {
  const x = s || {};
  const D = DEFAULT_SETTINGS;
  const access = x.video?.access;
  return {
    points: {
      win: num(x.points?.win, D.points.win, 0, 10),
      otl: num(x.points?.otl, D.points.otl, 0, 10),
      sol: num(x.points?.sol, D.points.sol, 0, 10),
      tie: num(x.points?.tie, D.points.tie, 0, 10),
    },
    periods: {
      count: num(x.periods?.count, D.periods.count, 1, 4),
      minutes: num(x.periods?.minutes, D.periods.minutes, 1, 30),
      otMinutes: num(x.periods?.otMinutes, D.periods.otMinutes, 0, 30),
      playoffOtMinutes: num(x.periods?.playoffOtMinutes, D.periods.playoffOtMinutes, 1, 30),
      shootout: x.periods?.shootout ?? D.periods.shootout,
    },
    tiebreakers: Array.isArray(x.tiebreakers) && x.tiebreakers.length ? x.tiebreakers.map(String) : D.tiebreakers,
    clinch: { show: x.clinch?.show ?? D.clinch.show },
    video: {
      access: access === 'free' || access === 'account' || access === 'package' ? access : D.video.access,
      gamePass: {
        enabled: x.video?.gamePass?.enabled ?? D.video.gamePass.enabled,
        amount: num(x.video?.gamePass?.amount, D.video.gamePass.amount, 0, 1_000_000),
        currency: String(x.video?.gamePass?.currency || D.video.gamePass.currency).toLowerCase(),
      },
    },
    apGameLimit: x.apGameLimit == null ? null : num(x.apGameLimit, 0, 0, 200) || null,
    reviewMinutes: num(x.reviewMinutes, D.reviewMinutes, 1, 60),
    recaps: {
      mode: x.recaps?.mode === 'publish' || x.recaps?.mode === 'off' ? x.recaps.mode : 'draft',
      writer: x.recaps?.writer === 'claude' ? 'claude' : 'template',
    },
    defaultGameTime: /^\d{2}:\d{2}$/.test(String(x.defaultGameTime || '')) ? String(x.defaultGameTime) : D.defaultGameTime,
    playerStats: resolvePlayerStats(x.playerStats),
    roster: resolveRosterLimits(x.roster),
  };
}

/** Length of a period in seconds: regulation periods, then overtime (longer in the playoffs). */
export function periodLengthSec(period: number, gameType: string, s: ResolvedSettings): number {
  if (period <= s.periods.count) return s.periods.minutes * 60;
  return (gameType === 'playoff' ? s.periods.playoffOtMinutes : s.periods.otMinutes) * 60;
}
