// The public site's own pieces in French: the score bar on the video, the site's period and game
// words, the shot map's summary, suspensions, movement sentences and a standings table rendered in
// French. English must come out exactly as before.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { lengthIn } from '@/components/site/Discipline';
import { StandingsTable } from '@/components/site/StandingsTable';
import { skatersText, statusOf, type ScoreBarState } from '@/components/video/score-bar/logic';
import type { StandingsRow } from '@/lib/hockey/standings';
import { translator } from '@/lib/i18n';
import { endOfPeriod, finalText, pctIn, periodHeading, periodText, periodWord, richText, timeText } from '@/lib/site/i18n';
import { areaRows, buildMap, mapSpot, shotSummary, tally, type MapSpot } from '@/lib/site/shot-map';

const en = translator('en');
const fr = translator('fr');
const NBSP = ' ';

const team = (id: number, abbr: string) => ({ id, abbr, fullName: abbr, color: '#123456', text: '#ffffff', logo: null });
function bar(over: Partial<ScoreBarState> = {}): ScoreBarState {
  return {
    id: 41, leagueId: 3, status: 'live', period: 2, intermission: false, clockMode: 'run',
    clockRemainingMs: 600_000, clockRunning: false, clockStartedAt: null, homeScore: 2, awayScore: 1,
    finalType: null, version: 7, regulation: 3, periodLengths: [0, 1200, 1200, 1200, 300, 300], start: '',
    home: team(10, 'HAW'), away: team(20, 'OWL'), shots: { home: 14, away: 9 }, pens: [], shootout: null,
    ...over,
  };
}

describe('the score bar in French', () => {
  it('names the period, the break and the end of the game the way the game clock does', () => {
    expect(statusOf(bar(), 0, fr)).toEqual({ period: '2e', clock: '10:00' });
    expect(statusOf(bar({ period: 1 }), 0, fr).period).toBe('1re');
    expect(statusOf(bar({ period: 4 }), 0, fr).period).toBe('Prol.');
    expect(statusOf(bar({ period: 5 }), 0, fr).period).toBe('2e prol.');
    expect(statusOf(bar({ intermission: true, period: 1 }), 0, fr)).toEqual({ period: 'Fin 1re', clock: null });
    expect(statusOf(bar({ shootout: { home: 1, away: 0 } }), 0, fr).period).toBe('TB');
    expect(statusOf(bar({ status: 'final' }), 0, fr).period).toBe('Final');
    expect(statusOf(bar({ status: 'final', finalType: 'OT' }), 0, fr).period).toBe('Final (prol.)');
    expect(statusOf(bar({ status: 'final', finalType: 'SO' }), 0, fr).period).toBe('Final (TB)');
    expect(statusOf(bar({ status: 'postponed' }), 0, fr).period).toBe('Reporté');
    expect(statusOf(bar({ status: 'cancelled' }), 0, fr).period).toBe('Annulé');
    expect(statusOf(bar({ status: 'scheduled' }), 0, fr).period).toBe('Bientôt');
    expect(skatersText(fr, '5 on 3')).toBe('5 contre 3');
  });

  it('stays as it was in English', () => {
    expect(statusOf(bar(), 0)).toEqual({ period: '2nd', clock: '10:00' });
    expect(statusOf(bar({ intermission: true, period: 1 }), 0, en).period).toBe('End 1st');
    expect(statusOf(bar({ shootout: { home: 1, away: 0 } }), 0, en).period).toBe('Shootout');
    expect(statusOf(bar({ status: 'final', finalType: 'SO' }), 0, en).period).toBe('Final/SO');
    expect(statusOf(bar({ status: 'scheduled' }), 0, en).period).toBe('Soon');
    expect(skatersText(en, '5 on 3')).toBe('5 on 3');
  });
});

describe('the site’s game words', () => {
  it('periods, finals and times in Quebec French', () => {
    expect([1, 2, 3, 4, 5].map(p => periodText(fr, p))).toEqual(['1re', '2e', '3e', 'Prol.', '2e prol.']);
    expect([1, 2, 3, 4, 5].map(p => periodText(en, p))).toEqual(['1st', '2nd', '3rd', 'OT', '2OT']);
    expect(periodWord(fr, '4th')).toBe('4e');
    expect(periodHeading(fr, '2nd')).toBe('2e période');
    expect(periodHeading(fr, 'OT')).toBe('Prolongation');
    expect(periodHeading(en, '2nd')).toBe('2nd period');
    expect(endOfPeriod(fr, periodText(fr, 2))).toBe('Fin 2e');
    expect(endOfPeriod(en, periodText(en, 2))).toBe('End 2nd');
    expect(finalText(fr, 'OT')).toBe('Final (prol.)');
    expect(finalText(en, 'OT')).toBe('Final/OT');
    expect(finalText(fr, 'REG')).toBe('Final');
    expect(timeText(fr, '19:30')).toBe('19 h 30');
    expect(timeText(fr, null)).toBe('À confirmer');
    expect(timeText(en, '19:30')).toBe('7:30 PM');
    expect(timeText(en, null)).toBe('TBA');
    expect(pctIn(fr, '33.3%')).toBe(`33,3${NBSP}%`);
    expect(pctIn(fr, '<1%')).toBe(`<1${NBSP}%`);
    expect(pctIn(en, '33.3%')).toBe('33.3%');
  });

  it('puts links inside a whole translated sentence', () => {
    const who = createElement('a', { href: '/p/7' }, 'A. Joueur');
    expect(renderToStaticMarkup(createElement('p', null, richText(fr, 'Served by {player}', { player: who })))).toBe('<p>Purgée par <a href="/p/7">A. Joueur</a></p>');
    expect(renderToStaticMarkup(createElement('p', null, richText(en, 'Served by {player}', { player: who })))).toBe('<p>Served by <a href="/p/7">A. Joueur</a></p>');
  });

  it('counts a suspension’s games', () => {
    expect(lengthIn(fr, { kind: 'games', games: 1, lengthText: '1 game' })).toBe('1 match');
    expect(lengthIn(fr, { kind: 'games', games: 3, lengthText: '3 games' })).toBe('3 matchs');
    expect(lengthIn(en, { kind: 'games', games: 1, lengthText: '1 game' })).toBe('1 game');
    expect(lengthIn(en, { kind: 'games', games: 3, lengthText: '3 games' })).toBe('3 games');
  });

  it('says how a player moved', () => {
    expect(fr('Traded from the {from} to the {to}', { from: 'Avon Aces', to: 'Ironwood Miners' })).toBe('Échangé des Avon Aces aux Ironwood Miners');
    expect(fr('Added to the {team} roster', { team: 'Avon Aces' })).toBe('Ajouté à l’alignement des Avon Aces');
    expect(en('Added to the {team} roster', { team: 'Avon Aces' })).toBe('Added to the Avon Aces roster');
  });
});

