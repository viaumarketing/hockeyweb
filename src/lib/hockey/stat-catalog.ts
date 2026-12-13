// Every player stat the platform keeps, and which ones a league shows. A league turns stats on or
// off under Office → Rules → Player stats (settings.playerStats keeps only what it changed); a stat
// that is off shows nowhere: not on the site, in the API or embeds, and the scoring console doesn't
// ask for it. Pure and safe in the browser.

export type StatKind = 'skater' | 'goalie';

/** What the scorekeeper types in for each player in the console's Players tab (game_player_stats). */
export const TRACKED_INPUTS = ['shots', 'toiSeconds', 'hits', 'blocks', 'faceoffsWon', 'faceoffsLost', 'takeaways', 'giveaways'] as const;
export type TrackedInput = (typeof TRACKED_INPUTS)[number];

export const TRACKED_INPUT_LABELS: Record<TrackedInput, { label: string; title: string }> = {
  shots: { label: 'SOG', title: 'Shots on goal' },
  toiSeconds: { label: 'TOI', title: 'Time on ice' },
  hits: { label: 'HIT', title: 'Hits' },
  blocks: { label: 'BLK', title: 'Blocked shots' },
  faceoffsWon: { label: 'FOW', title: 'Faceoffs won' },
  faceoffsLost: { label: 'FOL', title: 'Faceoffs lost' },
  takeaways: { label: 'TK', title: 'Takeaways' },
  giveaways: { label: 'GV', title: 'Giveaways' },
};

/** Where a stat comes from: the game sheet, the players on the ice for goals, numbers typed per player, the shootout. */
export type StatSource = 'sheet' | 'onIce' | 'tracked' | 'shootout';

export interface StatGroup {
  key: string;
  title: string;
}

export interface StatDef {
  kind: StatKind;
  /** unique for its kind; also the stats tables' sort key */
  key: string;
  /** the column heading */
  label: string;
  title: string;
  /** what it counts, for the office */
  about: string;
  group: string;
  /** shown unless the league turns it off */
  on: boolean;
  /** always shown: can't be turned off */
  core?: boolean;
  source: StatSource;
  /** the console inputs it is worked out from (tracked stats) */
  inputs?: TrackedInput[];
}

export const STAT_GROUPS: Record<StatKind, StatGroup[]> = {
  skater: [
    { key: 'core', title: 'Always shown' },
    { key: 'scoring', title: 'Scoring' },
    { key: 'special', title: 'Even strength & special teams' },
    { key: 'discipline', title: 'Plus/minus & discipline' },
    { key: 'tracked', title: 'Typed in by the scorekeeper' },
    { key: 'shootout', title: 'Shootout' },
  ],
  goalie: [
    { key: 'core', title: 'Always shown' },
    { key: 'goaltending', title: 'Goaltending' },
    { key: 'shootout', title: 'Shootout' },
    { key: 'extras', title: 'Scoring & discipline' },
  ],
};

const SHEET_GOALS = 'Worked out from the goals on the game sheet.';
const TYPED = 'Typed in for each player in the scoring console’s Players tab.';

const sk = (d: Omit<StatDef, 'kind'>): StatDef => ({ kind: 'skater', ...d });
const gk = (d: Omit<StatDef, 'kind'>): StatDef => ({ kind: 'goalie', ...d });

