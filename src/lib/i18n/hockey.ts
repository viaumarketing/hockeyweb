// Hockey sentences the public site builds from a league's rules, in the site's language. The
// English matches what src/lib/hockey gives the office and the API (describeFormat...).
import type { Format } from '@/lib/hockey/playoffs';
import type { ResolvedSettings } from '@/lib/hockey/settings';
import { gameFormat } from '@/lib/site/rules';
import { ordinal } from './format';
import { formatDay, num, type Translator } from './index';

/** Who makes the playoffs: 'Top 4 in each division make the playoffs'. */
export function playoffFormatText(t: Translator, f: Format): string {
  const n = f.perGroup;
  if (f.qualify === 'division') return t('Top {n} in each division make the playoffs', { n });
  if (f.qualify === 'conference') return t('Top {n} in each conference make the playoffs', { n });
  if (f.qualify === 'league') return t('Top {n} in the league make the playoffs', { n: f.total });
  return t.n(f.wildcards, 'Top {top} in each division plus {n} wild card make the playoffs', 'Top {top} in each division plus {n} wild cards make the playoffs', { top: n });
}

/** A stat column's short label in the site's language ('G' is goals, 'SO' shutouts, positions aside). */
export function statLabel(t: Translator, label: string): string {
  if (label === 'G') return t('G|goals');
  if (label === 'SO') return t('SO|shutouts');
  return t(label);
}

/** A standings streak ('W3', 'L2', 'OT1', 'T1') in the site's language: 'V3', 'D2', 'DP1', 'N1'. */
export function streakText(t: Translator, streak: string | null | undefined): string {
  const m = /^(W|L|OT|T)(\d+)$/.exec(streak ?? '');
  return m ? `${t(`${m[1]}|streak`)}${m[2]}` : streak ?? '';
}

/**
 * A game's result from one team's side ('W 4-2', 'OTL 2-3 OT', 'T 2-2') in the site's language:
 * 'V 4-2', 'D 2-3 Prol.'. Overtime and shootout losses read as losses, as on the player's game log.
 */
export function resultText(t: Translator, result: string): string {
  const m = /^(W|L|T|OTL|SOL) (\d+-\d+)(?: (OT|SO))?$/.exec(result);
  if (!m) return result.replace(/^(OTL|SOL) /, 'L ');
  const letter = m[1] === 'W' || m[1] === 'T' ? m[1] : 'L';
  return `${t(`${letter}|result`)} ${m[2]}${m[3] ? ` ${t(m[3])}` : ''}`;
}

/** A period as the box score writes it ('1st', '4th', 'OT', '2OT', 'SO'): '1re', '4e', 'Prol.', '2e prol.', 'TB'. */
export function periodText(t: Translator, label: string | null | undefined): string {
  const s = label ?? '';
  if (s === '1st' || s === '2nd' || s === '3rd' || s === 'OT' || s === 'SO') return t(s);
  const nth = /^(\d+)th$/.exec(s);
  if (nth) return t('{n}th|period', { n: nth[1] });
  const ot = /^(\d+)OT$/.exec(s);
  return ot ? t('{n}OT', { n: ot[1] }) : s;
}