describe('the shot map in French', () => {
  const list = [
    { kind: 'goal', area: 'slot' as const }, { kind: 'shot', area: 'slot' as const }, { kind: 'shot', area: 'point' as const },
    { kind: 'miss', area: 'left' as const }, { kind: 'block', area: 'slot' as const },
  ];

  it('reads the summary as whole French sentences', () => {
    expect(shotSummary(tally(list), areaRows(list), null, fr)).toBe(
      `5 tentatives de tir : 1 but, 2 autres tirs au but, 1 hors cible et 1 bloqué. Buts sur tirs au but : 1 sur 3 (33,3${NBSP}%). La plupart venaient de l’enclave (3).`,
    );
    expect(shotSummary(tally([]), areaRows([]), 'en prolongation', fr)).toBe('Aucune tentative de tir enregistrée en prolongation.');
    // English: exactly as before
    expect(shotSummary(tally(list), areaRows(list))).toBe(
      '5 shot attempts: 1 goal, 2 other shots on goal, 1 missed the net and 1 blocked. 1 of 3 shots on goal went in (33.3%). Most came from the slot (3).',
    );
  });

  it('names the period filter and each period’s view in French', () => {
    const at = (d: number, w: number) => ({ x: 1000 - d * 10, y: 500 + w * (1000 / 85) });
    const spot = (id: number, period: number, kind: string): MapSpot => mapSpot({ id, teamId: 1, playerId: null, period, elapsed: null, ...at(20, 0), kind }, '', null);
    const m = buildMap([
      { key: 'a', title: 'Avon Aces', spots: [spot(1, 1, 'goal'), spot(2, 2, 'miss')] },
      { key: 'h', title: 'Ironwood Miners', spots: [spot(3, 4, 'shot'), spot(4, 5, 'shot')] },
    ], 3, fr);
    expect(m.filters.map(f => f.label)).toEqual(['Tous', '1re', '2e', 'Prol.', '2e prol.']);
    expect(m.sides[0].views['2'].summary).toBe('1 tentative de tir en 2e période : 0 but, 0 autre tir au but, 1 hors cible et 0 bloqué. La plupart venaient de l’enclave (1).');
    expect(m.sides[1].views['4'].summary).toMatch(/^1 tentative de tir en prolongation : /);
    expect(m.sides[1].views['5'].summary).toMatch(/^1 tentative de tir en 2e prolongation : /);
    expect(m.sides[1].views['1'].summary).toBe('Aucune tentative de tir enregistrée en 1re période.');
  });
});

describe('a standings table rendered in French', () => {
  const row = {
    team: { id: 1, slug: 'aces', city: 'Avon', name: 'Aces', abbr: 'AVA', logoKey: null },
    rank: 1, gp: 10, w: 7, l: 2, otl: 1, sol: 0, t: 0, pts: 15, rw: 6, row: 7, gf: 40, ga: 25, diff: 15, pim: 50, pct: 0.75,
    home: {}, away: {}, homeRec: '4-1-0', awayRec: '3-1-1', l10: '7-2-1', streak: 'W3',
  } as unknown as StandingsRow;
  const table = async (t: typeof en) => renderToStaticMarkup(await StandingsTable({ site: { base: '/avon' }, rows: [row], t }));

  it('has French headings, titles and numbers', async () => {
    const html = await table(fr);
    for (const s of ['>Équipe<', '>PJ<', '>DOM.<', '>ÉTR.<', 'title="Fiche à domicile"', 'title="Fiche à l’étranger"', 'title="Séquence"', '>,750<', 'href="/avon/teams/aces"']) {
      expect(html).toContain(s);
    }
    expect(html).not.toMatch(/>(HOME|AWAY|GP)</);
  });

  it('is unchanged in English', async () => {
    const html = await table(en);
    for (const s of ['>Team<', '>GP<', '>HOME<', '>AWAY<', 'title="Home record"', 'title="Streak"', '>.750<', '>W3<']) expect(html).toContain(s);
  });
});
