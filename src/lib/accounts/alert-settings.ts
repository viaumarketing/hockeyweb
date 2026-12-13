// A league's choices about alerts, kept in its settings (settings.alerts and settings.digest, as
// imported from V1 and saved on the office's Fans & alerts page). Plain functions: no database.

export interface FanAlertSettings {
  /** fans get alerts (emails and phone alerts) about this league's games */
  on: boolean;
  /** the game-day email goes from this hour in the morning (the fan's time) */
  gamedayHour: number;
}

export interface ReportSettings {
  /** team managers get the daily report */
  on: boolean;
  /** it goes at this hour (league time), with the last day's news */
  hour: number;
  /** league admins may turn it on for themselves */
  admins: boolean;
}

export const GAMEDAY_HOURS = [6, 7, 8, 9, 10, 11, 12];
export const REPORT_HOURS = [5, 6, 7, 8, 9, 10, 11, 12];
export const DEFAULT_FAN_ALERTS: FanAlertSettings = { on: true, gamedayHour: 8 };
export const DEFAULT_REPORT: ReportSettings = { on: true, hour: 7, admins: false };
/** game-day emails stop at 8 at night */
export const GAMEDAY_UNTIL = 20;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const hourIn = (v: unknown, allowed: number[], dflt: number) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && allowed.includes(n) ? n : dflt;
};
const flag = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : v === 1 || v === '1' || v === 'true' ? true : v === 0 || v === '0' || v === 'false' ? false : dflt);

export function fanAlertSettings(settings: unknown): FanAlertSettings {
  const a = obj(obj(settings).alerts);
  return { on: flag(a.on, DEFAULT_FAN_ALERTS.on), gamedayHour: hourIn(a.gamedayHour, GAMEDAY_HOURS, DEFAULT_FAN_ALERTS.gamedayHour) };
}

export function reportSettings(settings: unknown): ReportSettings {
  const d = obj(obj(settings).digest);
  return { on: flag(d.on, DEFAULT_REPORT.on), hour: hourIn(d.hour, REPORT_HOURS, DEFAULT_REPORT.hour), admins: flag(d.admins, DEFAULT_REPORT.admins) };
}

/** "8 am", "12 pm" */
export function hourLabel(h: number): string {
  return h === 0 ? '12 am' : h < 12 ? `${h} am` : h === 12 ? '12 pm' : `${h - 12} pm`;
}

// ---- The staff side of each person's settings ----

const pref = (raw: unknown, key: string) => obj(raw)[key];
/** League office emails (trades, waivers, suspensions, penalties to review): on unless turned off. */
export const wantsStaffEmail = (raw: unknown) => pref(raw, 'staffEmail') !== false;
/** League office alerts on their phone: on unless turned off. */
export const wantsStaffPush = (raw: unknown) => pref(raw, 'staffPush') !== false;
/** The daily report: on for team managers unless turned off; admins turn it on (when the league lets them). */
export const wantsReport = (raw: unknown, admin: boolean) => (admin ? pref(raw, 'dailyReport') === true : pref(raw, 'dailyReport') !== false);