/** A goal's strength code (PP, SH, EN, PS; EV shows nothing) in the site's language: AN, DN, FD, TP. */
export function strengthText(t: Translator, code: string | null | undefined): string {
  return code === 'PP' || code === 'SH' || code === 'EN' || code === 'PS' ? t(`${code}|strength`) : code === 'EV' ? '' : code ?? '';
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A suspension's length, or how far into it a game is, as src/lib/people/suspensions.ts writes it
 * ('3 games', 'Game 2 of 3', 'Through Jan 4, 2027', 'Indefinite'), in the site's language: '3 matchs',
 * 'Match 2 de 3', 'Jusqu’au 4 janv. 2027'.
 */
export function suspensionNote(t: Translator, note: string): string {
  if (t.locale === 'en') return note;
  const games = /^Game (\d+) of (\d+)$/.exec(note);
  if (games) return t('Game {n} of {total}|suspension', { n: games[1], total: games[2] });
  if (note === 'Indefinite') return t('Indefinite|suspension');
  const length = /^(\d+) games?$/.exec(note);
  if (length) return t.n(Number(length[1]), '{n} game|count', '{n} games|count');
  const through = /^Through ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(note);
  const m = through ? MON.indexOf(through[1]) : -1;
  if (!through || m < 0) return note;
  const day = `${through[3]}-${String(m + 1).padStart(2, '0')}-${through[2].padStart(2, '0')}`;
  const date = formatDay(t.locale, day, { day: 'numeric', month: 'short', year: 'numeric' }).replace(/^1 /, '1er ');
  return t('Through {date}|suspension', { date });
}

/**
 * A playoff round's name in the site's language when it is one of the names src/lib/hockey/playoffs.ts
 * gives by default ('Semifinals', 'Conference Finals', 'Round 1'...); a name the league wrote stays as written.
 */
export function roundText(t: Translator, name: string): string {
  if (t.locale === 'en') return name;
  const n = /^Round (\d+)$/.exec(name);
  return n ? t('Round {n}|playoffs', { n: n[1] }) : t(`${name}|round`);
}

/**
 * How a team holds a playoff spot, as planPlayoffs writes it ('1st in East', '3rd in the league',
 * 'Wild card 2 · West'), in the site's language: '1er · East', '3e de la ligue', 'Équipe repêchée 2 · West'.
 */
export function spotText(t: Translator, how: string): string {
  if (t.locale === 'en') return how;
  const league = /^(\d+)(?:st|nd|rd|th) in the league$/.exec(how);
  if (league) return t('{place} in the league', { place: ordinal(t.locale, Number(league[1])) });
  const group = /^(\d+)(?:st|nd|rd|th) in (.+)$/.exec(how);
  if (group) return t('{place} in {group}', { place: ordinal(t.locale, Number(group[1])), group: group[2] });
  const wild = /^Wild card (\d+)(?: · (.+))?$/.exec(how);
  if (wild) return `${t('Wild card {n}', { n: wild[1] })}${wild[2] ? ` · ${wild[2]}` : ''}`;
  return how;
}

const FR_COUNT = ['aucune', 'une', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix'];

/** How a game is played (gameFormat in src/lib/site/rules.ts) in the site's language. */
export function gameFormatText(t: Translator, p: ResolvedSettings['periods']): string[] {
  if (t.locale === 'en') return gameFormat(p);
  const count = FR_COUNT[p.count] ?? String(p.count);
  const out = [t.n(p.count, 'Games are {count} {minutes}-minute period.', 'Games are {count} {minutes}-minute periods.', { count, minutes: p.minutes })];
  if (p.otMinutes > 0) {
    out.push(p.shootout
      ? t('A game tied after regulation goes to {n} minutes of sudden-death overtime, then a shootout.', { n: p.otMinutes })
      : t('A game tied after regulation goes to {n} minutes of sudden-death overtime and can end in a tie.', { n: p.otMinutes }));
  } else out.push(p.shootout ? t('A game tied after regulation is decided by a shootout.') : t('A game tied after regulation ends in a tie.'));
  if (p.playoffOtMinutes > 0) out.push(t('In the playoffs, overtime is {n}-minute periods until someone scores.', { n: p.playoffOtMinutes }));
  return out;
}

/** What each result is worth in the standings (pointSystem in src/lib/site/rules.ts) in the site's language. */
export function pointSystemText(t: Translator, points: ResolvedSettings['points'], p: ResolvedSettings['periods']): { label: string; value: string }[] {
  const pts = (n: number) => t.n(n, '{n} point', '{n} points');
  const rows = [{ label: t('Win'), value: pts(points.win) }];
  if (p.otMinutes > 0) rows.push({ label: t('Overtime loss'), value: pts(points.otl) });
  if (p.shootout) rows.push({ label: t('Shootout loss'), value: pts(points.sol) });
  if (!p.shootout) rows.push({ label: t('Tie|result'), value: pts(points.tie) });
  rows.push({ label: t('Regulation loss'), value: pts(0) });
  return rows;
}

/**
 * An award's name, how it is won or its description, in the site's language when it is one the
 * league started with (src/lib/people/award-rules.ts); a name or text the league wrote stays as written.
 */
export function awardText(t: Translator, text: string): string {
  return t.locale === 'en' || !text ? text : t(`${text}|award`);
}

/** What the stats say about an award's winner (statsPick in award-rules.ts) in the site's language. */
export function awardNote(t: Translator, note: string): string {
  if (t.locale === 'en' || !note) return note;
  const c = (n: string, one: string, many: string) => t.n(Number(n), one, many);
  const team = /^(\d+) points?, (\d+-\d+-\d+(?:-\d+)?)$/.exec(note);
  if (team) return `${c(team[1], '{n} point', '{n} points')}, ${team[2]}`;
  const line = /^(\d+) goals?, (\d+) assists?, (\d+) points?$/.exec(note);
  if (line) return [c(line[1], '{n} goal', '{n} goals'), c(line[2], '{n} assist', '{n} assists'), c(line[3], '{n} point', '{n} points')].join(', ');
  const goals = /^(\d+) goals? in (\d+) games?$/.exec(note);
  if (goals) return t('{what} in {games}|award', { what: c(goals[1], '{n} goal', '{n} goals'), games: c(goals[2], '{n} game|count', '{n} games|count') });
  const wins = /^(\d+) wins? in (\d+) games?$/.exec(note);
  if (wins) return t('{what} in {games}|award', { what: c(wins[1], '{n} win', '{n} wins'), games: c(wins[2], '{n} game|count', '{n} games|count') });
  const goalie = /^(\S+) goals-against average, (\S+) save percentage, (\d+) games?$/.exec(note);
  if (goalie) {
    return t('{gaa} goals-against average, {svp} save percentage, {games}', {
      gaa: num(t.locale, goalie[1]), svp: num(t.locale, goalie[2]), games: c(goalie[3], '{n} game|count', '{n} games|count'),
    });
  }
  return note;
}

/** A pick's short stat line (starShort in src/lib/people/star-rules.ts) in the site's language. */
export function starLineText(t: Translator, short: string): string {
  if (t.locale === 'en') return short;
  const goalie = /^(\d+-\d+-\d+), (\S+) SV%(?:, (\d+) SO)?$/.exec(short);
  if (goalie) return `${goalie[1]}, ${num(t.locale, goalie[2])} ${t('SV%')}${goalie[3] ? `, ${goalie[3]} ${t('SO|shutouts')}` : ''}`;
  const skater = /^(\d+) G, (\d+) A, (\d+) PTS$/.exec(short);
  return skater ? `${skater[1]} ${t('G|goals')}, ${skater[2]} ${t('A')}, ${skater[3]} ${t('PTS')}` : short;
}
