// Shapes of the JSON columns. Every field is optional in storage: code reads them through
// `leagueSettings()` (src/lib/leagues/settings.ts), which fills in the defaults.

export type VideoAccess = 'free' | 'account' | 'package';

export interface LeagueSettings {
  /** Points for each result. Default 2-1-1-1 (win, OT loss, shootout loss, tie). */
  points?: { win?: number; otl?: number; sol?: number; tie?: number };
  /** Period count and length, overtime and shootout. */
  periods?: { count?: number; minutes?: number; otMinutes?: number; playoffOtMinutes?: number; shootout?: boolean };
  /** Standings order: keys from TIEBREAKERS (src/lib/hockey/standings.ts). */
  tiebreakers?: string[];
  /** Clinched / eliminated marks in the standings. */
  clinch?: { show?: boolean };
  /** Who can watch this league's game video, and the price of a single-game pass. */
  video?: {
    access?: VideoAccess;
    gamePass?: { enabled?: boolean; amount?: number; currency?: string };
  };
  /** Affiliate (AP) player game limit, shown beside AP players' games played. */
  apGameLimit?: number | null;
  /** Minutes at or above which a penalty goes to the discipline review list. */
  reviewMinutes?: number;
  /** Game recaps written when a game goes final. */
  recaps?: { mode?: 'draft' | 'publish' | 'off'; writer?: 'template' | 'claude' };
  /** Default puck-drop time for new games (HH:MM, league time). */
  defaultGameTime?: string;
  /** Player stats turned on or off from their defaults, by kind and key (src/lib/hockey/stat-catalog.ts). */
  playerStats?: { skater?: Record<string, boolean>; goalie?: Record<string, boolean> };
  /** Every game of the league's history is on the site: career milestones and big nights show. */
  historyComplete?: boolean;
  /** Waiver rule (see the waivers module). */
  waivers?: Record<string, unknown>;
  /** Who must use two-step sign-in for the office: its admins, or its whole staff (src/lib/accounts/twostep-rule.ts). */
  twoStepRequired?: 'admin' | 'all';
  /** Players of the week and month picked from the stats for the league to approve (on unless turned off). */
  stars?: { week?: boolean; month?: boolean };
  /** Free-form extras a module keeps for itself. */
  [key: string]: unknown;
}

/** The period's numbers behind a player of the week or month (src/lib/people/stars.ts). */
export interface StarLine {
  gp: number;
  g?: number;
  a?: number;
  pts?: number;
  pm?: number;
  gwg?: number;
  ppg?: number;
  shg?: number;
  w?: number;
  l?: number;
  otl?: number;
  so?: number;
  sa?: number;
  ga?: number;
  svPct?: number | null;
  gaa?: number | null;
}

export interface SocialLinks {
  facebook?: string;
  instagram?: string;
  x?: string;
  youtube?: string;
  tiktok?: string;
}

/** How a season's playoffs work, as saved (every field optional; see normalizeFormat in lib/hockey/playoffs). */
export interface PlayoffFormat {
  /** who qualifies: top of each division / conference / the league, or division leaders plus wild cards */
  qualify?: 'division' | 'conference' | 'league' | 'wildcard';
  /** teams per division (division, wildcard) or per conference (conference) */
  perGroup?: number;
  /** teams in the league (league) */
  total?: number;
  /** wild cards per conference, or league-wide without conferences */
  wildcards?: number;
  /** where teams play each other until one is left */
  bracket?: 'division' | 'conference' | 'league';
  /** division winners get the top seeds when the bracket is wider than a division */
  winnersFirst?: boolean;
  /** after each round the best seed left plays the lowest */
  reseed?: boolean;
  /** home-ice pattern for the higher seed */
  home?: '2-2-1-1-1' | '2-3-2' | 'alt';
  /** each round, first round first */
  rounds?: { name?: string; bestOf?: number }[];
}

export interface AlertPrefs {
  gameStart?: boolean;
  goals?: boolean;
  finals?: boolean;
  changes?: boolean;
  emailGameDay?: boolean;
  emailFinals?: boolean;
  emailChanges?: boolean;
  /** league office emails (trades, waivers, suspensions, penalties to review); on unless turned off */
  staffEmail?: boolean;
  /** the same as phone alerts; on unless turned off */
  staffPush?: boolean;
  dailyReport?: boolean;
}

/** Where a camera sends its video. The stream key is secret: shown to the league office only. */
export interface CameraIngest {
  rtmpsUrl?: string;
  streamKey?: string;
  srtUrl?: string;
  webRtcUrl?: string;
}

/** What a package gives the people who buy it. */
export type PackageFeature = 'live' | 'replays' | 'premium_stats' | 'ad_free' | 'downloads';

/**
 * What a league plan unlocks for the league (Platform console → League plans).
 * video: cameras, live games and replays | store: the league's own packages and game passes |
 * domains: the league's own web addresses and team sites | ai_recaps: recaps written by Claude.
 */
export type PlanFeature = 'video' | 'store' | 'domains' | 'ai_recaps';