/** Skater stats, in the order the stats tables show them. */
export const SKATER_STATS: StatDef[] = [
  sk({ key: 'gp', label: 'GP', title: 'Games played', about: 'Games the player dressed for.', group: 'core', on: true, core: true, source: 'sheet' }),
  sk({ key: 'g', label: 'G', title: 'Goals', about: SHEET_GOALS, group: 'core', on: true, core: true, source: 'sheet' }),
  sk({ key: 'a', label: 'A', title: 'Assists', about: SHEET_GOALS, group: 'core', on: true, core: true, source: 'sheet' }),
  sk({ key: 'pts', label: 'PTS', title: 'Points', about: 'Goals plus assists.', group: 'core', on: true, core: true, source: 'sheet' }),
  sk({ key: 'pm', label: '+/-', title: 'Plus/minus', about: 'Goals for minus goals against while on the ice, power-play goals and penalty shots left out. Needs the players on the ice for each goal.', group: 'discipline', on: true, source: 'onIce' }),
  sk({ key: 'pim', label: 'PIM', title: 'Penalty minutes', about: 'Minutes of the penalties the player took.', group: 'discipline', on: true, source: 'sheet' }),
  sk({ key: 'pimPg', label: 'PIM/GP', title: 'Penalty minutes per game', about: 'Penalty minutes divided by games played.', group: 'discipline', on: false, source: 'sheet' }),
  sk({ key: 'pen', label: 'PEN', title: 'Penalties', about: 'Penalties the player took.', group: 'discipline', on: false, source: 'sheet' }),
  sk({ key: 'maj', label: 'MAJ', title: 'Major penalties', about: 'Majors, fighting majors included.', group: 'discipline', on: false, source: 'sheet' }),
  sk({ key: 'mis', label: 'MIS', title: 'Misconducts', about: 'Misconducts and game misconducts.', group: 'discipline', on: false, source: 'sheet' }),
  sk({ key: 'evg', label: 'EVG', title: 'Even-strength goals', about: 'Goals not scored on the power play or short-handed.', group: 'special', on: false, source: 'sheet' }),
  sk({ key: 'evp', label: 'EVP', title: 'Even-strength points', about: 'Goals and assists not on the power play or short-handed.', group: 'special', on: false, source: 'sheet' }),
  sk({ key: 'ppg', label: 'PPG', title: 'Power-play goals', about: SHEET_GOALS, group: 'special', on: true, source: 'sheet' }),
  sk({ key: 'ppa', label: 'PPA', title: 'Power-play assists', about: SHEET_GOALS, group: 'special', on: false, source: 'sheet' }),
  sk({ key: 'ppp', label: 'PPP', title: 'Power-play points', about: 'Power-play goals plus power-play assists.', group: 'special', on: true, source: 'sheet' }),
  sk({ key: 'shg', label: 'SHG', title: 'Short-handed goals', about: SHEET_GOALS, group: 'special', on: true, source: 'sheet' }),
  sk({ key: 'sha', label: 'SHA', title: 'Short-handed assists', about: SHEET_GOALS, group: 'special', on: false, source: 'sheet' }),
  sk({ key: 'shp', label: 'SHP', title: 'Short-handed points', about: 'Short-handed goals plus short-handed assists.', group: 'special', on: false, source: 'sheet' }),
  sk({ key: 'gwg', label: 'GWG', title: 'Game-winning goals', about: 'The goal that put the winner one ahead of the loser’s final score.', group: 'scoring', on: true, source: 'sheet' }),
  sk({ key: 'otg', label: 'OTG', title: 'Overtime goals', about: 'Goals scored in overtime.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'eng', label: 'ENG', title: 'Empty-net goals', about: 'Goals into a net the other team had left empty.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'a1', label: 'A1', title: 'Primary assists', about: 'The first assist on a goal.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'a2', label: 'A2', title: 'Secondary assists', about: 'The second assist on a goal.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'hat', label: 'HAT', title: 'Hat tricks', about: 'Games with three goals or more.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'mpg', label: 'MPG', title: 'Multi-point games', about: 'Games with two points or more.', group: 'scoring', on: false, source: 'sheet' }),
  sk({ key: 'sog', label: 'SOG', title: 'Shots on goal', about: `${TYPED} Or kept shot by shot, when the console asks for the shooter.`, group: 'tracked', on: true, source: 'tracked', inputs: ['shots'] }),
  sk({ key: 'shPct', label: 'S%', title: 'Shooting percentage', about: 'Goals divided by shots on goal.', group: 'tracked', on: true, source: 'tracked', inputs: ['shots'] }),
  sk({ key: 'atoi', label: 'TOI/GP', title: 'Average time on ice', about: `${TYPED} Or pasted from a timekeeping sheet.`, group: 'tracked', on: true, source: 'tracked', inputs: ['toiSeconds'] }),
  sk({ key: 'hits', label: 'HIT', title: 'Hits', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['hits'] }),
  sk({ key: 'blk', label: 'BLK', title: 'Blocked shots', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['blocks'] }),
  sk({ key: 'fow', label: 'FOW', title: 'Faceoffs won', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['faceoffsWon'] }),
  sk({ key: 'fol', label: 'FOL', title: 'Faceoffs lost', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['faceoffsLost'] }),
  sk({ key: 'foPct', label: 'FO%', title: 'Faceoff percentage', about: 'Faceoffs won out of faceoffs taken. The console asks for faceoffs won and lost.', group: 'tracked', on: false, source: 'tracked', inputs: ['faceoffsWon', 'faceoffsLost'] }),
  sk({ key: 'tk', label: 'TK', title: 'Takeaways', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['takeaways'] }),
  sk({ key: 'gv', label: 'GV', title: 'Giveaways', about: TYPED, group: 'tracked', on: false, source: 'tracked', inputs: ['giveaways'] }),
  sk({ key: 'soAtt', label: 'SO ATT', title: 'Shootout attempts', about: 'From the shootout on the game sheet.', group: 'shootout', on: false, source: 'shootout' }),
  sk({ key: 'soG', label: 'SO G', title: 'Shootout goals', about: 'From the shootout on the game sheet.', group: 'shootout', on: false, source: 'shootout' }),
  sk({ key: 'soPct', label: 'SO%', title: 'Shootout percentage', about: 'Shootout goals out of attempts.', group: 'shootout', on: false, source: 'shootout' }),
  sk({ key: 'ptsPg', label: 'P/GP', title: 'Points per game', about: 'Points divided by games played.', group: 'scoring', on: true, source: 'sheet' }),
  sk({ key: 'gPg', label: 'G/GP', title: 'Goals per game', about: 'Goals divided by games played.', group: 'scoring', on: false, source: 'sheet' }),
];

/** Goalie stats, in the order the stats tables show them. */
export const GOALIE_STATS: StatDef[] = [
  gk({ key: 'gp', label: 'GP', title: 'Games played', about: 'Games the goalie played in.', group: 'core', on: true, core: true, source: 'sheet' }),
  gk({ key: 'gs', label: 'GS', title: 'Games started', about: 'Games the goalie started in net.', group: 'goaltending', on: false, source: 'sheet' }),
  gk({ key: 'w', label: 'W', title: 'Wins', about: 'The goalie in net for the winning goal gets the win.', group: 'core', on: true, core: true, source: 'sheet' }),
  gk({ key: 'l', label: 'L', title: 'Losses', about: 'Regulation losses.', group: 'core', on: true, core: true, source: 'sheet' }),
  gk({ key: 'otl', label: 'OTL', title: 'Overtime losses', about: 'Losses in overtime.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'sol', label: 'SOL', title: 'Shootout losses', about: 'Losses in a shootout.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'min', label: 'MIN', title: 'Minutes played', about: 'Worked out from the goalie changes on the game sheet.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'sa', label: 'SA', title: 'Shots against', about: 'The other team’s shots while the goalie was in net.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'ga', label: 'GA', title: 'Goals against', about: 'Goals against while in net, empty-net goals left out.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'sv', label: 'SV', title: 'Saves', about: 'Shots against minus goals against.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'svPct', label: 'SV%', title: 'Save percentage', about: 'Saves divided by shots against.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'gaa', label: 'GAA', title: 'Goals-against average', about: 'Goals against for each full game of minutes played.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'so', label: 'SO', title: 'Shutouts', about: 'Wins without a goal against, the goalie in net the whole game.', group: 'goaltending', on: true, source: 'sheet' }),
  gk({ key: 'soSa', label: 'SO SA', title: 'Shootout shots against', about: 'From the shootout on the game sheet.', group: 'shootout', on: false, source: 'shootout' }),
  gk({ key: 'soGa', label: 'SO GA', title: 'Shootout goals against', about: 'From the shootout on the game sheet.', group: 'shootout', on: false, source: 'shootout' }),
  gk({ key: 'soSvPct', label: 'SO SV%', title: 'Shootout save percentage', about: 'Shootout saves out of shots against.', group: 'shootout', on: false, source: 'shootout' }),
  gk({ key: 'a', label: 'A', title: 'Assists', about: 'Assists by the goalie.', group: 'extras', on: false, source: 'sheet' }),
  gk({ key: 'pim', label: 'PIM', title: 'Penalty minutes', about: 'Minutes of the penalties the goalie took.', group: 'extras', on: false, source: 'sheet' }),
];

export const STATS: Record<StatKind, StatDef[]> = { skater: SKATER_STATS, goalie: GOALIE_STATS };

/** What a league stores: only the stats it turned on or off (leagues.settings.playerStats). */
export interface StoredPlayerStats {
  skater?: Record<string, boolean>;
  goalie?: Record<string, boolean>;
}

/** The stats a league shows: their keys, in table order. */
export interface PlayerStatSettings {
  skater: string[];
  goalie: string[];
}

export function resolvePlayerStats(x: StoredPlayerStats | null | undefined): PlayerStatSettings {
  const pick = (kind: StatKind) => {
    const o = x?.[kind];
    const own = o && typeof o === 'object' ? o : {};
    return STATS[kind].filter(d => d.core || (typeof own[d.key] === 'boolean' ? own[d.key] : d.on)).map(d => d.key);
  };
  return { skater: pick('skater'), goalie: pick('goalie') };
}

/** The settings to store for a set of shown stats: only the differences from the defaults. */
export function storedPlayerStats(on: { skater: Iterable<string>; goalie: Iterable<string> }): StoredPlayerStats {
  const out: StoredPlayerStats = {};
  for (const kind of ['skater', 'goalie'] as const) {
    const set = new Set(on[kind]);
    const diff: Record<string, boolean> = {};
    for (const d of STATS[kind]) {
      if (d.core) continue;
      const v = set.has(d.key);
      if (v !== d.on) diff[d.key] = v;
    }
    if (Object.keys(diff).length) out[kind] = diff;
  }
  return out;
}

export const DEFAULT_PLAYER_STATS: PlayerStatSettings = resolvePlayerStats(null);

/** The console inputs a league's shown skater stats need, in the console's order. */
export function trackedInputs(skaterStats: readonly string[]): TrackedInput[] {
  const need = new Set<TrackedInput>();
  for (const d of SKATER_STATS) if (skaterStats.includes(d.key)) for (const i of d.inputs ?? []) need.add(i);
  return TRACKED_INPUTS.filter(i => need.has(i));
}

export const statDef = (kind: StatKind, key: string): StatDef | undefined => STATS[kind].find(d => d.key === key);

/** The league shows this stat (core stats always). */
export const statShown = (on: PlayerStatSettings, kind: StatKind, key: string): boolean => on[kind].includes(key);
