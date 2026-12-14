// The French dictionaries as a whole, and the shared components the league's sites borrow (trade
// cards, the draft board) in the site's language while the office keeps English.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TradeSides, type TradeTeam } from '@/components/people/TradeCard';
import { translator } from '@/lib/i18n';
import { FR } from '@/lib/i18n/fr';

const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

describe('the French dictionaries', () => {
  it('only use {placeholders} the English text fills', () => {
    // French may leave one out ("About the {league}" → "À propos de la ligue"); a count always has {n}
    const wrong = Object.entries(FR).filter(([en, fr]) => names(fr).some(k => k !== 'n' && !names(en.split('|')[0]).includes(k)));
    expect(wrong).toEqual([]);
  });

  it('leave no entry empty', () => {
    expect(Object.entries(FR).filter(([, fr]) => !fr.trim())).toEqual([]);
  });
});

describe('shared components in the site’s language', () => {
  const teams = new Map<number, TradeTeam>([
    [1, { id: 1, city: 'Gatineau', name: 'Olympiques', abbr: 'GAT' } as TradeTeam],
    [2, { id: 2, city: 'Rimouski', name: 'Océanic', abbr: 'RIM' } as TradeTeam],
  ]);
  const items = [{ id: 7, fromTeamId: 1, toTeamId: 2, kind: 'pick', description: '2027 2nd round pick' }];
  const render = (t?: ReturnType<typeof translator>) =>
    renderToStaticMarkup(createElement(TradeSides, { teamIds: [1, 2], items, teams, ...(t ? { t } : {}) }));

  it('writes a trade in French on a French site', () => {
    const html = render(translator('fr'));
    expect(html).toContain('Obtient');
    expect(html).toContain('Choix');
    expect(html).toContain('Rien en retour');
  });

  it('keeps the office in English', () => {
    const html = render();
    expect(html).toContain('Gets');
    expect(html).toContain('Nothing in return');
  });

  it('counts draft picks and words the pick clock', () => {
    const fr = translator('fr');
    expect(fr.n(1, '{n} pick', '{n} picks')).toBe('1 choix');
    expect(fr('{time} left', { time: '1:30' })).toBe('Il reste 1:30');
    expect(fr('Goal, {team}!', { team: 'GAT' })).toBe('But, GAT!');
    expect(translator('en')('Goal, {team}!', { team: 'GAT' })).toBe('Goal, GAT!');
  });
});
